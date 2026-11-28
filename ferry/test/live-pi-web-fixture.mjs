// Only run under live-pi-web.test.mjs's throwaway child and filesystem/network fences.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, join } from 'node:path';
import { duplexPair } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [pkg] = process.argv.slice(2), { HOME:root, PI_CODING_AGENT_DIR:agentDir } = process.env;
const workspace = process.cwd();
assert.ok(/^\/tmp\/ferry-live-pi-[A-Za-z0-9]+$/.test(root) && workspace === join(root,'project') && agentDir === join(root,'agent'));
assert.equal(process.permission.has('net'),false);
assert.equal(process.permission.has('child'),false);
assert.throws(() => readFileSync('/etc/passwd'), { code:'EACCES' }); // Landlock, not a mock of fs
const marker = 'Disposable project context for the stock-Web verification.';
const proof = 'This value came from the ordinary Pi read tool.';
writeFileSync(join(workspace,'AGENTS.md'),marker);
writeFileSync(join(workspace,'proof.txt'),proof);
writeFileSync(join(agentDir,'models.json'),JSON.stringify({providers:{fixture:{baseUrl:'http://127.0.0.1:1/v1',api:'openai-completions',apiKey:'fixture-only',models:[{id:'stock-web-test'}]}}}));
const extension = fileURLToPath(new URL('../pi-extension.mjs',import.meta.url));
writeFileSync(join(agentDir,'settings.json'),JSON.stringify({ packages:[extension], defaultProvider:'fixture',defaultModel:'stock-web-test', retry:{enabled:false},cacheWarming:'off' }));
const telegram = join(agentDir,'telegram.json');
writeFileSync(telegram,'{}\n'); utimesSync(telegram,1,2);
const token = 'ferry_int_' + randomBytes(32).toString('base64url');
mkdirSync(join(root,'.ferry-pi-private'),{mode:0o700});
writeFileSync(join(root,'.ferry-pi-private','bridge.token'),token,{mode:0o600});

// Real node:http ClientRequests + Server/IncomingMessages, exchanged over an
// in-memory duplex pair instead of a socket. No port is opened even on loopback.
const generation = 'a'.repeat(32), origin = 'http://127.0.0.1:42817';
let claims = 0, busyClaims = 0, clientId, nextId = 0, waiting, outstanding, protocolError;
const unexpected = [];
const bridge = http.createServer(async (req,res) => {
  try {
    assert.equal(req.method,'POST'); assert.ok(req.headers.authorization === 'Bearer '+token,'wrong fixture credential');
    let raw = ''; for await (const bytes of req) raw += bytes;
    const body = JSON.parse(raw);
    clientId ??= body.client_id; assert.match(clientId,/^[0-9a-f]{32}$/); assert.equal(body.client_id,clientId);
    let reply;
    if (req.url === '/api/v1/ai/claim') {
      claims++; assert.equal(body.controls_version,2); assert.equal(typeof body.busy,'boolean');
      if (body.busy) busyClaims++;
      const job = !body.busy || waiting?.payload.text === '/abort' ? waiting : null;
      if (job) { assert.equal(outstanding,undefined); outstanding = waiting; waiting = undefined; }
      reply = { generation, queue_count:0, job:job?.payload ?? null };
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

const { loadPiWeb } = await import('../../host/pi-web.mjs');
const { pinnedLivePiWeb } = await import('../live-pi-web.mjs');
const native = await pinnedLivePiWeb(pkg);
const {sdk, manager} = await loadPiWeb({pkg}); // Independent oracle: SDK class and the manager used by the Web UI.
const ai = await import(pathToFileURL(join(dirname(dirname(pkg)),'@earendil-works/pi-ai/dist/index.js')));
assert.equal(sdk.getAgentDir(),agentDir);
const first = (await manager.OF('control','',workspace)).session;
const second = await native.createRegular(workspace);
const wrappers = [first,second], logs = new Map(), calls = [], tools = new Map(), inners = new Map(), reads = [];
const firstOnly = 'First Web session private history.', secondOnly = 'Second Web session local history.';
const remote = 'Inspect the fixture file.', follow = 'Give more detail.';
const final = 'File checked.', detail = 'Follow-up stayed in the second Web session.';
function fakeInference(w, model, ctx) {
  const last = ctx.messages.at(-1), input = JSON.stringify(last.content);
  const system = ctx.messages.filter(m=>m.role==='system'); // SDK 1.6 carries tool declarations in system messages.
  calls.push({w,input,messages:JSON.stringify(ctx.messages),tools:system.flatMap(m=>m.toolsAdded ?? []).map(t=>t.name),system:JSON.stringify(system)});
  const toolCall = last.role === 'user' && input.includes(remote);
  const text = last.role === 'toolResult' ? final+'\n<!-- ferry_button [[{Details|'+follow+'}]] -->' : input.includes(follow) ? detail : 'Local turn complete.';
  const stream = ai.createAssistantMessageEventStream();
  const msg = { role:'assistant', provider:model.provider, api:model.api, model:model.id, timestamp:Date.now(),
    content:toolCall ? [{type:'toolCall',id:'fixture-read',name:'read',arguments:{path:'proof.txt'}}] : [{type:'text',text}],
    stopReason:toolCall?'toolUse':'stop', usage:{input:5,output:2,totalTokens:7,cacheRead:0,cacheWrite:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}} };
  stream.push({type:'start',partial:{...msg,content:[]}});
  stream.push({type:'done',reason:msg.stopReason,message:msg}); stream.end(); return stream;
}
async function web(w,message) {
  await w.send({type:'prompt',message});
  await until(() => !w.isRunning() && w.getDebugSnapshot().run.mutatingCommands === 0,'Web command settled');
}
try {
  for (const w of wrappers) {
    await w.waitUntilReady();
    assert.equal(w.cwd,workspace); assert.ok(w.isAlive() && !w.isChatOnly() && !w.hasSuppressedCompletionNotifications());
    assert.ok(w.inner instanceof sdk.AgentSession); assert.equal(w.inner.sessionManager.getSessionId(),w.sessionId);
    assert.equal(manager.hH(w.sessionId),w); assert.equal(native.findLive(w.sessionId),w);
    inners.set(w,w.inner); tools.set(w,w.inner.getActiveToolNames()); for (const name of ['read','bash','edit','write']) assert.ok(tools.get(w).includes(name));
    const {commands} = await w.send({type:'get_commands'});
    assert.deepEqual(commands.map(c=>c.name).filter(n=>n.startsWith('ferry-')).sort(),['ferry-connect','ferry-disconnect','ferry-share','ferry-status','ferry-unshare']);
    assert.ok(!commands.some(c=>c.name.startsWith('telegram-')));
    assert.equal(w.inner.model.id,'stock-web-test'); assert.ok(w.inner.systemPrompt.includes(marker));
    // Replace just this disposable Agent's provider stream. Real prompt, system
    // instructions, extensions, tools, storage and Web subscriptions stay bound.
    w.inner.agent.streamFunction = (m,c) => fakeInference(w,m,c);
    const events = []; logs.set(w,events);
    w.onEvent(e => {
      if (e.toolName === 'read' && ['tool_execution_start','tool_execution_end'].includes(e.type)) reads.push([w.sessionId,e.type]);
      if (e.type === 'extension_ui_request') {
        events.push(e);
        if (e.method === 'input' || e.method === 'confirm') {
          const answer = e.method === 'confirm' ? {confirmed:true} : {value:e.placeholder};
          void w.send({type:'extension_ui_response',id:e.id,...answer}).catch(err=>{protocolError=err;});
        }
      }
    });
  }
  assert.notEqual(first.sessionId,second.sessionId);
  assert.equal(native.findLive(second.sessionId.slice(0,8)),undefined);
  await web(first,firstOnly); await web(second,secondOnly);
  assert.ok(calls.every(call => !call.system.includes('shared Ferry Agent timeline')), 'ordinary Pi inputs are not Ferry turns');
  const count = calls.length; assert.equal(count,2,wrappers.map(w=>w.inner.messages.at(-1)?.errorMessage).join('; ')); assert.equal(claims,0,'no auto-connect');
  assert.deepEqual(manager.Bp().map(r=>r.id).sort(),wrappers.map(w=>w.sessionId).sort()); // NOT includeTransient
  for (const w of wrappers) assert.ok(w.sessionFile.startsWith(agentDir+'/sessions/'));
  await web(first,'/ferry-connect');
  const messages = w => logs.get(w).filter(e=>e.method==='notify').map(e=>e.message).join('\n');
  assert.match(messages(first),/Connected\. Open Agent/,messages(first)); assert.ok(claims>0);
  const panel = await ferry('command','/start'); assert.ok(!panel.error && panel.inline_keyboard.flat().some(b=>b.command==='/model'));
  first.inner.setSessionName('Fixture shared first'); second.inner.setSessionName('Fixture private second');
  const compact = await ferry('command','/compact'); assert.match(compact.text,/did not start compaction/i); assert.equal(compact.inline_keyboard,undefined); assert.equal(calls.length,count,'no remote compaction on a multi-writer live session');
  const before = await ferry('command','/sessions active');
  assert.match(before.text,/Fixture shared first/); assert.doesNotMatch(before.text,/Fixture private second/);
  const denied = await ferry('command',`/sessions ${second.sessionId}`); assert.equal(denied.error,true);
  await web(second,'/ferry-share'); assert.match(messages(second),/Shared\./);
  const after = await ferry('command','/sessions active'); assert.match(after.text,/Fixture private second/);
  const selected = await ferry('command',`/sessions ${second.sessionId}`);
  assert.match(selected.text,/Connected to Fixture private second/); assert.equal(calls.length,count,'no model work for controls');
  const answer = await ferry('prompt',remote);
  assert.equal(answer.text,final); assert.ok(!answer.error);
  const ticket = answer.inline_keyboard.flat().find(b=>b.text==='Details')?.prompt; assert.match(ticket,/^ferry:follow:/);
  const next = await ferry('action',ticket); assert.equal(next.text,detail); assert.ok(!next.error);
  assert.deepEqual(reads,[[second.sessionId,'tool_execution_start'],[second.sessionId,'tool_execution_end']]);
  const remoteCalls = calls.slice(count); assert.equal(remoteCalls.length,3,'one read, one answer, one follow-up');
  for (const call of remoteCalls) {
    assert.equal(call.w,second); assert.ok(call.messages.includes(secondOnly) && !call.messages.includes(firstOnly));
    assert.ok(call.system.includes(marker)); assert.ok(call.system.includes('shared Ferry Agent timeline'), 'only the marked turn gets delivery guidance'); assert.ok(call.tools.includes('read'));
  }
  assert.ok(remoteCalls[1].input.includes(proof)); assert.ok(remoteCalls[2].messages.includes(final) && remoteCalls[2].input.includes(follow));
  const replay = await ferry('action',ticket); assert.equal(replay.error,true); assert.equal(calls.length,count+3);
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
  assert.ok(fresh.inner.systemPrompt.includes(marker)); assert.equal(calls.length,count+3);
  // This turn belongs to Web, not Ferry. Even when it is on Ferry's selected
  // wrapper neither a remote /abort nor stopping the connector may cancel it.
  const hold = Promise.withResolvers(); let localSignal;
  fresh.inner.agent.streamFunction = async (m,c,options) => {
    localSignal = options.signal; await hold.promise; return fakeInference(fresh,m,c);
  };
  const local = web(fresh,'Ordinary Web work during Ferry disconnect.');
  try {
    await until(()=>localSignal,'local Web turn reached provider');
    const beforeBusy = busyClaims; await until(()=>busyClaims > beforeBusy,'Ferry heartbeat reports Web busy');
    const abort = await ferry('command','/abort'); assert.match(abort.text,/No active local turn to interrupt/);
    await web(first,'/ferry-disconnect'); assert.match(messages(first),/Ferry disconnected/);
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
  assert.deepEqual(unexpected,[]); assert.ifError(protocolError);
} finally { for (const w of wrappers) await w.shutdown(); bridge.close(); }
console.log('LIVE_PI_WEB_OK');
// Separate a successful proof from natural exit. Do not mask a leaked poll or Web handle.
setTimeout(() => { console.error('Disposable Web child retained handles after shutdown.'); process.exit(1); },3000).unref();
