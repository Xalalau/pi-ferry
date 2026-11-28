// Invoked only by web-host.test with a disposable HOME, cwd and Web agent dir.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { startModel } from './model-fixture.mjs';
import { createWebSession } from '../web-session.mjs';
import { pinnedFerryWeb, startFerryWeb } from '../web-host.mjs';
import { modelOptions } from '../local.mjs';

const root = process.env.HOME, agentDir = process.env.PI_CODING_AGENT_DIR, workspace = process.cwd();
assert.ok(root.startsWith('/tmp/ferry-web-test-') && workspace === join(root,'project') && agentDir === join(root,'agent'));
const sessionDir = join(agentDir, 'sessions', `--${workspace.slice(1).replaceAll('/','-')}--`);
const scope = { workspace, agentDir, sessionDir, publishWorkspace: true };
const privateId = '00000000-0000-4000-8000-000000000000';
const model = await startModel(), cfg = modelOptions(model.origin, ['fixture','alternative'], ['alternative']);
let web, shutdown, reads = 0, opened = 0;
const packaged = process.argv[2] === 'packaged';
await assert.rejects(startFerryWeb({ pkg: '/absent/package', scope, ferryOrigin:'http://127.0.0.1:1', modelOrigin:model.origin, modelIds:['fixture'] }), /Stock Pi Web has no safe Ferry factory/);
// Optional: use the pinned *unmodified* SDK, header index and locked archive
// writer. Never ask its ordinary Web factory to construct or register a wrapper.
const passive = packaged && await pinnedFerryWeb({ pkg: process.argv[3], scope, openControlled: () => assert.fail('not an ambient factory') });
{
  const sdk = passive.sdk ?? await import('@earendil-works/pi-coding-agent');
  const live = new Map(), archive = { sessions: {} };
  mkdirSync(sessionDir, { recursive: true });
  const rows = allowed => {
    // Metadata-only fixture. Never consult the personal profile.
    const saved = readdirSync(sessionDir).filter(f => f.endsWith('.jsonl')).map(f => ({ id:f.split('_').at(-1).slice(0,-6), path:join(sessionDir,f), cwd:workspace }));
    return [...saved.filter(r => allowed(r.id)), { id: privateId, get name() { assert.fail('read private name'); }, cwd: '/elsewhere' },
      { id:'00000000-side', path:join(sessionDir,'side'), cwd:workspace, relation:{kind:'side'} }];
  };
  web = { sdk, rows: passive.rows ?? rows, ports: { listSaved: () => assert.fail('whole profile'), listLive: () => assert.fail('whole live registry'),
    findLive: id => { assert.notEqual(id, privateId); return live.get(id); }, resolveFile: id => rows(key => key === id).find(r => r.id === id)?.path,
    refreshIndex: () => {}, archiveState: () => { reads++; return passive ? passive.ports.archiveState() : archive; },
    setArchived: passive ? passive.ports.setArchived : (id, value) => { archive.sessions[id] = value ? {archivedAt:0} : {}; return archive; },
    ...(passive && {resolveFile: passive.ports.resolveFile}),
    async openControlled(id, file, cwd, build) {
      opened++; const sm = file ? sdk.SessionManager.open(file) : sdk.SessionManager.create(cwd,sessionDir);
      const inner = await build(sm);
      const w = { inner, sessionId: inner.sessionId, sessionFile: inner.sessionFile, cwd: sm.getCwd(), isAlive: () => true,
        isChatOnly: () => false, hasSuppressedCompletionNotifications: () => false, isRunning: () => !inner.isIdle,
        getDebugSnapshot: () => ({run:{mutatingCommands:0,pendingPrompts:0,replacement:null,waitingForMcp:false,runningTools:0,queuedMessages:0}}), async waitUntilReady() {} };
      live.set(w.sessionId, w); return {session:w};
    } } };
  shutdown = w => { live.delete(w.sessionId); w.inner.dispose(); };
}
const make = (authority = scope) => createWebSession({ web, scope: authority, models: cfg });
const sig = () => new AbortController().signal;
const pi = make();
try {
  assert.equal(pi.state(),'detached'); assert.deepEqual(pi.listSessions(),[]);
  const denied = make({ ...scope, publishWorkspace: false });
  await assert.rejects(denied.createSession()); await assert.rejects(denied.selectSession(privateId));
  assert.deepEqual(denied.listSessions(),[]); assert.equal(opened,0); assert.equal(reads,0);
  await pi.createSession(); const first = pi.info().id, w = web.ports.findLive(first);
  assert.ok(w.inner.sessionFile && pi.info().persistent); assert.equal(w.inner.sessionId,first);
  assert.ok(readFileSync(w.sessionFile,'utf8').includes('[Ferry] /new'));
  if (passive) {
    const child = web.sdk.SessionManager.create(workspace, sessionDir, { parentSession:w.sessionFile });
    child.appendMessage({ role:'user', content:[{type:'text',text:'not publishable'}], timestamp:Date.now() });
    assert.equal(await passive.ports.resolveFile(child.getSessionId()),null);
    assert.ok(!pi.listSessions().some(r => r.id === child.getSessionId()));
    await assert.rejects(pi.selectSession(child.getSessionId()));
  }
  assert.equal(pi.state(),'idle'); await pi.rename('Published project');
  assert.equal(pi.listSessions()[0].name,'Published project'); assert.deepEqual(pi.listModels(),['fixture','alternative']);
  await pi.setModel('alternative'); assert.ok(pi.thinkingLevels().includes('high')); await pi.setThinking('high');
  assert.equal(pi.info().thinking,'high'); await assert.rejects(pi.setModel('cloud'));
  await pi.setModel('fixture');
  await pi.setArchived(first,true); assert.equal(pi.listSessions()[0].archived,true);
  assert.equal(model.calls.length,0);
  const reply = await pi.run('/pick is literal',sig()); assert.equal(reply.text,'Done.');
  assert.ok(readFileSync(w.sessionFile,'utf8').includes('/pick is literal')); assert.equal(model.calls.length,1);
  assert.ok(!JSON.stringify(reply).includes('fixture-hidden-reasoning'));
  const before = model.calls.length;
  await pi.run('fixture:redirect',sig()); assert.equal(model.calls.length,before+1); // No redirect or retry.
  await pi.run('A'.repeat(12000),sig()); await pi.run('another turn',sig());
  const compacted = await pi.compact(sig()); assert.ok(compacted.tokensBefore > 0);
  const controller = new AbortController(), hold = pi.run('fixture:hold',controller.signal);
  for(let i=0; i<500 && !model.calls.some(c => JSON.stringify(c.messages.at(-1)).includes('fixture:hold')); i++) await delay(10);
  assert.equal(pi.state(),'busy'); await assert.rejects(pi.disconnect()); await assert.rejects(pi.createSession());
  controller.abort(); const cancelled = await hold; assert.ok(cancelled.error);
  await pi.disconnect(); assert.equal(pi.state(),'detached');
  await shutdown(w); await pi.selectSession(first); assert.notEqual(web.ports.findLive(first),w);
  assert.equal(pi.info().name,'Published project'); assert.equal(pi.listSessions()[0].archived,true);
  await pi.setArchived(first,false); await pi.createSession(); assert.notEqual(pi.info().id,first); assert.equal(pi.listSessions().length,2);
  assert.deepEqual(denied.listSessions(),[]); await assert.rejects(denied.selectSession(first));
  const current = web.ports.findLive(pi.info().id);
  {
    // Handed-off work blocks SDK operations, even if there is no Ferry-owned turn.
    const snapshot = current.getDebugSnapshot;
    current.getDebugSnapshot = () => ({run:{mutatingCommands:1,pendingPrompts:0,queuedMessages:1}});
    assert.equal(pi.state(),'busy'); await assert.rejects(pi.compact(sig())); await assert.rejects(pi.disconnect());
    current.getDebugSnapshot = snapshot;
    const other = web.ports.findLive(first);
    // The existing directory captured findLive, so modify the registered wrapper
    // as on an in-place SDK replacement; cancellation must not touch the successor.
    const c = new AbortController(), pending = pi.run('fixture:hold',c.signal);
    await delay(80); const inner = current.inner; current.inner = other.inner;
    c.abort(); assert.ok((await pending).error); assert.equal(pi.info().id,null);
    current.inner = inner; assert.equal(web.ports.findLive(first),other);
  }
  await pi.close(); await denied.close();
  assert.equal(web.ports.findLive(current.sessionId),current); // close releases only our selection.
  const next = make({ ...scope, publishWorkspace: false, publishedSessionIds:[first] });
  assert.deepEqual(next.listSessions().map(r=>r.id),[first]); await next.selectSession(first);
  assert.equal((await next.run('authorized warm reopen',sig())).text,'Done.'); await next.close();
  for (const id of [first,current.sessionId]) await shutdown(web.ports.findLive(id));

  // Real worker, private token intake and HTTP claim/result, no live service. Start
  // detached, ask for /new and click exactly its authenticated confirmation ticket.
  const token = 'ferry_int_'+randomBytes(32).toString('base64url'); const tokenFile = join(root,'bridge-token');
  writeFileSync(tokenFile,token,{mode:0o600});
  const jobs = ['/new'], results = []; let index = 0;
  const bridge = http.createServer(async(req,res) => {
    assert.equal(req.headers.authorization, 'Bearer '+token);
    let raw=''; for await (const chunk of req) raw+=chunk;
    const msg=JSON.parse(raw); let reply;
    if (req.url === '/api/v1/ai/claim') {
      assert.equal(msg.controls_version,2); const text=jobs.shift();
      reply = { generation:'fixture', queue_count:0, job: text ? { id:(++index).toString(16).padStart(32,'0'), lease:'opaque',kind:text.startsWith('/')?'command':'prompt',text } : null };
    } else {
      assert.equal(req.url,'/api/v1/ai/result'); results.push(msg); reply={message_id:'receipt'};
      if(index===1) jobs.push(msg.inline_keyboard.flat().find(x=>x.command?.startsWith('/pick')).command);
      if(index===2) jobs.push('worker with Web');
    }
    res.setHeader('content-type','application/json'); res.end(JSON.stringify(reply));
  });
  await new Promise(ok=>bridge.listen(0,'127.0.0.1',ok));
  const settings={web,scope,tokenFile, ferryOrigin:`http://127.0.0.1:${bridge.address().port}`,modelOrigin:model.origin, modelIds:['fixture']};
  const host = await startFerryWeb(settings);
  try {
    await assert.rejects(startFerryWeb(settings),/activation/);
    for(let i=0; i<500 && results.length<3; i++) await Promise.race([delay(10),host.done]);
    assert.equal(results[2]?.text,'Done.');
    // Shutdown while the local POST is held. stop() must join the real worker,
    // not dispose Web's session or publish an answer after cancellation.
    const before = model.calls.length; jobs.push('fixture:hold');
    for (let i=0; i<500 && model.calls.length === before; i++) await Promise.race([delay(10),host.done]);
    assert.equal(model.calls.length,before+1);
  } finally { await Promise.all([host.stop(),host.stop()]); await new Promise(ok=>bridge.close(ok)); }
  assert.equal(results.length,3);
  for(const r of web.rows(()=>true)) { const w = r.cwd===workspace && !r.relation && web.ports.findLive(r.id); if(w) await shutdown(w); }
} finally { await pi.close(); await model.close(); }
