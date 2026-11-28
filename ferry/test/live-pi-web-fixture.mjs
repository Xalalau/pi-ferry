// Only run under live-pi-web.test.mjs's throwaway child and filesystem/network fences.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { duplexPair } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { root, agentDir, workspace, marker, proof, remote, follow, final, detail, firstOnly, secondOnly, ferryNote, systemPatches, prepareProfile, sessions, web, checkVisible, checkedToolFollowup } from './live-pi-web-session-fixture.mjs';

const [pkg] = process.argv.slice(2);
prepareProfile({packages:[fileURLToPath(new URL('../pi-extension.mjs',import.meta.url))]});
const telegram = join(agentDir,'telegram.json');
writeFileSync(telegram,'{}\n'); utimesSync(telegram,1,2);
const token = 'ferry_int_' + randomBytes(32).toString('base64url');
mkdirSync(join(root,'.ferry-pi-private'),{mode:0o700});
writeFileSync(join(root,'.ferry-pi-private','bridge.token'),token,{mode:0o600});

// Real node:http ClientRequests + Server/IncomingMessages, exchanged over an
// in-memory duplex pair instead of a socket. No port is opened even on loopback.
const generation = 'a'.repeat(32), origin = 'http://127.0.0.1:42817';
let claims = 0, busyClaims = 0, clientId, nextId = 0, waiting, outstanding, protocolError;
const progress = new Map(); // job id → posted snapshots, in order
const unexpected = [];
const bridge = http.createServer(async (req,res) => {
  try {
    assert.equal(req.method,'POST'); assert.ok(req.headers.authorization === 'Bearer '+token,'wrong fixture credential');
    let raw = ''; for await (const bytes of req) raw += bytes;
    const body = JSON.parse(raw);
    clientId ??= body.client_id; assert.match(clientId,/^[0-9a-f]{32}$/); assert.equal(body.client_id,clientId);
    let reply;
    if (req.url === '/api/v1/ai/claim') {
      claims++; assert.equal(req.headers['x-ferry-ai-media'],'1'); assert.equal(body.media_version,undefined); assert.equal(body.controls_version,2); assert.equal(typeof body.busy,'boolean');
      if (body.busy) busyClaims++;
      const job = !body.busy || waiting?.payload.text === '/abort' ? waiting : null;
      if (job) { assert.equal(outstanding,undefined); outstanding = waiting; waiting = undefined; }
      reply = { generation, queue_count:0, job:job?.payload ?? null };
    } else if (req.url === '/api/v1/ai/progress') {
      // Transient progress: exactly the claimed job's fence, strictly increasing sequence.
      assert.ok(outstanding,'progress only for a claimed job'); assert.deepEqual(Object.keys(body),['client_id','generation','id','lease','sequence','blocks']);
      assert.equal(body.generation,generation); assert.equal(body.id,outstanding.payload.id); assert.equal(body.lease,outstanding.payload.lease);
      const snapshots = progress.get(body.id) ?? []; assert.equal(body.sequence,snapshots.length+1);
      snapshots.push(body.blocks); progress.set(body.id,snapshots); reply = { sequence: body.sequence };
    } else {
      assert.equal(req.url,'/api/v1/ai/result'); assert.equal(body.generation,generation);
      assert.equal(body.id,outstanding.payload.id); assert.equal(body.lease,outstanding.payload.lease);
      reply = {message_id: 'receipt-'+body.id}; outstanding.resolve(body); outstanding = undefined;
    }
    res.setHeader('content-type','application/json'); res.end(JSON.stringify(reply));
  } catch (e) { protocolError = e; res.writeHead(500).end(); }
});
http.Agent.prototype.createConnection = options => {
  if (options.host !== '127.0.0.1' || Number(options.port) !== 42817) {
    unexpected.push('non-fixture HTTP'); throw Error('Network denied.');
  }
  const [client,server] = duplexPair(); bridge.emit('connection',server); return client;
};
async function until(check, description) {
  for (let i=0;i<500;i++) { if (protocolError) throw protocolError; if (check()) return; await delay(10); }
  assert.fail(`Timed out: ${description}`);
}
async function ferry(kind,text) {
  assert.equal(waiting,undefined); assert.equal(outstanding,undefined);
  const id = (++nextId).toString(16).padStart(32,'0'); let result;
  waiting = {payload:{id,lease:'lease-'+id,kind,text}, resolve:r => { result = r; }};
  await until(() => result,`Ferry result for job ${nextId}`); return result;
}

const harness = await sessions({pkg,runtime:new URL('../../',import.meta.url)});
const {native, sdk, manager, first, second, wrappers, logs, calls, tools, inners, fakeInference, status} = harness;
try {
  assert.equal(native.findLive(second.sessionId.slice(0,8)),undefined);
  await web(first,firstOnly); await web(second,secondOnly); checkVisible(harness);
  assert.ok(calls.every(call => !call.system.includes('shared Ferry Agent timeline')), 'ordinary Pi inputs are not Ferry turns');
  const count = calls.length; assert.equal(count,2,wrappers.map(w=>w.inner.messages.at(-1)?.errorMessage).join('; ')); assert.equal(claims,0,'no auto-connect');
  const patches = systemPatches(second);
  await web(first,'/ferry-connect');
  const messages = w => logs.get(w).filter(e=>e.method==='notify').map(e=>e.message).join('\n');
  assert.match(messages(first),/Connected\. Open Agent.*Saved this Ferry server and AI token/,messages(first)); assert.ok(claims>0);
  // Saved only after the confirmed registration, owner-only, in the real profile directory.
  const saved = join(agentDir,'pi-ferry-connection.json'); assert.equal(statSync(saved).mode & 0o7777,0o600);
  // The always-on receiver's full record: server, token file and copy, workspace, selected session, on.
  assert.deepEqual(JSON.parse(readFileSync(saved,'utf8')),{format:'pi-ferry-connection-v1',origin,tokenFile:join(root,'.ferry-pi-private','bridge.token'),token,
    workspace:first.cwd,session:first.sessionId,sessionFile:first.sessionFile,enabled:true});
  await status(first,/shared and selected/); await status(second,/not shared/);
  const panel = await ferry('command','/start'); assert.ok(!panel.error && panel.inline_keyboard.flat().some(b=>b.command==='/model'));
  first.inner.setSessionName('Fixture shared first'); second.inner.setSessionName('Fixture private second');
  const compact = await ferry('command','/compact'); assert.match(compact.text,/did not start compaction/i); assert.equal(compact.inline_keyboard,undefined); assert.equal(calls.length,count,'no remote compaction on a multi-writer live session');
  const before = await ferry('command','/sessions active');
  assert.match(before.text,/Fixture shared first/); assert.doesNotMatch(before.text,/Fixture private second/);
  const denied = await ferry('command',`/sessions ${second.sessionId}`); assert.equal(denied.error,true);
  await web(second,'/ferry-share'); assert.match(messages(second),/Shared\./);
  await status(second,/shared but not selected/);
  const after = await ferry('command','/sessions active'); assert.match(after.text,/Fixture private second/);
  const selected = await ferry('command',`/sessions ${second.sessionId}`);
  assert.match(selected.text,/Connected to Fixture private second/); assert.equal(calls.length,count,'no model work for controls');
  await status(second,/shared and selected/); await status(first,/shared but not selected/);
  const answer = await ferry('prompt',remote);
  assert.equal(answer.text,final); assert.ok(!answer.error);
  const ticket = answer.inline_keyboard.flat().find(b=>b.text==='Details')?.prompt; assert.match(ticket,/^ferry:follow:/);
  const next = await ferry('action',ticket); assert.equal(next.text,detail); assert.ok(!next.error);
  // The real Web turn streamed its tool call and text; controls never stream.
  assert.deepEqual([...progress.keys()],[answer.id,next.id]);
  const streamed = progress.get(answer.id).at(-1), read = streamed.find(b=>b.type==='tool');
  assert.deepEqual({...read,output:undefined},{type:'tool',name:'read',input:'proof.txt',output:undefined,status:'done'}); assert.ok(read.output.includes(proof));
  assert.ok(streamed.some(b=>b.type==='text' && b.text.startsWith(final)));
  assert.deepEqual(progress.get(next.id).at(-1),[{type:'text',text:detail}]);
  checkedToolFollowup(harness,count);
  assert.ok(calls.every(call => !call.tools.includes('ferry_attach') && !call.system.includes('[ferry_output_directory]')), 'legacy claim: no ambient, local, or misleading file delivery grant');
  const replay = await ferry('action',ticket); assert.equal(replay.error,true); assert.equal(calls.length,count+3);
  // An ordinary Web turn on the same, still selected session right after Ferry
  // turns: no system patch and the very same head, so the provider prefix cache holds.
  await web(second,'Ordinary Web turn while shared.'); assert.equal(calls.length,count+4);
  const shared = calls.at(-1), remoteHead = calls.at(-2);
  assert.equal(shared.w,second); assert.match(shared.input,/Ordinary Web turn while shared/); assert.equal(shared.context,false);
  assert.equal(shared.system,remoteHead.system); assert.deepEqual(shared.tools,remoteHead.tools);
  assert.ok(shared.messages.includes(ferryNote),'the earlier Ferry context remains history, not a system prompt');
  assert.equal(systemPatches(second),patches,'no system patch from Ferry or the ordinary turn');
  // A local command itself increments Web's mutatingCommands. It must be
  // possible to withdraw the issuing unselected wrapper without closing A.
  assert.match((await ferry('command',`/sessions ${first.sessionId}`)).text,/Connected to Fixture shared first/);
  await web(second,'/ferry-unshare'); assert.match(messages(second),/no longer shared/);
  await status(first,/shared and selected/); await status(second,/not shared/);
  const remaining = await ferry('command','/sessions active'); assert.match(remaining.text,/Fixture shared first/); assert.doesNotMatch(remaining.text,/Fixture private second/);
  assert.equal((await ferry('command',`/sessions ${second.sessionId}`)).error,true);
  await web(second,'Private Web input after withdrawal.'); assert.equal(calls.length,count+5);
  assert.equal(calls.at(-1).w,second); assert.match(calls.at(-1).input,/Private Web input after withdrawal/);
  const ordinary = calls.at(-1);
  assert.ok(ordinary.messages.includes(final) && ordinary.messages.includes('shared Ferry Agent timeline'),'previous shared history remains');
  assert.ok(ordinary.system.includes(marker) && !ordinary.system.includes('shared Ferry Agent timeline'),'effective local system prompt no longer carries Ferry routing');
  assert.equal(second.inner.messages.at(-1).stopReason,'stop');
  // Exercise the extension's /new path as well as the independent OF baseline.
  // The normal Web list (not its includeTransient debug mode) must contain the
  // new wrapper, with its file and normal tools, before it gets any model turn.
  const newMenu = await ferry('command','/new');
  assert.equal(manager.Bp().length,2,'no creation before confirmation');
  const yes = newMenu.inline_keyboard[0][0].command; assert.match(yes,/^\/pick [0-9a-f]{32}$/);
  const made = await ferry('command',yes); assert.equal(made.text,'New session started.');
  const rows = manager.Bp(); assert.equal(rows.length,3);
  const freshRow = rows.find(r=>!wrappers.some(w=>w.sessionId===r.id));
  const fresh = manager.hH(freshRow.id); wrappers.push(fresh);
  assert.equal(native.findLive(freshRow.id),fresh); assert.equal(freshRow.cwd,workspace); assert.equal(freshRow.name,'Ferry session');
  assert.ok(fresh.inner instanceof sdk.AgentSession && !fresh.isChatOnly() && fresh.isAlive());
  assert.equal(fresh.sessionFile,freshRow.path); assert.ok(existsSync(freshRow.path));
  assert.deepEqual(fresh.inner.getActiveToolNames(),tools.get(first)); tools.set(fresh,tools.get(first));
  inners.set(fresh,fresh.inner); assert.ok(!fresh.inner.messages.some(m=>m.role==='assistant'));
  assert.ok(fresh.inner.systemPrompt.includes(marker)); assert.equal(calls.length,count+5);
  // These turns belong to Web, not Ferry. On Ferry's selected wrapper the owner's
  // remote /abort interrupts one (Decided (Victor, 2026-11-28)); stopping the
  // connector must never cancel it.
  let hold = Promise.withResolvers(), localSignal;
  fresh.inner.agent.streamFunction = async (m,c,options) => {
    localSignal = options.signal;
    await Promise.race([hold.promise, new Promise((_,reject) => options.signal.addEventListener('abort',() => reject(Error('aborted')),{once:true}))]);
    return fakeInference(fresh,m,c);
  };
  const interrupted = web(fresh,'Ordinary Web work interrupted from Ferry.');
  try {
    await until(()=>localSignal,'local Web turn reached provider');
    const beforeBusy = busyClaims; await until(()=>busyClaims > beforeBusy,'Ferry heartbeat reports Web busy');
    const abort = await ferry('command','/abort'); assert.match(abort.text,/outside an active Ferry turn\. Pi interrupted its current work.*Waiting turns kept/i);
    assert.equal(localSignal.aborted,true);
  } finally { hold.resolve(); await interrupted.catch(()=>{}); }
  hold = Promise.withResolvers(); localSignal = undefined;
  const local = web(fresh,'Ordinary Web work during Ferry disconnect.');
  try {
    await until(()=>localSignal,'local Web turn reached provider');
    await web(first,'/ferry-disconnect'); assert.match(messages(first),/Ferry disconnected/);
    await status(second,/Ferry is disconnected/);
    assert.equal(localSignal.aborted,false); assert.ok(fresh.isRunning());
  } finally { hold.resolve(); await local; }
  assert.equal(fresh.inner.messages.at(-1).stopReason,'stop');
  const stopped = claims; await delay(650); assert.equal(claims,stopped);
  for (const w of wrappers) {
    assert.equal(manager.hH(w.sessionId),w); assert.equal(w.inner,inners.get(w));
    assert.ok(w.isAlive()); assert.deepEqual(w.inner.getActiveToolNames(),tools.get(w));
  }
  const transcript = w => readFileSync(w.sessionFile,'utf8');
  assert.ok(transcript(second).includes(proof) && transcript(second).includes(follow)); assert.ok(!transcript(first).includes(remote));
  assert.equal(statSync(telegram).atimeMs,1000); assert.equal(readFileSync(telegram,'utf8'),'{}\n');
  for (const name of ['tmp/pi-telegram','tmp/telegram','extensions/telegram/config.json']) assert.ok(!existsSync(join(agentDir,name)));
  assert.equal(progress.size,2,'no progress from controls, ordinary Web turns or after disconnect');
  assert.deepEqual(unexpected,[]); assert.ifError(protocolError);
} finally { for (const w of wrappers) await w.shutdown(); bridge.close(); }
console.log('LIVE_PI_WEB_OK');
// Separate a successful proof from natural exit. Do not mask a leaked poll or Web handle.
setTimeout(() => { console.error('Disposable Web child retained handles after shutdown.'); process.exit(1); },3000).unref();
