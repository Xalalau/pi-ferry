// Stock Web 0.18.0 / SDK 1.6.0 structural doubles. No Web boot, SDK discovery,
// files, credentials or network. Unpublished lookups / enumeration are errors.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createLivePiSession } from '../live-pi-session.mjs';

const workspace = '/test/project', privateId = 'unshared-id';
const trap = () => assert.fail('crossed a forbidden port');
const signal = () => new AbortController().signal;
const tick = () => new Promise(resolve => setImmediate(resolve));
function wrapper(id) {
  const file = `/test/sessions/${id}.jsonl`, writes = [];
  const header = { type: 'session', id, cwd: workspace };
  const model = { provider: 'actual-provider', id: 'actual-model', reasoning: true, get headers() { return trap(); } };
  const models = [model, { provider: model.provider, id: 'another', reasoning: false },
    { provider: 'unsafe/provider/../name', get id() { return trap(); } }];
  const sm = { getCwd: () => workspace, getHeader: () => header, getSessionId: () => id, isPersisted: () => true,
    getSessionFile: () => file, getLeafId: () => String(writes.length), getEntries: trap,
    appendMessage: entry => { writes.push(entry); } };
  const inner = { sessionManager: sm, sessionName: 'Public title', sessionId: id, sessionFile: file, model,
    modelRuntime: { getAvailableSnapshot: () => models, async getAvailable(provider, { signal }) {
      assert.equal(provider,undefined); assert.ok(signal instanceof AbortSignal); signal.throwIfAborted(); return this.getAvailableSnapshot();
    }, getAuth: trap, checkAuth: trap, refresh: trap }, scopedModels: [],
    thinkingLevel: 'low', getAvailableThinkingLevels: () => inner.model.reasoning ? ['off','low','high'] : ['off'],
    setThinkingLevel(v, opts) { assert.deepEqual(opts, { persist:false }); this.thinkingLevel = v; },
    setModel(m, opts) { assert.deepEqual(opts, { persist:false }); this.model = m; },
    getSessionStats: () => ({ contextUsage:{ tokens:123, contextWindow:456 }, tokens:{ total:37 }, userMessages:2, assistantMessages:1, get sessionFile() { return trap(); } }),
    setSessionName(v) { this.sessionName = v; writes.push({ name:v }); }, refreshContext() { writes.push({ refresh:true }); },
    get messages() { return trap(); }, isIdle:true, hasPendingBashMessages:false, agent:{ hasQueuedMessages:() => false }, pendingMessageCount:0,
    compact:trap, abort:trap, clearQueue:trap, dispose:trap };
  const snap = { sessionId:id, state:'alive', stale:false, extensions:'bound', awaitingInput:false, customUis:0, pendingUiRequests:0, lastCommand:null,
    run:{ running:false, streaming:false, bashRunning:false, promptRunning:false, pendingPrompts:0, retrying:false, compacting:false,
      mutatingCommands:0, queuedMessages:0, runningTools:0, waitingForMcp:false, replacement:null } };
  let locked = false;
  return { get sessionId() { return this.inner.sessionId; }, get sessionFile() { return this.inner.sessionFile; }, cwd:workspace, inner, writes, models,
    snap, getDebugSnapshot: () => snap, isAlive: () => true, isRunning: () => snap.run.running, isChatOnly: () => false, hasSuppressedCompletionNotifications: () => false,
    async waitUntilReady() {}, get locked() { return locked; }, async acquirePromptAdmission() { assert.ok(!locked); locked = true; return () => { assert.ok(locked); locked = false; }; },
    send:trap, shutdown:trap };
}
function fixture(options = {}) {
  const live = new Map(), leases = new Map(), log = [];
  const sessions = new Proxy(Object.create(null), { ownKeys:trap, get(target, k) { assert.notEqual(k, privateId); return target[k]; } });
  const add = w => { live.set(w.sessionId, w); return w; };
  const ports = { workspace, listSaved:trap, listLive:trap, openSession:trap, resolveFile:trap,
    findLive(id) { assert.notEqual(id, privateId); log.push(['exact',id]); return live.get(id); },
    createRegular(cwd) { assert.equal(arguments.length,1); assert.equal(cwd, workspace); log.push(['new']); return add(wrapper(`new-pi-${live.size + 10}`)); },
    archiveState() { log.push(['archive']); return { sessions }; },
    setArchived(id, value) { log.push(['set',id,value]); sessions[id] = value ? { archivedAt:0 } : {}; return {sessions}; },
    refreshIndex() { log.push(['refresh']); }, runTurn:trap,
    keepAlive(w, current) { const l = { current }; leases.set(w,l); return () => { assert.equal(leases.get(w),l); leases.delete(w); }; },
    ...options };
  const pi = createLivePiSession(ports);
  const share = id => { const w = add(wrapper(id)); pi.publish(w); return w; };
  return { add, live, ports, leases, log, pi, share };
}

test('detached exact capability directory; local setup can bind busy without dispatching or naming', async () => {
  const {pi, log, share, ports, leases} = fixture();
  assert.equal(pi.mode,'live-pi'); assert.equal(pi.state(),'detached'); assert.deepEqual(pi.listSessions(),[]);
  assert.equal(pi.info().id,null); assert.deepEqual(pi.listModels(),[]); assert.equal(pi.isPublished({}),false);
  await assert.rejects(pi.selectSession(privateId)); await assert.rejects(pi.setArchived(privateId,true)); assert.deepEqual(log,[]);
  const w = share('first-pi'); assert.equal(pi.info().id,null); assert.deepEqual(leases.size,0);
  w.snap.run.mutatingCommands++; w.inner.isIdle = false;
  assert.equal(pi.publish(w), w.sessionId); await assert.rejects(pi.selectSession(w.sessionId));
  pi.attachPublished(w); assert.equal(pi.info().id,w.sessionId); assert.equal(pi.state(),'busy'); assert.ok(leases.get(w).current());
  await assert.rejects(pi.rename('remote write')); await assert.rejects(pi.run('remote',signal()));
  w.snap.run.mutatingCommands--; w.inner.isIdle = true; assert.equal(pi.state(),'idle'); assert.deepEqual(w.writes,[]);
  const second = share('second-pi'); assert.throws(() => pi.attachPublished(second));
  assert.deepEqual(pi.listSessions().map(r => r.id), [w.sessionId,second.sessionId]);
  const fresh = createLivePiSession(ports); assert.equal(fresh.state(),'detached'); assert.equal(fresh.isPublished(w),false);
  assert.deepEqual(fresh.listSessions(),[]); await assert.rejects(fresh.selectSession(w.sessionId)); fresh.close();
  await pi.selectSession(second.sessionId); assert.equal(leases.has(w),false); await pi.disconnect(); assert.equal(pi.isPublished(w),true); assert.throws(() => pi.attachPublished(w));
  pi.close(); assert.equal(leases.size,0); assert.equal(pi.state(),'unavailable'); assert.equal(pi.isPublished(w),false); assert.throws(() => pi.publish(w));
});

test('publication refuses an ambiguous registry and ineligible roots before path, name or history disclosure', () => {
  for (const block of [w => w.isAlive = () => false, w => w.isChatOnly = () => true,
    w => w.hasSuppressedCompletionNotifications = () => true, w => w.sideChat = true, w => w.cwd = '/other',
    w => w.inner.sessionManager.getHeader().parentSession = '/private/parent', w => w.inner.sessionManager.isPersisted = () => false,
    w => w.inner.sessionManager.getHeader = () => null]) {
    const {pi,add} = fixture(), w = add(wrapper('blocked-pi')); block(w);
    Object.defineProperty(w,'sessionFile',{get:trap}); Object.defineProperty(w.inner,'sessionName',{get:trap});
    assert.throws(() => pi.publish(w), /unavailable/); assert.deepEqual(pi.listSessions(),[]); pi.close();
  }
  const {pi,live} = fixture(), w = wrapper('ambiguous-pi'); live.set(w.sessionId,[w,w]);
  assert.throws(() => pi.publish(w)); assert.equal(pi.isPublished(w),false);
  live.set(w.sessionId, wrapper(w.sessionId)); Object.defineProperty(w,'inner',{get:trap});
  Object.defineProperty(w,'sessionId',{value:'ambiguous-pi'}); assert.throws(() => pi.publish(w),/unavailable/);
  assert.throws(() => pi.publish('ambiguous-pi')); pi.close();
});

test('replacement cannot inherit authority or expose a successor, even on wrapper reuse', async () => {
  for (const replaceInner of [false,true]) {
    const {pi,share,live,log} = fixture(), w = share('shared-pi'), id = w.sessionId, original = w.inner;
    pi.attachPublished(w); const rogue = new Proxy({}, {get:trap});
    if (replaceInner) w.inner = rogue; else live.set(id,rogue);
    const start = log.length; assert.equal(pi.isPublished(w),true); assert.equal(pi.isPublished(rogue),false); assert.equal(log.length,start);
    assert.equal(pi.state(),'unavailable'); assert.equal(pi.info().id,null); assert.deepEqual(pi.listSessions(),[]);
    assert.deepEqual(pi.listModels(),[]); assert.equal(pi.modelDescriptor('actual-model'),undefined);
    await assert.rejects(pi.rename('invalid')); await assert.rejects(pi.selectSession(id));
    live.set(id,w); w.inner = original; assert.equal(pi.info().id,null); assert.equal(pi.isPublished(w),true);
    assert.equal(pi.publication(w),'stale'); assert.equal(pi.unpublish(w),'stale'); assert.equal(pi.state(),'unavailable');
    assert.throws(() => pi.publish(w)); pi.close();
  }
});

test('controls project only real bounded metadata and select the requested SDK model', async () => {
  const {pi,share,log} = fixture(), w = share('public-pi'); pi.attachPublished(w);
  assert.deepEqual(pi.info(),{id:'public-pi',name:'Public title',provider:'actual-provider',model:'actual-model',thinking:'low',persistent:true,
    tokens:123,contextWindow:456,totalTokens:37,userMessages:2,assistantMessages:1});
  assert.deepEqual(pi.listModels(),['actual-model','another']); assert.deepEqual(pi.modelDescriptor('another'),{id:'another',provider:'actual-provider',reasoning:false});
  assert.deepEqual(pi.thinkingLevels(),['off','low','high']); await pi.setThinking('high'); assert.equal(pi.info().thinking,'high');
  await assert.rejects(pi.setThinking('supersecret'));
  await pi.setModel('another','actual-provider'); assert.equal(pi.info().model,'another');
  assert.deepEqual(pi.thinkingLevels(),['off']); await pi.rename('  Via SDK  '); assert.deepEqual(w.writes,[{name:'Via SDK'}]);
  assert.ok(log.some(([method]) => method === 'refresh')); await assert.rejects(pi.rename('invisible\u200b'));
  w.inner.sessionName = 'ferry_int_' + 'x'.repeat(43); assert.equal(pi.info().name,'Published session');
  await pi.setArchived(w.sessionId,true); assert.deepEqual(pi.listSessions(),[{id:w.sessionId,name:'Published session',archived:true,busy:false}]);
  await pi.setArchived(w.sessionId,false); assert.equal(pi.listSessions()[0].archived,false);
  pi.close();
});

test('full selected runtime snapshot across providers and outside cycle scope, including safe nested local IDs', async () => {
  const {pi,share} = fixture(), w = share('catalogue-pi'), other = share('other-pi');
  assert.deepEqual(await pi.listModelDescriptors(),[]); pi.attachPublished(w);
  const local = { provider:'llama-cpp', id:'ggml-org/collection/Qwen2.5-7B.Q4_K_M.gguf', reasoning:true,
    get baseUrl() { return trap(); }, get headers() { return trap(); }, get name() { return trap(); } };
  const tagged = { provider:'ollama', id:'family/model:32b', reasoning:'not a boolean' };
  w.inner.scopedModels = [{model:w.inner.model}];
  w.models.push(local,tagged,...['unsafe\n','/private/path','namespace/../private','C:/private/model',
    'https://host.test/model','127.0.0.1:11434/model','host.test:8080/model','ferry_int_'+'x'.repeat(43)].map(id => ({provider:'local',id})));
  const rows = await pi.listModelDescriptors(); assert.deepEqual(rows,[
    {provider:'actual-provider',id:'actual-model',reasoning:true},{provider:'actual-provider',id:'another',reasoning:false},
    {provider:local.provider,id:local.id,reasoning:true},{provider:tagged.provider,id:tagged.id,reasoning:false}]);
  rows[2].id = 'tampered'; rows.pop(); assert.equal((await pi.listModelDescriptors())[2].id,local.id);
  w.models.push({provider:'ollama',id:'gemma:3'}); assert.equal(pi.modelDescriptor('gemma:3','ollama')?.id,'gemma:3');
  await assert.rejects(pi.setModel(local.id)); // Even a currently unique ID cannot stand in for the caller's provider.
  await pi.setModel(local.id,local.provider); assert.equal(w.inner.model,local);
  // The SDK (not Ferry) owns registry replacement. The active model is not availability proof.
  const remaining = [tagged]; w.inner.modelRuntime.getAvailableSnapshot = () => remaining;
  assert.deepEqual(await pi.listModelDescriptors(),[{provider:tagged.provider,id:tagged.id,reasoning:false}]);
  assert.equal(pi.modelDescriptor(local.id,local.provider),undefined); await assert.rejects(pi.setModel(local.id,local.provider));
  await pi.selectSession(other.sessionId); assert.deepEqual(pi.listModels(),['actual-model','another']);
  await pi.disconnect(); assert.deepEqual(await pi.listModelDescriptors(),[]); pi.close();
});

test('identity is the exact case-sensitive provider/id pair, never the active provider or first matching row', async () => {
  const {pi,share} = fixture(), w = share('identity-pi'); pi.attachPublished(w);
  const a = w.inner.model, b = {provider:'other-provider',id:a.id,reasoning:false}; w.models.push(b);
  assert.deepEqual((await pi.listModelDescriptors()).filter(row=>row.id === a.id),[
    {id:a.id,provider:a.provider,reasoning:true},{id:b.id,provider:b.provider,reasoning:false}]);
  assert.deepEqual(pi.listModels(),['another']); assert.equal(pi.modelDescriptor(a.id),undefined);
  assert.deepEqual(pi.modelDescriptor(b.id,b.provider),b);
  for (const provider of [undefined,null,'',b.provider.toUpperCase()]) await assert.rejects(pi.setModel(b.id,provider));
  assert.equal(w.inner.model,a); await pi.setModel(b.id,b.provider); assert.equal(w.inner.model,b);
  w.models.push(b,b); // A same-pair collision stays ambiguous even for the active object and on a third occurrence.
  assert.deepEqual((await pi.listModelDescriptors()).filter(row=>row.id === a.id),[{id:a.id,provider:a.provider,reasoning:true}]);
  assert.equal(pi.modelDescriptor(b.id,b.provider),undefined); assert.equal(pi.modelDescriptor(b.id),undefined);
  await assert.rejects(pi.setModel(b.id,b.provider)); await pi.setModel(a.id,a.provider); assert.equal(w.inner.model,a); pi.close();
});

test('model selection rereads the exact pair under prompt admission; no retarget on registry change', async () => {
  for (const change of ['moved','ambiguous','updated','runtime','abort']) {
    const {pi,share} = fixture(), w = share('admission-pi'); pi.attachPublished(w);
    const original = w.inner.model, choice = pi.modelDescriptor('another'), row = {...choice,reasoning:true};
    const lock = Promise.withResolvers(); let released = false;
    w.acquirePromptAdmission = () => lock.promise;
    const cancel = new AbortController(), selecting = pi.setModel(choice.id,choice.provider,cancel.signal);
    w.inner.modelRuntime.getAvailableSnapshot = () => change === 'moved' ? [{...row,provider:'other'}] : change === 'ambiguous' ? [row,choice] : [row];
    if (change === 'runtime') w.inner.modelRuntime = {...w.inner.modelRuntime};
    if (change === 'abort') cancel.abort();
    lock.resolve(() => { released = true; });
    if (change === 'updated') { await selecting; assert.equal(w.inner.model,row); }
    else { await assert.rejects(selecting); assert.equal(w.inner.model,original); }
    assert.ok(released); pi.close();
  }
});

test('picker asks only the selected runtime for all available models, never substitutes its old snapshot on error', async () => {
  const {pi,share} = fixture(), w = share('dynamic-pi'), other = share('other-pi'); pi.attachPublished(w);
  const runtime = w.inner.modelRuntime, local = {provider:'local',id:'hot/model',reasoning:true};
  let published = w.models, next = [local], calls = 0;
  other.inner.modelRuntime.getAvailable = trap;
  runtime.getAvailableSnapshot = () => published;
  runtime.getAvailable = async (provider, options) => {
    calls++; assert.equal(provider,undefined); assert.deepEqual(Object.keys(options),['signal']); options.signal.throwIfAborted();
    if (next instanceof Error) throw next;
    return published = next;
  };
  assert.deepEqual(pi.listModels(),['actual-model','another']); // Legacy synchronous snapshot, not a picker opening.
  assert.deepEqual(await pi.listModelDescriptors(),[local]); next = [];
  assert.deepEqual(await pi.listModelDescriptors(),[]);
  published = [local]; next = Error('private-provider-diagnostic');
  await assert.rejects(pi.listModelDescriptors(),{ message:'Live Pi operation unavailable or no longer authorized.' });
  await assert.rejects(pi.listModelDescriptors(AbortSignal.abort())); assert.equal(calls,3); pi.close();
});

test('availability wait fences selection epoch, runtime, published array and model scope before projecting any row', async () => {
  for (const fault of ['away-and-back','inner','runtime','array','model','scope','thinking']) {
    const {pi,share,live} = fixture(), w = share('waiting-pi'), other = share('other-pi'); pi.attachPublished(w);
    const wait = Promise.withResolvers(), runtime = w.inner.modelRuntime;
    let projections = 0;
    const rows = [{get provider() { projections++; return 'must-not-read'; }}]; let published = rows;
    runtime.getAvailableSnapshot = () => published; runtime.getAvailable = () => wait.promise;
    const failed = assert.rejects(pi.listModelDescriptors(), /unavailable/);
    if (fault === 'away-and-back') { await pi.selectSession(other.sessionId); await pi.selectSession(w.sessionId); await failed; }
    if (fault === 'inner') live.set(w.sessionId,new Proxy({},{get:trap}));
    if (fault === 'runtime') w.inner.modelRuntime = new Proxy({},{get:trap});
    if (fault === 'array') published = [];
    if (fault === 'model') w.inner.model = {...w.models[1]};
    if (fault === 'scope') w.inner.scopedModels = [];
    if (fault === 'thinking') w.inner.thinkingLevel = 'off';
    wait.resolve(rows); await failed; assert.equal(projections,0); pi.close();
  }
});

test('availability reads stop on caller abort, timeout, supersession or close even if a provider ignores the signal', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  for (const stop of ['abort','timeout','new-read','close']) {
    const {pi,share} = fixture(), w = share('blocked-pi'); pi.attachPublished(w);
    const wait = Promise.withResolvers(), caller = new AbortController(), runtime = w.inner.modelRuntime; let sdkSignal;
    runtime.getAvailable = (_provider, {signal}) => { sdkSignal = signal; return wait.promise; };
    const failed = assert.rejects(pi.listModelDescriptors(caller.signal), /unavailable/);
    if (stop === 'abort') caller.abort();
    if (stop === 'timeout') t.mock.timers.tick(5000);
    if (stop === 'close') pi.close();
    if (stop === 'new-read') {
      runtime.getAvailable = async () => w.models;
      assert.equal((await pi.listModelDescriptors()).length,2);
    }
    assert.ok(sdkSignal.aborted); await failed; // No dependency on settlement of wait.promise.
    wait.reject(Error('late provider failure')); await tick(); pi.close();
  }
});

test('catalogue has no 128-row cutoff and a late local model remains selectable', async () => {
  const {pi,share} = fixture(), w = share('large-catalogue'); pi.attachPublished(w);
  const models = Array.from({length:300},(_,i) => ({provider:`provider-${i%3}`,id:`model-${i}`,reasoning:false}));
  w.inner.modelRuntime.getAvailableSnapshot = () => models;
  assert.deepEqual(await pi.listModelDescriptors(),models); assert.deepEqual(pi.listModels(),models.map(m=>m.id));
  const last = models.at(-1); await pi.setModel(last.id,last.provider); assert.equal(w.inner.model,last); pi.close();
});

test('stock live compaction directs the operator to Pi locally, without issuing or claiming native work', async () => {
  const {pi,share,log} = fixture(), w = share('compact-pi'); pi.attachPublished(w);
  assert.equal(pi.state(),'idle'); assert.match(pi.compactLocalNotice,/did not start compaction.*native \/compact locally/);
  const before = log.length;
  for (const running of [false,true]) {
    w.snap.run.running = running;
    await assert.rejects(pi.compact(signal()),{ message:pi.compactLocalNotice });
  }
  assert.equal(log.length,before); assert.deepEqual(w.writes,[]); pi.close();
});

test('confirmed /new asks only the normal Web factory; peer identity, file, context and names stay independent', async () => {
  const {pi,share,live,log} = fixture(), old = share('source-pi'); pi.attachPublished(old);
  await pi.createSession('/do-not-use'); const w = live.get(pi.info().id); assert.notEqual(w,old); assert.notEqual(w.sessionFile,old.sessionFile);
  assert.equal(pi.isPublished(w),true); assert.equal(w.writes.length,3); assert.equal(w.writes[0].role,'user');
  assert.match(w.writes[0].content[0].text,/\[Ferry\] \/new/); assert.equal(w.inner.sessionName,'Ferry session');
  assert.deepEqual(old.writes,[]); assert.equal(log.filter(([op]) => op === 'new').length,1); assert.equal(pi.listSessions().length,2); pi.close();
});

test('navigation fences both ends of a readiness yield, including a completed intervening source turn', async () => {
  for (const change of ['source','target','replace','close']) {
    const {pi,share,live} = fixture(), source = share('source-pi'), target = share('target-pi'); pi.attachPublished(source);
    const ready = Promise.withResolvers(); target.waitUntilReady = () => ready.promise;
    const moving = pi.selectSession(target.sessionId); await assert.rejects(pi.createSession());
    if (change === 'source') source.writes.push({other:true});
    if (change === 'target') target.snap.run.promptRunning = true;
    if (change === 'replace') live.set(target.sessionId,new Proxy({}, {get:trap}));
    if (change === 'close') { pi.close(); await assert.rejects(moving); } // no readiness/drain dependency
    ready.resolve(); await assert.rejects(moving);
    assert.equal(pi.info().id,change === 'close' ? null : source.sessionId); pi.close();
  }
  const factory = Promise.withResolvers(), {pi,add} = fixture({createRegular: () => factory.promise});
  const creating = pi.createSession(); pi.close(); await assert.rejects(creating);
  const late = add(wrapper('late-web-pi')); factory.resolve(late); await tick(); assert.deepEqual(late.writes,[]); assert.equal(pi.isPublished(late),false);
});

test('local withdrawal refuses outstanding navigation (both ends, unrelated grants and factory yield); no cancellation', async () => {
  const factory = Promise.withResolvers(), { pi,share,add,leases } = fixture({ createRegular: () => factory.promise });
  const a = share('source-pi'), b = share('target-pi'), c = share('another-pi'); pi.attachPublished(a);
  const ready = Promise.withResolvers(); b.waitUntilReady = () => ready.promise;
  const moving = pi.selectSession(b.sessionId);
  assert.equal(pi.unpublish(b),'busy'); assert.equal(pi.unpublish(c),'busy'); assert.equal(pi.unpublish(a),'selected');
  ready.resolve(); await moving; assert.ok(leases.get(b).current());
  const creating = pi.createSession(); assert.equal(pi.unpublish(a),'busy');
  factory.resolve(add(wrapper('created-pi'))); await creating;
  assert.equal(pi.unpublish(b),'withdrawn'); assert.equal(pi.info().id,'created-pi');
  assert.deepEqual(pi.listSessions().map(r=>r.id),[a.sessionId,c.sessionId,'created-pi']); pi.close();
});

test('a referenced archive target, unacknowledged controls or contested Web command cannot be withdrawn', async () => {
  const ack = Promise.withResolvers(), {pi,share,live} = fixture({setArchived: () => ack.promise});
  const a = share('source-pi'), b = share('target-pi'); pi.attachPublished(a);
  const saving = pi.setArchived(b.sessionId,true); assert.equal(pi.unpublish(b),'busy');
  ack.resolve({sessions:{[b.sessionId]:{archivedAt:0}}}); await saving;
  const release1 = pi.holdControl(), release2 = pi.holdControl(); release1(); assert.equal(pi.unpublish(b),'busy'); release2();
  b.snap.run.mutatingCommands = 2; assert.equal(pi.unpublish(b),'busy'); b.snap.run.mutatingCommands = 1;
  b.snap.run.running = true; b.snap.run.promptRunning = true; b.snap.run.pendingPrompts = 1; assert.equal(pi.unpublish(b),'busy');
  b.snap.run.pendingPrompts = 0; assert.equal(pi.unpublish(b),'withdrawn'); assert.equal(pi.isPublished(b),false);
  await assert.rejects(pi.selectSession(b.sessionId)); assert.throws(() => pi.publish(b));
  const successor = wrapper(b.sessionId); live.set(b.sessionId,successor); assert.throws(() => pi.publish(successor));
  assert.equal(pi.publication(successor),'retired'); assert.equal(pi.publication(b),'retired');
  assert.deepEqual(pi.listSessions().map(r=>r.id),[a.sessionId]); pi.close();
});

test('old picker tickets and numbered snapshots do not select a successor after local withdrawal', async () => {
  const { createControls } = await import('../controls.mjs');
  for (const numbered of [false,true]) {
    const {pi,share,add} = fixture(), a = share('source-pi'), b = share('target-pi'); pi.attachPublished(a);
    const controls = createControls(pi), cmd = text => controls.command(text,{signal:signal(),busy:false,queued:0});
    const menu = await cmd('/sessions active'), ticket = menu.inline_keyboard.flat().find(row=>row.text === '2').command;
    assert.equal(pi.unpublish(b),'withdrawn'); assert.throws(() => pi.publish(add(wrapper(b.sessionId))));
    // Even a new ID for which the original ID is a unique prefix is not the offered target.
    share('target-pi-successor'); assert.ok((await cmd(numbered ? '/sessions 2' : ticket)).error);
    assert.equal(pi.info().id,a.sessionId); pi.close();
  }
});

test('live /sessions views say that only sessions shared with Ferry are listed', async () => {
  const { createControls } = await import('../controls.mjs');
  const {pi,share} = fixture(), a = share('source-pi'); pi.attachPublished(a);
  const controls = createControls(pi), cmd = text => controls.command(text,{signal:signal(),busy:false,queued:0});
  const note = 'Only sessions shared with Ferry are listed. To add one, open it in Pi Web and run /ferry-share.';
  assert.equal((await cmd('/sessions')).text, `Shared sessions\n${note}`);
  for (const group of ['active','archived']) {
    const [title, subtitle] = (await cmd(`/sessions ${group}`)).text.split('\n');
    assert.match(title, /^(Active|Archived) sessions — page 1\/1$/); assert.equal(subtitle, note);
  }
  pi.close();
});

test('unknown or foreign activity prevents idle work, including a single Web prompt with no queued prompts', async () => {
  const {pi,share} = fixture(), s = share('activity-pi'); pi.attachPublished(s);
  for (const [k,v] of Object.entries({promptRunning:true, queuedMessages:1, pendingPrompts:1, mutatingCommands:1, runningTools:1,
    bashRunning:true, running:true, streaming:true, retrying:true, compacting:true, replacement:'fork', waitingForMcp:true})) {
    const old = s.snap.run[k]; s.snap.run[k] = v;
    assert.equal(pi.state(),'busy',k); assert.equal(pi.listSessions()[0].busy,true,k); await assert.rejects(pi.disconnect()); await assert.rejects(pi.run('no call',signal())); s.snap.run[k] = old;
  }
  delete s.snap.run.promptRunning; assert.equal(pi.state(),'busy'); pi.close();
});

test('exact prompt mutex: no dispatch after a competing prompt, queued acquisition, or ownership loss', async () => {
  let calls = 0;
  for (const action of ['prompt','finished-prompt','close']) {
    const {pi,share} = fixture({ runTurn: () => { calls++; return {text:'unexpected'}; } }), w = share('admit-pi'); pi.attachPublished(w);
    const lock = Promise.withResolvers(); let releases = 0; w.acquirePromptAdmission = () => lock.promise;
    const result = pi.run('test',signal());
    if (action === 'prompt') w.snap.run.promptRunning = true;
    if (action === 'finished-prompt') w.writes.push('external');
    if (action === 'close') { pi.close(); await assert.rejects(result); }
    lock.resolve(() => releases++); await assert.rejects(result); await tick(); assert.equal(releases,1); pi.close();
  }
  assert.equal(calls,0);
});

test('media preflight holds admission; failed second source, interruption or intervening Web leaf cannot dispatch a partial/caption-only turn', async () => {
  for (const fault of ['short','long','denied','changed','interrupted','none']) {
    const gate = Promise.withResolvers(), reading = Promise.withResolvers(), cancel = new AbortController(); let calls = 0, n = 0;
    const {pi,share} = fixture({runTurn:(_w,text,_sig,_current,stage) => {
      calls++; assert.equal(text,''); const records = JSON.parse(stage.content[0].text.split('[attachments]\n')[1]);
      assert.deepEqual(records.map(r=>r.name),['A.txt','B.txt']); assert.equal(stage.outputDir,undefined);
      return {text:'confirmed'};
    }});
    const w = share('media-test'); pi.attachPublished(w);
    w.inner.getActiveToolNames = () => []; // Never add tools to a restricted loadout.
    const attachments = ['a','b'].map(letter => ({id:letter.repeat(32),name:letter.toUpperCase()+'.txt',size:1,media_type:'text/plain'}));
    const result = pi.run('',cancel.signal,{attachments,authorize:async () => true,read:async () => { if (++n === 1) return Buffer.from('A'); reading.resolve(); return gate.promise; }});
    await reading.promise; assert.ok(w.locked);
    if (fault === 'changed') w.writes.push({other:true});
    if (fault === 'interrupted') cancel.abort();
    if (fault === 'denied') gate.reject(Error('no longer leased'));
    else gate.resolve(Buffer.from(fault === 'short' ? '' : fault === 'long' ? 'BB' : 'B'));
    if (fault === 'none') assert.deepEqual(await result,{text:'confirmed'}); else await assert.rejects(result);
    assert.equal(calls,fault === 'none' ? 1 : 0); assert.equal(n,2); pi.close();
  }
});

test('exact run result, scoped interruption, observed foreign race, revocation and shutdown', async () => {
  for (const action of ['finish','interrupt','foreign','close']) {
    const started = Promise.withResolvers(), result = Promise.withResolvers(); let passed;
    const {pi,share,leases} = fixture({ runTurn(w, text, sig, current) {
      assert.equal(text,'literal /input'); assert.equal(current(),true); assert.equal(w.locked,true);
      passed = {w,sig,current}; started.resolve(); return result.promise;
    }}), w = share('turn-owner'); pi.attachPublished(w);
    const other = share('another-pi');
    const controller = new AbortController(), turn = pi.run('literal /input',controller.signal); await started.promise;
    assert.equal(pi.unpublish(w),'selected'); assert.equal(pi.unpublish(other),'withdrawn');
    assert.equal(passed.sig.aborted,false); assert.ok(leases.get(w).current());
    assert.equal(passed.w,w); assert.equal(pi.state(),'busy'); await assert.rejects(pi.createSession()); await assert.rejects(pi.setThinking('off'));
    if (action === 'finish') { result.resolve({text:'confirmed'}); assert.deepEqual(await turn,{text:'confirmed'}); }
    else if (action === 'interrupt') {
      controller.abort(); assert.equal(passed.sig.aborted,true); assert.equal(passed.current(),true); // scoped cancellation proof still possible
      result.resolve({text:'do not forward stale text',error:true,interrupted:true}); assert.deepEqual(await turn,{text:'Shared Pi turn interrupted.',error:true,interrupted:true});
    } else {
      if (action === 'foreign') { w.snap.run.promptRunning = true; assert.equal(passed.current(),false); w.snap.run.promptRunning = false; }
      else pi.close();
      await assert.rejects(turn); assert.equal(passed.sig.aborted,true); assert.equal(passed.current(),false); assert.equal(w.locked,false);
      if (action !== 'foreign') assert.equal(leases.size,0);
      result.resolve({text:'NEVER FORWARD'}); await tick();
    }
    assert.equal(w.locked,false); pi.close(); assert.equal(passed.current(),false);
  }
});

test('an open Pi Web tab reading stats, tools or commands does not cancel a Ferry turn; a Web write does', async () => {
  for (const [command, cancels] of [['get_session_stats', false], ['get_tools', false], ['get_commands', false], ['extension_ui_response', false],
    ['set_session_name', true], ['prompt', true], ['set_model', true]]) {
    const started = Promise.withResolvers(), finish = Promise.withResolvers();
    const { pi, share } = fixture({ async runTurn(w, text, signal, current) {
      started.resolve({ w, current }); await finish.promise; return signal.aborted || !current() ? { text: 'withheld', error: true } : { text: 'answer' };
    } });
    const w = share('turn-pi-0001'); pi.attachPublished(w);
    const reply = pi.run('hello', signal());
    const { current } = await started.promise; assert.equal(current(), true);
    w.snap.lastCommand = { type: command, at: 1 }; // what the open tab just sent
    // A model object refreshed from the registry with the same selection is not a change either.
    w.inner.model = { provider: w.inner.model.provider, id: w.inner.model.id, reasoning: true };
    assert.equal(pi.state(), 'busy'); assert.equal(current(), !cancels, command);
    finish.resolve();
    if (cancels) await assert.rejects(reply); else assert.deepEqual(await reply.catch(e => { throw Error(`${command}: ${e.message}`); }), { text: 'answer' });
    pi.close();
  }
});

test('a Ferry turn waits for the session MCP servers like a Web prompt; a failed or stopped wait dispatches nothing', async () => {
  for (const ready of [true, false]) {
    const order = [], { pi, share } = fixture({ async runTurn() { order.push('turn'); return { text: 'answer' }; } });
    const w = share('mcp-pi-0001'); pi.attachPublished(w);
    w.prepareMcpForRun = async s => { assert.ok(s instanceof AbortSignal); order.push('mcp'); await tick(); return ready; };
    if (ready) assert.deepEqual(await pi.run('hello', signal()), { text: 'answer' }); else await assert.rejects(pi.run('hello', signal()));
    assert.deepEqual(order, ready ? ['mcp', 'turn'] : ['mcp']); pi.close();
  }
});

test('interruptBusy aborts only a busy selected session and reports stopped, requested or failed truthfully', { timeout: 15000 }, async () => {
  const {pi, share} = fixture();
  assert.equal(await pi.interruptBusy(), 'idle'); // detached
  const w = share('first-pi'); pi.attachPublished(w);
  let aborts = 0; w.inner.abort = async () => { aborts++; };
  assert.equal(await pi.interruptBusy(), 'idle'); assert.equal(aborts, 0);
  w.snap.run.running = true; w.snap.run.streaming = true; w.inner.isIdle = false; assert.equal(pi.state(), 'busy');
  w.inner.abort = async () => { aborts++; w.snap.run.running = false; w.snap.run.streaming = false; w.inner.isIdle = true; };
  assert.equal(await pi.interruptBusy(), 'stopped'); assert.equal(aborts, 1); assert.equal(pi.state(), 'idle');
  w.snap.run.compacting = true;
  w.inner.abort = async () => { aborts++; throw Error('abort failed'); };
  assert.equal(await pi.interruptBusy(), 'failed'); assert.equal(aborts, 2);
  w.inner.abort = () => { aborts++; return new Promise(() => {}); }; // Pi never confirms idle.
  assert.equal(await pi.interruptBusy(), 'requested'); assert.equal(aborts, 3);
  assert.deepEqual(w.writes, []); pi.close(); assert.equal(await pi.interruptBusy(), 'idle'); assert.equal(aborts, 3);
});
