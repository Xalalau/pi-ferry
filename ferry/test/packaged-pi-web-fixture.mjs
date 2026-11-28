// Copied into the disposable profile sandbox by packaged-pi-web.test.mjs. There
// is no readable checkout here and no injected Ferry/session/worker ports.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { duplexPair } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import {root,agentDir,firstOnly,secondOnly,remote,follow,final,detail,proof,prepareProfile,sessions,web,until,checkVisible,checkedToolFollowup} from './live-pi-web-session-fixture.mjs';

const [pkg,origin,checkoutEntry,qualification] = process.argv.slice(2);
const withBrowser = qualification === 'browser-media', browserDone = Promise.withResolvers();
const steps = new Map(['addModel','replaceModel','removeModel','holdSwitch','releaseSwitch','hold','release'].map(name=>[name,Promise.withResolvers()]));
prepareProfile({},withBrowser ? {input:['text','image']} : {},withBrowser); // no packages/extension path override; stock resource discovery only
assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
assert.throws(()=>readFileSync(checkoutEntry),{code:'EACCES'});
const installed = join(agentDir,'extensions/pi-ferry/runtime/');
const apiAgent = new http.Agent({keepAlive:false}), routes = [], pending = new Map();
let dials = 0, unexpected = 0, cutNext = false, cut;
// Inject only at the dial boundary. Real node:http serializes and parses both
// sides of every exchange with Go, including auth, generation, lease and API errors.
const createSocket = http.Agent.prototype.createSocket;
http.Agent.prototype.createSocket = function(req,opts,cb) {
  const bridge = this !== apiAgent;
  if (bridge) routes.push(req.path);
  const loseAck = bridge && cutNext && req.path === '/api/v1/ai/result';
  if (loseAck) cutNext = false;
  return createSocket.call(this,req,{...opts,loseAck},cb);
};
http.Agent.prototype.createConnection = (opts,done) => {
  if (opts.protocol !== 'http:' || opts.host !== '127.0.0.1' || String(opts.port)!==new URL(origin).port || opts.socketPath) {
    unexpected++; throw Error('Non-fixture dial refused.');
  }
  pending.set(++dials,socket=>{
    assert.equal(socket.remoteAddress,'127.0.0.1'); assert.equal(String(socket.remotePort),new URL(origin).port);
    if (!opts.loseAck) { done(null,socket); return; }
    // A single result reaches Go unchanged. Hold ALL real response bytes on the
    // network side until the joined device witnesses the commit; cut without
    // passing even a status line to the connector. Never synthesize an ACK.
    const [client,wire] = duplexPair(); wire.pipe(socket);
    let prefix = ''; socket.on('data',bytes=>{
      if (cut) return;
      prefix = (prefix+bytes.toString('latin1')).slice(0,32);
      if (prefix.length < 13) return; // TCP may split even the HTTP status line.
      assert.match(prefix,/^HTTP\/1\.1 200 /);
      cut = () => { socket.destroy(); wire.destroy(); client.destroy(); };
    });
    done(null,client);
  });
  process.send(dials);
};
process.on('message',(id,socket)=>{
  if (withBrowser && id?.event==='media-browser-complete' && !socket) {browserDone.resolve();return;}
  if (withBrowser && id?.event==='web-writer-step' && !socket) {assert.ok(steps.has(id.name)); steps.get(id.name).resolve();return;}
  assert.ok(pending.has(id) && socket); const ready = pending.get(id); pending.delete(id); ready(socket);
});

const hex = () => randomBytes(16).toString('hex');
// Reconnection waits on real backoff and Ferry's 15 s heartbeat window; poll longer than until().
async function eventually(check, what, ms = 45000) {
  for (const end = Date.now() + ms; Date.now() < end; await delay(200)) { const v = await check(); if (v) return v; }
  assert.fail(`Timed out: ${what}`);
}
async function api(path,token,method = 'GET',body,codes = [200]) {
  const req = http.request(origin+'/api/v1'+path,{method,agent:apiAgent,signal:AbortSignal.timeout(3000),headers:{
    ...(token && {Authorization:'Bearer '+token}),...(body && {'Content-Type':'application/json'})}});
  const response = new Promise((ok,fail)=>{ req.once('response',ok); req.once('error',fail); });
  req.end(body ? JSON.stringify(body) : undefined);
  const res = await response; let raw = ''; for await (const bytes of res) raw += bytes;
  assert.ok(codes.includes(res.statusCode),`${method} ${path} expected ${codes.join('/')}, got ${res.statusCode}`);
  return JSON.parse(raw);
}
const {token:device} = await api('/access/join',null,'POST',{device_name:'Disposable joined device',password:''},[201]);
const state = () => api('/settings/local-ai',device);
const off = await state(); assert.equal(off.enabled,false); assert.equal(off.can_operate,true);
const enabled = await api('/settings/local-ai',device,'PUT',{revision:off.revision,enabled:true});
const timeline = `/timelines/${enabled.timeline_id}`, grants = '/settings/integrations';
const grant = await api(grants,device,'POST',{name:'Fixture grant',scope:'ai_bridge',timeline_id:enabled.timeline_id},[201]);
const credential = grant.token; assert.ok(/^ferry_int_[\w-]{43}$/.test(credential));
mkdirSync(join(root,'.ferry-pi-private'),{mode:0o700}); const file = join(root,'.ferry-pi-private/bridge.token');
writeFileSync(file,credential,{mode:0o600,flag:'wx'}); utimesSync(file,1,2);
let revision = (await state()).revision;
const invoke = (kind,value,codes = [201]) => api(timeline+'/interactions',device,'POST',
  {id:hex(),revision,kind,...(kind==='action'?{callback_data:value}:{text:value})},codes);
const receipt = async job => { const r = await api(timeline+'/interactions/'+job.id,device); assert.equal(r.id,job.id); return r.state; };
const done = job => until(async()=>{const s = await receipt(job); assert.ok(['queued','claimed','completed'].includes(s),`unexpected receipt: ${s}`); return s==='completed';},'completed device receipt');
const history = async () => (await api(timeline+'/messages',device)).messages;
const replies = async () => (await history()).filter(m=>m.agent);

let consent = false, typedToken = credential; // the operator pastes the token itself
const h = await sessions({pkg,runtime:pathToFileURL(installed),sentinel:true,answerUI:(_w,e)=>{
  if (e.method==='confirm') return {confirmed:consent};
  return {value:e.title.includes('origin') ? origin : e.title.startsWith('Ferry AI token') ? typedToken : e.placeholder};
}});
const {first,second,wrappers,calls,logs,manager,tools,fakeInference,status} = h;
const notices = () => logs.get(second).filter(e=>e.method==='notify').map(e=>e.message);
const decisions = () => logs.get(second).filter(e=>['input','confirm'].includes(e.method));
const results = () => routes.filter(path=>path==='/api/v1/ai/result').length;
const foreign = 'This ordinary Web answer must never appear on Ferry.';
const retired = 'Retired activation output must never be published.';
const replaced = 'New operator activation answered once.';
let release;
try {
  first.inner.agent.streamFunction = (m,c)=>fakeInference(first,m,c,foreign);
  await web(first,firstOnly); await web(second,secondOnly); assert.equal(calls.length,2); checkVisible(h);
  assert.ok(calls.every(c=>!c.system.includes('shared Ferry Agent timeline')));
  assert.equal(routes.length,0); assert.equal((await state()).online,false);
  await web(second,'/ferry-connect'); // decline first; no secret intake or claim
  assert.deepEqual(decisions().map(e=>e.method),['input','confirm']);
  const warning = decisions()[1]; assert.ok(JSON.stringify(warning).includes(origin));
  assert.match(JSON.stringify(warning),/tools and permissions/); assert.equal(statSync(file).atimeMs,1000);
  assert.equal(routes.length,0); assert.equal((await state()).online,false);
  consent = true; await web(second,'/ferry-connect');
  assert.deepEqual(decisions().slice(2).map(e=>e.method),['input','confirm','input']);
  assert.match(decisions().at(-1).title,/^Ferry AI token/); assert.equal(readFileSync(file,'utf8'),credential+'\n','typed token kept in the default private file');
  assert.equal(statSync(file).mode & 0o7777,0o600); assert.match(notices().at(-1),/Connected\. Open Agent/);
  const registration = await state(); assert.equal(registration.online,true);
  const mediaV1 = registration.media_version === 1;
  await status(first,/not shared/); await status(second,/shared and selected/);
  await web(first,'/ferry-share'); await status(first,/shared but not selected/);
  await web(first,'/ferry-unshare'); await status(first,/not shared/); await status(second,/shared and selected/);
  assert.equal((await state()).online,true); assert.equal(calls.length,2,'no inference for local controls');
  const job = await invoke('prompt',remote); await done(job);
  const [answer] = await replies(); assert.equal(answer.text,final);
  const keys = answer.reply_markup.inline_keyboard.flat(); assert.deepEqual(keys.map(b=>b.text),['Details']);
  const key = keys[0].callback_data; assert.match(key,/^[0-9a-f]{32}$/);
  const click = await invoke('action',key); await done(click);
  assert.deepEqual((await replies()).map(m=>m.text).sort(),[final,detail].sort());
  await invoke('action',key,[404,409,410]); checkedToolFollowup(h,2);
  assert.equal(results(),2);

  // Rotate the real grant while one prompt has LEFT the Go queue and another
  // is still waiting. Release a real late model completion after rotation.
  const held = Promise.withResolvers(); release = held.resolve; let entered = false;
  second.inner.agent.streamFunction = async (m,c)=>{ entered=true; await held.promise; return fakeInference(second,m,c,retired); };
  const old = await invoke('prompt','Hold this Ferry turn for grant rotation.'); await until(()=>entered,'in-flight provider');
  assert.equal(await receipt(old),'claimed');
  const waiting = await invoke('prompt','This waiting prompt must not run.'); assert.equal(await receipt(waiting),'queued');
  await web(first,'Ordinary Web work in the private session.');
  const rotated = await api(`${grants}/${grant.id}/regenerate`,device,'POST'); assert.equal(rotated.id,grant.id);
  assert.ok(/^ferry_int_[\w-]{43}$/.test(rotated.token) && rotated.token!==credential);
  assert.equal(await receipt(old),'unknown'); assert.equal(await receipt(waiting),'cancelled');
  const current = await state(); assert.equal(current.online,false); assert.notEqual(current.revision,revision); revision=current.revision;
  await api('/ai/claim',credential,'POST',{client_id:hex(),busy:false,controls_version:2},[401]);
  // Decided (Victor, 2026-11-28): the receiver never gives up. After the rotation it keeps
  // retrying with the revoked token, sends nothing else and replays nothing.
  release(); await until(()=>!second.isRunning(),'retired Pi turn settled');
  await eventually(async()=>{ const start = logs.get(second).length; await web(second,'/ferry-status');
    return /Ferry: (reconnecting|attaching|registering)/.test(logs.get(second).slice(start).find(e=>e.method==='notify')?.message ?? ''); },'receiver retrying after rotation');
  assert.ok(!notices().some(n=>/nothing will be replayed/i.test(n)),'no background notice');
  assert.deepEqual((await replies()).map(m=>m.text).sort(),[final,detail].sort());
  assert.ok(!calls.some(c=>c.input.includes('This waiting prompt must not run.')));
  // Pasting the regenerated token with /ferry-token is enough: no /ferry-connect or consent.
  typedToken = rotated.token; await web(second,'/ferry-token');
  assert.match(decisions().at(-1).title,/^Ferry AI token/); const decided = decisions().length;
  second.inner.agent.streamFunction = (m,c)=>fakeInference(second,m,c,replaced);
  await eventually(async()=>(await state()).online,'automatic reconnection with the regenerated token');
  const reconnected = await state(); assert.equal(reconnected.media_version,registration.media_version);
  assert.equal(decisions().length,decided,'no prompt or consent dialog');
  const restartCount = calls.length, before = results();
  cutNext = true;
  const fresh = await invoke('prompt','Answer this new prompt on the replacement activation.');
  await until(()=>cut,'real result 200 held at the TCP boundary'); await done(fresh);
  await web(first,'Private Web turn during held acknowledgement.');
  // A lost acknowledgement ends that activation; the receiver re-registers a fresh client
  // once Ferry's heartbeat window passes, and the published answer is never sent twice.
  cut(); await eventually(async()=>!(await state()).online,'lost ACK ended the activation');
  await eventually(async()=>(await state()).online,'re-registration after the lost acknowledgement');
  assert.equal(results(),before+1); assert.equal(calls.length,restartCount+2); // one Ferry, one unrelated Web
  assert.equal(await receipt(fresh),'completed'); assert.equal(await receipt(old),'unknown'); assert.equal(await receipt(waiting),'cancelled');
  // Clearing the Agent timeline changes Ferry's generation; the receiver follows by itself.
  const {revision:timelineRevision} = await api(timeline,device);
  await api(timeline+'/clear',device,'POST',{confirmation:'Delete all',revision:timelineRevision});
  await eventually(async()=>{ const s = await state(); return s.online && s.revision!==revision && s; },'re-registration after clearing the Agent timeline');
  revision = (await state()).revision;
  const cleared = 'Answer after the Agent timeline was cleared.';
  second.inner.agent.streamFunction = (m,c)=>fakeInference(second,m,c,cleared);
  const afterClear = await invoke('prompt','First prompt after clearing.'); await done(afterClear);
  assert.deepEqual((await replies()).map(m=>m.text),[cleared],'the cleared timeline holds only the new answer');
  assert.equal(decisions().length,decided,'still no prompt or consent dialog');
  const times = text=>calls.filter(c=>c.input.includes(text)).length;
  for (const text of [remote,follow,'Hold this Ferry turn for grant rotation.','Answer this new prompt on the replacement activation.','First prompt after clearing.']) {
    assert.equal(times(text),1,'a claimed input was replayed');
  }
  assert.equal(times('This waiting prompt must not run.'),0);
  const transcript = w=>readFileSync(w.sessionFile,'utf8');
  assert.ok(transcript(second).includes(proof) && transcript(second).includes(follow));
  assert.ok(transcript(first).includes(foreign) && !transcript(first).includes(remote));
  for (const w of wrappers) { assert.equal(manager.hH(w.sessionId),w); assert.ok(w.isAlive()); assert.deepEqual(w.inner.getActiveToolNames(),tools.get(w)); }
  for (const name of ['tmp/pi-telegram','tmp/telegram']) assert.ok(!existsSync(join(agentDir,name)));
  const checks = () => routes.filter(path=>path==='/api/v1/ai/attachment/check').length;
  assert.equal(checks(),mediaV1 ? 4 : 0,'four claimed prompt jobs, not the clicked action, and only when negotiated');
  // Live progress is optional display traffic: a Ferry build without the route refuses it once per turn.
  assert.equal(unexpected,0); assert.deepEqual(new Set(routes.filter(path=>path!=='/api/v1/ai/progress')),new Set(['/api/v1/ai/claim','/api/v1/ai/result',...(mediaV1 ? ['/api/v1/ai/attachment/check'] : [])]));
  if (withBrowser) {
    const {token}=await api(`${grants}/${grant.id}/regenerate`,device,'POST'); writeFileSync(file,token);
    await eventually(async()=>(await state()).online,'automatic reconnection before the browser steps');
    assert.equal((await state()).media_version,1,'live media negotiation required');
    const checksBeforeBrowser = checks();
    const {controlsPeer}=await import('./packaged-controls-fixture.mjs'), peer=await controlsPeer(h);
    const {mediaModel}=await import('./packaged-media-model.mjs'), model=await mediaModel({pkg,w:second});
    const {registerFixtureVoice}=await import('./packaged-media-voice.mjs');
    const speech=await registerFixtureVoice(second,pathToFileURL(installed));
    try {
      process.send({event:'media-browser-ready',timeline:enabled.timeline_id});
      try { await steps.get('addModel').promise; model.check(); speech.check(); }
      finally { speech.close(); model.close(); }
      assert.equal(routes.filter(path=>path==='/api/v1/ai/attachment').length,5);
      assert.equal(checks()-checksBeforeBrowser,5,'three media prompts plus STT and TTS rechecks');
      for (const name of steps.keys()) {
        await steps.get(name).promise; const model=await peer[name](); process.send({event:'web-writer-confirmed',name,model});
      }
      await browserDone.promise;
      const {messages}=await api(timeline+'/messages?limit=200',device); assert.ok(messages.length<200);
      peer.check(messages); assert.equal(checks()-checksBeforeBrowser,6,'only one further prompt admission');
    } finally { await peer.close(); }
    assert.equal(unexpected,0);
  }
  await web(second,'/ferry-disconnect'); await eventually(async()=>!(await state()).online,'explicit stop');
} finally {
  release?.(); cut?.(); for (const w of wrappers) await w.shutdown(); apiAgent.destroy(); process.disconnect();
}
console.log('PACKAGED_PI_WEB_OK');
setTimeout(()=>{console.error('Packaged Web child retained handles.');process.exit(1);},3000).unref();
