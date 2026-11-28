// Local command lifecycle against the real grant directory; no profile, SDK, token or network.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerFerryExtension } from '../pi-extension.mjs';
import { createLivePiSession } from '../live-pi-session.mjs';
import { savedConnection } from '../live-connection.mjs';
import { chmod, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const gen = 'a'.repeat(32);
// Default: nothing saved and saves recorded, so earlier lifecycle tests keep their prompts.
const memoryStore = (saves = []) => ({ path: '/fixture/agent/pi-ferry-connection.json', saves,
  read: async () => ({ status: 'none' }), async save(connection) { saves.push(connection); }, forget: async () => false });
const service = Symbol.for('pi-ferry/live-pi-web/v1');
const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));
async function until(check, what) {
  for (let i = 0; i < 300; i++) { if (await check()) return; await tick(10); }
  assert.fail(`timed out waiting for ${what}`);
}
// Every test ends with no receiver loop left running, whatever it asserted.
const fixtures = new Set();
afterEach(async () => { for (const f of fixtures) await f.stop(); fixtures.clear(); });
function fixture() {
  const host = {}, wrappers = new Map(), log = [], opened = []; let signal, pi, claims = 0, created = 0;
  const web = { findLive: id => wrappers.get(id), async open(id, file) { opened.push(id); const w = make(id); assert.equal(w.sessionFile, file); return w; } };
  const store = memoryStore();
  const ports = {
    web: async () => web, saved: async () => store,
    network: async () => ({ ferryOrigin: String, liveBridgeTransport: origin => ({
      async claim() { claims++; log.push('claim:' + origin); return { generation: gen, job: null, queue_count: 0 }; }, result: assert.fail,
    }) }),
    token: async path => { log.push(`token:${path}`); return 'not-a-token-for-a-real-server'; },
    tokenPath: () => '/private/token.file', written: [],
    async writeToken(path, token) { log.push(`write:${path}`); ports.written.push(token); },
    session: async options => {
      const adapter = pi = createLivePiSession({ ...options, archiveState: () => ({ sessions:{} }), setArchived: assert.fail,
        refreshIndex: async () => {}, createRegular: async () => make(`ferry-created-${++created}`), runTurn: assert.fail });
      return { ...adapter, close() { adapter.close(); log.push('closed'); } };
    },
    async worker(options) {
      assert.ok(options.respectSessionBusy); signal = options.signal;
      await options.transport.claim({ busy: false }, signal);
      if (!signal.aborted) await new Promise(r => signal.addEventListener('abort', r, { once: true }));
    },
    delays: { first: 5, max: 20, stable: 1e9, watch: 10 },
  };
  function make(id) {
    const sm = { getSessionId: () => id, getSessionFile: () => `/fixture/${id}`, getCwd: () => '/fixture', getLeafId: () => id,
      isPersisted: () => true, getHeader: () => ({ type:'session', id, cwd:'/fixture' }), appendMessage() {} };
    const inner = { sessionManager: sm, sessionId:id, sessionFile:sm.getSessionFile(), getSessionStats: () => ({}), refreshContext() {}, setSessionName() {},
      isIdle:true, hasPendingBashMessages:false, pendingMessageCount:0, agent:{ hasQueuedMessages: () => false } };
    const run = { promptRunning:false, running:false, streaming:false, mutatingCommands:0, pendingPrompts:0, replacement:null,
      waitingForMcp:false, queuedMessages:0, bashRunning:false, runningTools:0, retrying:false, compacting:false };
    let alive = true;
    const w = { sessionId:id, cwd:'/fixture', sessionFile:sm.getSessionFile(), inner, run, isAlive: () => alive, kill() { alive = false; }, isChatOnly: () => false,
      isRunning: () => run.running, hasSuppressedCompletionNotifications: () => false, async waitUntilReady() {},
      getDebugSnapshot: () => ({ sessionId:id, state:'alive', extensions:'bound', stale:false, awaitingInput:false, pendingUiRequests:0, customUis:0, run }) };
    wrappers.set(id,w);
    return w;
  }
  function add(id, consent = true) {
    const w = make(id), { inner, run } = w, sm = inner.sessionManager;
    const commands = new Map(), tools = new Map(), events = new Map(), notices = [], checks = [], statuses = [];
    const ctx = { sessionManager: sm, cwd: '/fixture', hasUI: true, ui: {
      input: async label => label.startsWith('Ferry AI token') ? '' : 'http://192.168.1.5:42817',
      confirm: async (title,text) => { checks.push(title+' '+text); return consent; }, notify: s => notices.push(s), setStatus: (_,s) => statuses.push(s),
    } };
    registerFerryExtension({ registerTool(t) { tools.set(t.name,t); }, registerCommand(k,v) { commands.set(k,v); }, on(k,v) { events.set(k,v); } }, ports, host);
    const call = async (cmd, args='') => { await commands.get(cmd).handler(args,ctx); return notices.at(-1); };
    return { commands, tools, ctx, notices, checks, statuses, w, run, call, event: k => events.get(k)({},ctx), hook: (k,e) => events.get(k)(e,ctx) };
  }
  // Stop whatever receiver a test left running so no retry loop outlives it.
  const stop = async () => { const a = host[service]; if (a) { a.controller.abort(); await a.done; } };
  const f = { add, make, wrappers, log, ports, store, host, opened, stop, get created() { return created; },
    get receiver() { return host[service]; }, get pi() { return pi; }, get signal() { return signal; }, get claims() { return claims; } };
  fixtures.add(f);
  return f;
}

test('Ferry registers its own commands and one guarded artifact tool; cancellation, pasted arguments and non-Web contexts never read the credential', async () => {
  const f = fixture(), p = f.add('first-fixture', false);
  assert.deepEqual([...p.commands.keys()].sort(), ['ferry-connect','ferry-disconnect','ferry-forget','ferry-share','ferry-status','ferry-token','ferry-unshare']); assert.deepEqual(f.log, []);
  assert.deepEqual([...p.tools.keys()], ['ferry_attach']);
  const tool = p.tools.get('ferry_attach');
  assert.deepEqual(tool.prepareLoadout(), {hiddenDeclarations:['ferry_attach']});
  let looked = false;
  await assert.rejects(tool.execute('ambient',{ get paths() { looked = true; } }), /Ferry attachment refused/);
  assert.equal(looked,false);
  await p.call('ferry-connect', 'never echo a pasted value'); assert.ok(!p.notices.join().includes('never echo'));
  await p.call('ferry-connect'); assert.equal(p.checks.length,1); assert.match(p.checks[0],/Unencrypted private network/); assert.match(p.checks[0],/tools and permissions/);
  assert.match(p.checks[0],/Ferry participants can watch its thinking, tool calls and tool output live/);
  f.wrappers.clear(); assert.match(await p.call('ferry-connect'),/regular session/);
  p.ctx.hasUI = false; await p.call('ferry-connect'); assert.deepEqual(f.log, []);
});

test('every run, Ferry or ordinary, leaves prompt options untouched; ferry_attach is declared iff published in a connected media activation', async () => {
  const f = fixture(), a = f.add('first-fixture'), b = f.add('second-fixture');
  f.ports.network = async () => ({ ferryOrigin: String, liveBridgeTransport: () => ({
    claim: async () => ({ generation: gen, job: null, queue_count: 0, media_version: 1 }), result: assert.fail }) });
  f.ports.worker = async ({ transport, signal }) => {
    await transport.claim({ busy: false }, signal, true);
    if (!signal.aborted) await new Promise(r => signal.addEventListener('abort', r, { once: true }));
  };
  const freeze = o => { for (const v of Object.values(o)) if (v && typeof v === 'object') freeze(v); return Object.freeze(o); };
  const options = () => freeze({ selectedTools: ['read','ferry_attach'], promptGuidelines: [], toolGuidelines: {}, sections: {}, toolSnippets: {} });
  const ordinary = { messageType: 'user', prompt: 'local' };
  const lookalike = { messageType: 'custom', message: { customType: 'ferry.input', display: true, details: { nonce: 'not-armed' }, content: 'hi' } };
  const declared = async (p, event = ordinary) => {
    assert.equal(await p.hook('before_agent_start', { ...event, systemPromptOptions: options() }), undefined); // no message, no mutation
    return p.tools.get('ferry_attach').prepareLoadout() === undefined;
  };
  assert.equal(await declared(a), false);
  await a.call('ferry-connect'); assert.equal(await declared(a), true); assert.equal(await declared(a, lookalike), true);
  assert.equal(await declared(b), false); await b.call('ferry-share'); assert.equal(await declared(b), true);
  // Declaration is not execution authority: there is no per-turn grant here.
  await assert.rejects(a.tools.get('ferry_attach').execute('call', { paths: ['/fixture/out/file'] }), /Ferry attachment refused/);
  await a.call('ferry-disconnect'); assert.equal(await declared(a), false); assert.equal(await declared(b), false);
  // A text-only (legacy) activation never declares the file tool.
  f.ports.network = async () => ({ ferryOrigin: String, liveBridgeTransport: () => ({
    claim: async () => ({ generation: gen, job: null, queue_count: 0 }), result: assert.fail }) });
  await a.call('ferry-connect'); assert.match(await a.call('ferry-status'), /shared and selected/); assert.equal(await declared(a), false);
  await a.call('ferry-disconnect');
});

test('Web compatibility failure explains that no credential was used and never starts registration', async () => {
  const f = fixture(), session = f.add('unavailable-web');
  f.ports.web = async () => { throw Error('private loader diagnostic'); };
  session.ctx.ui.input = assert.fail;
  assert.match(await session.call('ferry-connect'), /Pi Web compatibility.*No AI token was read or sent/);
  assert.equal(f.claims, 0); assert.deepEqual(f.log, []); assert.deepEqual(session.checks, []);
});

test('one receiver per process; any Pi Web session sees and can stop it; local session lifecycle never stops it', async t => {
  const f = fixture(), a = f.add('first-fixture'), b = f.add('second-fixture'), stranger = f.add('other-fixture'); t.after(f.stop);
  assert.match(await a.call('ferry-connect'),/^Connected\..*reconnects by itself.*\/ferry-disconnect stops it/); assert.equal(f.claims,1);
  assert.equal(f.pi.info().id,a.w.sessionId);
  assert.match(await b.call('ferry-status'),/connected.*not shared/);
  assert.match(await b.call('ferry-connect'),/already running and reconnects by itself/); assert.equal(f.claims,1);
  await b.call('ferry-share'); assert.equal(f.pi.listSessions().length,2);
  for (const p of [stranger,b,a]) for (const e of ['session_shutdown','session_before_tree','session_before_switch','session_before_fork']) p.event(e);
  await tick(); assert.equal(f.signal.aborted,false); assert.equal(f.claims,1); assert.match(await a.call('ferry-status'),/connected/);
  assert.match(await stranger.call('ferry-disconnect'),/Ferry disconnected/); assert.ok(f.signal.aborted);
  assert.deepEqual(f.log,['token:/private/token.file','claim:http://192.168.1.5:42817','closed']); assert.equal(f.pi.listSessions().length,0);
  for (const p of [a,b,stranger]) assert.match(await p.call('ferry-status'),/^Ferry is disconnected/);
  await a.call('ferry-connect'); await a.call('ferry-disconnect'); assert.equal(f.claims,2); assert.equal(f.pi.listSessions().length,0);
});

test('B shared, then A force-disconnects: status in B must not replay its last share notice', async () => {
  const f = fixture(), a = f.add('first-fixture'), b = f.add('second-fixture');
  await a.call('ferry-connect'); assert.match(await b.call('ferry-share'),/^Shared/);
  assert.match(await a.call('ferry-disconnect'),/Ferry disconnected/); assert.match(await b.call('ferry-status'),/^Ferry is disconnected/);
  await a.call('ferry-connect'); assert.match(await b.call('ferry-status'),/connected.*not shared/); await a.call('ferry-disconnect');
});

test('B selected: refuse even after queue_count=0. Switch to A or detach in Ferry, then withdraw just B in Web', async () => {
  for (const detach of [false,true]) {
    const f = fixture(), a = f.add('first-fixture'), b = f.add('second-fixture');
    await a.call('ferry-connect'); await b.call('ferry-share'); await f.pi.selectSession(b.w.sessionId);
    assert.match(await a.call('ferry-status'),/connected.*shared but not selected/);
    assert.match(await b.call('ferry-status'),/shared and selected/);
    const before = b.checks.length;
    assert.match(await b.call('ferry-unshare'),/Send \/disconnect inside Ferry.*receipt.*select another.*\/ferry-unshare/);
    assert.equal(b.checks.length,before); assert.equal(f.pi.info().id,b.w.sessionId);
    if (detach) await f.pi.disconnect(); else await f.pi.selectSession(a.w.sessionId);
    Object.assign(b.run,{ mutatingCommands:1, promptRunning:true, running:true }); // real Web slash-command slot
    assert.match(await b.call('ferry-unshare'),/no longer shared/);
    assert.deepEqual(f.pi.listSessions().map(s=>s.id),[a.w.sessionId]); assert.equal(f.pi.info().id,detach ? null : a.w.sessionId);
    assert.match(await b.call('ferry-status'),/connected.*not shared/); assert.match(await b.call('ferry-share'),/withdrawn.*\/ferry-disconnect/);
    await assert.rejects(f.pi.selectSession(b.w.sessionId));
    for (const hook of ['session_before_fork','session_before_tree','session_before_switch','session_shutdown']) b.event(hook);
    assert.equal(f.signal.aborted,false); assert.equal(f.claims,1); await a.call('ferry-disconnect');
    assert.match(await b.call('ferry-status'),/disconnected/);
    await b.call('ferry-connect'); assert.match(await b.call('ferry-status'),/shared and selected/); await b.call('ferry-disconnect');
  }
});

test('withdrawn setup owner can shut down without stopping the receiver or touching the selected peer', async t => {
  const f = fixture(), a = f.add('first-fixture'), b = f.add('second-fixture'); t.after(f.stop);
  await a.call('ferry-connect'); await b.call('ferry-share'); await f.pi.selectSession(b.w.sessionId);
  assert.match(await a.call('ferry-unshare'),/no longer shared/);
  for (const event of ['session_before_switch','session_before_tree','session_before_fork','session_shutdown']) a.event(event);
  await tick(); assert.equal(f.signal.aborted,false); assert.match(await b.call('ferry-status'),/shared and selected/);
  const successor = f.add(a.w.sessionId); assert.match(await successor.call('ferry-share'),/withdrawn.*reconnect/);
  assert.equal(f.signal.aborted,false);
  await b.call('ferry-disconnect'); assert.equal(f.signal.aborted,true); assert.match(await b.call('ferry-status'),/disconnected/);
});

test('only /ferry-share templates in the exact shared session can grant (or clear) its separate template consent', async () => {
  const f = fixture(), a = f.add('first-fixture'), b = f.add('second-fixture');
  a.w.inner.promptTemplates = [{ name:'public', content:'Actual loaded template.' }];
  await a.call('ferry-connect');
  assert.equal(f.pi.templateSnapshot(),undefined);
  b.ctx.ui.input = assert.fail; assert.match(await b.call('ferry-share','templates'),/Publish this session first/);
  a.ctx.ui.input = async () => 'public';
  assert.match(await a.call('ferry-share','templates public'),/without arguments/); assert.equal(f.pi.templateSnapshot(),undefined);
  assert.match(await a.call('ferry-share','templates'),/approved/);
  assert.match(a.checks.at(-1),/full contents.*[\s\S]*shared Ferry Agent timeline[\s\S]*Actual loaded template/);
  const snapshot = f.pi.templateSnapshot(); assert.ok(snapshot.current());
  a.ctx.ui.input = async () => ''; await a.call('ferry-share','templates'); assert.ok(!snapshot.current());
  a.ctx.ui.input = async () => 'public'; const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  a.ctx.ui.confirm = () => { entered.resolve(); return gate.promise; };
  const pending = a.call('ferry-share','templates'); await entered.promise;
  f.add(a.w.sessionId); gate.resolve(true); await pending;
  assert.equal(f.pi.templateSnapshot(),undefined); a.event('session_shutdown');
});

test('withdrawal confirmation cannot cross selection, contested confirmation, control, wrapper or activation changes', async () => {
  for (const race of ['select','control','replace','reconnect']) {
    const f = fixture(), a = f.add('first-fixture'), b = f.add('second-fixture');
    await a.call('ferry-connect'); await b.call('ferry-share');
    const gate = Promise.withResolvers(); b.ctx.ui.confirm = () => gate.promise;
    const withdrawing = b.call('ferry-unshare'); assert.match(await b.call('ferry-unshare'),/refused/);
    let release;
    if (race === 'select') await f.pi.selectSession(b.w.sessionId);
    if (race === 'control') release = f.pi.holdControl();
    if (race === 'replace') f.add(b.w.sessionId); // same ID and file, different wrapper, SDK and manager
    if (race === 'reconnect') {
      await a.call('ferry-disconnect'); await a.call('ferry-connect'); b.ctx.ui.confirm = async () => true; await b.call('ferry-share');
    }
    gate.resolve(true); await withdrawing; release?.();
    assert.ok(f.pi.isPublished(b.w)); assert.equal(f.signal.aborted,false); assert.ok(!b.notices.some(s=>s.includes('no longer shared')));
    if (race === 'replace') assert.match(await b.call('ferry-status'),/not shared/);
    await a.call('ferry-disconnect');
  }
});

test('explicit force-disconnect still works from the original owner after withdrawal, even with no shared sessions', async () => {
  const f = fixture(), a = f.add('first-fixture');
  await a.call('ferry-connect'); await f.pi.disconnect(); await a.call('ferry-unshare');
  assert.equal(f.pi.listSessions().length,0); assert.match(await a.call('ferry-status'),/connected.*not shared/);
  assert.match(await a.call('ferry-disconnect'),/Ferry disconnected/); assert.equal(f.signal.aborted,true);
});

test('a dropped connection reconnects by itself with backoff, re-registers a fresh client and tells Pi nothing', async t => {
  const f = fixture(), a = f.add('first-fixture'); t.after(f.stop);
  let runs = 0;
  f.ports.worker = async ({ transport, signal }) => {
    runs++; await transport.claim({ busy: false }, signal);
    if (runs <= 2) throw Error('sensitive: Invalid or changed binding.'); // e.g. the Agent timeline was cleared
    if (!signal.aborted) await new Promise(r => signal.addEventListener('abort', r, { once: true }));
  };
  assert.match(await a.call('ferry-connect'),/^Connected/); const notices = a.notices.length;
  await until(() => runs === 3 && f.receiver?.status === 'connected', 'third registration');
  assert.equal(f.claims,3); assert.equal(a.notices.length,notices,'background reconnects never notify');
  assert.equal(f.log.filter(e => e === 'closed').length,2); assert.equal(f.pi.info().id,a.w.sessionId,'the same session is re-attached');
  assert.match(await a.call('ferry-status'),/connected.*shared and selected/); assert.doesNotMatch(a.notices.join(),/sensitive/);
  await a.call('ferry-disconnect'); assert.equal(f.receiver,undefined);
});

test('a lost registration keeps retrying with a growing delay until Ferry answers again', async t => {
  const f = fixture(), a = f.add('first-fixture'); t.after(f.stop);
  let down = false, refused = 0;
  const network = f.ports.network;
  f.ports.network = async () => { const n = await network(); return { ...n, liveBridgeTransport: o => {
    const real = n.liveBridgeTransport(o); return { ...real, claim: async (...x) => { if (down) { refused++; throw Error('Ferry request failed.'); } return real.claim(...x); } }; } }; };
  let runs = 0;
  f.ports.worker = async ({ transport, signal }) => {
    runs++; await transport.claim({ busy: false }, signal);
    if (runs === 1) { down = true; throw Error('lost'); }
    if (!signal.aborted) await new Promise(r => signal.addEventListener('abort', r, { once: true }));
  };
  await a.call('ferry-connect');
  await until(() => refused >= 3, 'several refused attempts');
  assert.match(await a.call('ferry-status'),/attempt \d+.*last failure: AI token registration/);
  down = false; await until(() => f.receiver?.status === 'connected', 'recovery');
  assert.ok(runs > refused, 'every refused attempt was a fresh activation'); await a.call('ferry-disconnect');
});

test('changed owner during confirmation never publishes or reads the token; failed registration is not online', async () => {
  const f = fixture(), p = f.add('fixture-root');
  p.ctx.ui.confirm = async () => { p.event('session_shutdown'); return true; }; await p.call('ferry-connect'); assert.deepEqual(f.log,[]);
  p.ctx.ui.confirm = async () => true;
  f.ports.network = async () => ({ ferryOrigin: String, liveBridgeTransport: () => ({ claim: async () => ({ job: { text:'unexpected' }, generation:gen,queue_count:0 }) }) });
  assert.match(await p.call('ferry-connect'),/could not connect.*registration.*Nothing was saved/i); assert.equal(f.pi.listSessions().length,0);
  await tick(); assert.match(await p.call('ferry-status'),/disconnected/); assert.equal(f.store.saves.length,0,'a new configuration that never registered is not retried or saved');
});

// Saved connection, end to end through the commands with the real store in a disposable profile.
const savedToken = 'ferry_int_' + 'S'.repeat(43), lan = 'http://192.168.1.5:42817';
async function savedFixture(t) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'ferry-saved-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const f = fixture(), store = savedConnection(dir), a = f.add('first-fixture'), prompts = [];
  f.ports.saved = async () => store;
  f.ports.token = async path => { f.log.push(`token:${path}`); return savedToken; };
  const input = a.ctx.ui.input; a.ctx.ui.input = async (label, value) => { prompts.push(label); return input(label, value); };
  return { f, a, store, prompts, file: join(dir, 'pi-ferry-connection.json') };
}

const savedFile = (extra = {}) => ({ origin: lan, tokenFile: '/private/token.file', token: savedToken, workspace: '/fixture',
  session: 'first-fixture', sessionFile: '/fixture/first-fixture', enabled: true, ...extra });

test('a confirmed registration saves the receiver; /ferry-disconnect turns it off; the next connect asks only for consent', async t => {
  const { f, a, store, prompts, file } = await savedFixture(t); t.after(f.stop);
  assert.match(await a.call('ferry-connect'), /^Connected\..*Saved this Ferry server and AI token in this Pi profile; \/ferry-forget removes them\.$/);
  assert.equal(prompts.length, 2);
  const saved = await stat(file); assert.equal(saved.mode & 0o7777, 0o600); assert.equal(saved.uid, process.geteuid());
  assert.deepEqual(await store.read(), { status: 'saved', ...savedFile() });
  await a.call('ferry-disconnect'); assert.deepEqual(await store.read(), { status: 'saved', ...savedFile({ enabled: false }) });
  prompts.length = 0; a.checks.length = 0;
  assert.match(await a.call('ferry-connect'), /^Connected\. Open Agent in Ferry and send a message to this Pi session\. Ferry reconnects by itself.*\/ferry-disconnect stops it\.$/);
  assert.deepEqual(prompts, [], 'no origin or token-path prompt'); assert.equal(a.checks.length, 1);
  assert.match(a.checks[0], /^Give Ferry access to this Pi session\? http:\/\/192\.168\.1\.5:42817\n\nSaved connection\. To change the Ferry server or AI token, run \/ferry-forget/);
  assert.match(a.checks[0], /tools and permissions/); assert.match(a.checks[0], /Unencrypted private network/);
  assert.equal((await store.read()).enabled, true);
  assert.deepEqual(f.log.filter(e => e.startsWith('claim:')), [`claim:${lan}`, `claim:${lan}`]);
  await a.call('ferry-disconnect');
  // Declining the single dialog shares nothing and sends nothing.
  a.ctx.ui.confirm = async () => false; await a.call('ferry-connect');
  assert.equal(f.claims, 2); assert.match(await a.call('ferry-status'), /disconnected/); assert.equal((await store.read()).enabled, false);
});

test('a new configuration that fails registration saves nothing; a saved one keeps retrying until Ferry accepts it', async t => {
  const { f, a, store } = await savedFixture(t); t.after(f.stop);
  let accept = false, attempts = 0;
  f.ports.network = async () => ({ ferryOrigin: String, liveBridgeTransport: () => ({ claim: async () => {
    attempts++; if (!accept) throw Error('HTTP 401 private'); return { generation: gen, job: null, queue_count: 0 }; }, result: assert.fail }) });
  const first = await a.call('ferry-connect');
  assert.match(first, /could not connect \(AI token registration\).*Nothing was saved/); assert.doesNotMatch(first, /private/);
  await tick(); assert.equal(attempts, 1); assert.deepEqual(await store.read(), { status: 'none' });
  await store.save(savedFile({ enabled: false }));
  assert.match(await a.call('ferry-connect'), /could not connect yet \(AI token registration\) with the saved connection\. It keeps retrying in the background.*write it to the saved token file/);
  assert.equal((await store.read()).enabled, true, 'consent turned the saved receiver on');
  await until(() => attempts >= 3, 'retries'); accept = true;
  await until(() => f.receiver?.status === 'connected', 'registration');
  assert.match(await a.call('ferry-status'), /connected.*shared and selected/); await a.call('ferry-disconnect');
});

test('an unusable saved file warns once, falls back to both prompts and is replaced only after confirmed registration', async t => {
  for (const damage of [file => chmod(file, 0o644), file => writeFile(file, '{"format":"pi-ferry-connection-v1"}\n')]) {
    const { f, a, store, prompts, file } = await savedFixture(t); t.after(f.stop);
    await store.save(savedFile()); await damage(file);
    const notices = a.notices.length;
    assert.match(await a.call('ferry-connect'), /^Connected\..*Saved this Ferry server/);
    assert.deepEqual(a.notices.slice(notices).filter(n => /unusable/.test(n)).length, 1); assert.equal(prompts.length, 2);
    assert.equal((await stat(file)).mode & 0o7777, 0o600); assert.equal((await store.read()).status, 'saved');
    await a.call('ferry-disconnect');
  }
});

test('a saved connection prefers a readable token file at the saved path and falls back to the saved copy', async t => {
  const { f, a, store, prompts } = await savedFixture(t); t.after(f.stop);
  await a.call('ferry-connect'); await a.call('ferry-disconnect');
  // A regenerated token written over the same file is used and replaces the saved copy.
  const rotated = 'ferry_int_' + 'R'.repeat(43), seen = [];
  const transport = f.ports.network;
  f.ports.network = async () => { const n = await transport(); return { ...n, liveBridgeTransport: (o, k) => { seen.push(k); return n.liveBridgeTransport(o, k); } }; };
  f.ports.token = async path => { f.log.push(`token:${path}`); return rotated; };
  prompts.length = 0;
  assert.match(await a.call('ferry-connect'), /^Connected\./);
  assert.deepEqual(prompts, []); assert.deepEqual(seen, [rotated]);
  assert.deepEqual(await store.read(), { status: 'saved', ...savedFile({ token: rotated }) });
  await a.call('ferry-disconnect');
  // The file is gone (e.g. a recreated container): the saved copy still connects.
  f.ports.token = async path => { f.log.push(`token:${path}`); throw Error('ENOENT'); };
  assert.match(await a.call('ferry-connect'), /^Connected\./);
  assert.deepEqual(prompts, []); assert.deepEqual(seen, [rotated, rotated]); assert.equal((await store.read()).token, rotated);
  await a.call('ferry-disconnect');
});

test('a failed save keeps the live connection and says so', async t => {
  const { f, a, store } = await savedFixture(t); t.after(f.stop);
  f.ports.saved = async () => ({ ...store, save: async () => { throw Error('disk full'); } });
  await a.call('ferry-connect');
  assert.match(a.notices.at(-2), /^Connected\. Open Agent/); assert.match(a.notices.at(-1), /could not be saved.*Pi Web restart needs \/ferry-connect again/);
  assert.match(await a.call('ferry-status'), /connected.*shared and selected/); await a.call('ferry-disconnect');
});

test('/ferry-forget stops the receiver and removes only the saved file after confirmation', async t => {
  const { f, a, store, file } = await savedFixture(t); t.after(f.stop);
  a.checks.length = 0;
  assert.match(await a.call('ferry-forget'), /No Ferry connection is saved.*Nothing was removed/); assert.equal(a.checks.length, 0);
  assert.match(await a.call('ferry-forget', 'now'), /without arguments/);
  await a.call('ferry-connect'); assert.equal((await store.read()).status, 'saved');
  a.ctx.ui.confirm = async () => false; await a.call('ferry-forget'); assert.equal((await store.read()).status, 'saved'); assert.equal(f.signal.aborted, false);
  a.ctx.ui.confirm = async (title, text) => { a.checks.push(title + ' ' + text); return true; };
  assert.match(await a.call('ferry-forget'), /removed and the Ferry receiver stopped/);
  assert.match(a.checks.at(-1), /^Forget the saved Ferry connection\? http:\/\/192\.168\.1\.5:42817\n\nStop the Ferry receiver.*does not revoke the AI token/);
  await assert.rejects(stat(file), { code: 'ENOENT' });
  assert.equal(f.signal.aborted, true); assert.match(await a.call('ferry-status'), /disconnected/);
});

// Auto-start: a "restarted" Pi Web process is a fresh fixture over the same saved profile.
async function restarted(t, saved) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'ferry-restart-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = savedConnection(dir);
  if (saved) await store.save(saved);
  const f = fixture(); t.after(f.stop);
  f.ports.saved = async () => store; f.ports.token = async () => savedToken;
  return { f, store, file: join(dir, 'pi-ferry-connection.json') };
}

test('after a Pi Web restart the first session to start brings the receiver back, once, on the remembered session', async t => {
  const { f, store } = await restarted(t, savedFile());
  const a = f.add('first-fixture'), b = f.add('second-fixture'), c = f.add('third-fixture');
  for (const p of [b, c, a]) p.event('session_start'); // concurrent starts, no UI
  await until(() => f.receiver?.status === 'connected', 'auto-start');
  assert.equal(f.claims, 1); assert.equal(f.pi.info().id, 'first-fixture'); assert.deepEqual(a.checks, []);
  assert.deepEqual([...a.notices, ...b.notices, ...c.notices], []);
  // A Ferry /sessions choice (here: select another published session) is remembered for the next restart.
  await b.call('ferry-share'); await f.pi.selectSession('second-fixture');
  await until(async () => (await store.read()).session === 'second-fixture', 'selection saved');
  assert.equal((await store.read()).sessionFile, '/fixture/second-fixture');
  await f.stop();
});

test('auto-start reopens a remembered session that is not loaded, or creates one when it is gone', async t => {
  const { f } = await restarted(t, savedFile({ session: 'closed-fixture', sessionFile: '/fixture/closed-fixture' }));
  const a = f.add('first-fixture'); a.event('session_start');
  await until(() => f.receiver?.status === 'connected', 'reopened');
  assert.deepEqual(f.opened, ['closed-fixture']); assert.equal(f.pi.info().id, 'closed-fixture'); await f.stop();
  const gone = await restarted(t, savedFile({ session: 'deleted-fixture', sessionFile: '/fixture/deleted-fixture' }));
  gone.f.ports.web = async () => ({ findLive: id => gone.f.wrappers.get(id), open: async () => { throw Error('missing'); } });
  gone.f.add('first-fixture').event('session_start');
  await until(() => gone.f.receiver?.status === 'connected', 'created');
  assert.equal(gone.f.created, 1); assert.equal(gone.f.pi.info().id, 'ferry-created-1');
  await until(async () => (await gone.store.read()).session === 'ferry-created-1', 'new session saved');
});

test('the receiver rebuilds when its selected session disappears', async t => {
  const { f } = await restarted(t, savedFile());
  const a = f.add('first-fixture'); a.event('session_start');
  await until(() => f.receiver?.status === 'connected', 'auto-start');
  a.w.kill(); f.wrappers.delete('first-fixture'); // closed in Pi Web
  await until(() => f.claims === 2 && f.receiver?.status === 'connected', 'rebuild');
  // Reopened from its saved file through Web's own factory, as a new wrapper.
  assert.deepEqual(f.opened, ['first-fixture']); assert.equal(f.pi.info().id, 'first-fixture');
});

test('no auto-start when the receiver is off, the file is legacy, or this is not Pi Web (and no retries there)', async t => {
  const legacy = { origin: lan, tokenFile: '/private/token.file', token: savedToken };
  for (const saved of [savedFile({ enabled: false }), undefined]) {
    const { f } = await restarted(t, saved); f.add('first-fixture').event('session_start');
    await tick(); assert.equal(f.claims, 0); assert.equal(f.receiver, undefined);
  }
  const old = await restarted(t);
  await writeFile(old.file, JSON.stringify({ format: 'pi-ferry-connection-v1', ...legacy }) + '\n', { mode: 0o600 });
  assert.deepEqual(await old.store.read(), { status: 'saved', ...legacy, workspace: null, session: null, sessionFile: null, enabled: false });
  const p = old.f.add('first-fixture'); p.event('session_start'); await tick(); assert.equal(old.f.claims, 0);
  // A consent-only connect upgrades the legacy file to the full layout.
  assert.match(await p.call('ferry-connect'), /^Connected/); assert.equal((await old.store.read()).enabled, true); await old.f.stop();
  const terminal = await restarted(t, savedFile()); let tried = 0;
  terminal.f.ports.web = async () => { tried++; throw Error('One running Pi Web runtime is required.'); };
  const q = terminal.f.add('first-fixture'); q.event('session_start'); await tick(); q.event('session_start'); await tick();
  assert.equal(tried, 1); assert.equal(terminal.f.claims, 0); assert.equal(terminal.f.receiver, undefined);
});

test('the token is typed, not a path: it is kept in the default private file; an invalid one saves and sends nothing', async t => {
  const { f, a, store, prompts } = await savedFixture(t); t.after(f.stop);
  const typed = 'ferry_int_' + 'T'.repeat(43), seen = [], network = f.ports.network;
  f.ports.network = async () => { const n = await network(); return { ...n, liveBridgeTransport: (o, k) => { seen.push(k); return n.liveBridgeTransport(o, k); } }; };
  a.ctx.ui.input = async label => { prompts.push(label); return label.startsWith('Ferry AI token') ? 'not a token' : lan; };
  assert.match(await a.call('ferry-connect'), /not a Ferry AI token.*Nothing was saved/);
  assert.equal(f.claims, 0); assert.deepEqual(f.ports.written, []); assert.deepEqual(await store.read(), { status: 'none' });
  assert.ok(prompts.every(p => !/path|FILE/.test(p)), 'no token-path prompt');
  a.ctx.ui.input = async label => label.startsWith('Ferry AI token') ? `  ${typed}  ` : lan;
  assert.match(await a.call('ferry-connect'), /^Connected\./);
  assert.deepEqual(f.ports.written, [typed]); assert.ok(f.log.includes('write:/private/token.file')); assert.deepEqual(seen, [typed]);
  assert.equal((await store.read()).token, typed); await a.call('ferry-disconnect');
});

test('/ferry-token replaces the token in the file and saved copy and reconnects the running receiver at once', async t => {
  const { f, a, store } = await savedFixture(t); t.after(f.stop);
  await a.call('ferry-connect'); assert.equal(f.claims, 1);
  const rotated = 'ferry_int_' + 'N'.repeat(43), checks = a.checks.length;
  a.ctx.ui.input = async () => 'ferry_int_short';
  assert.match(await a.call('ferry-token'), /not a Ferry AI token.*Nothing was changed/); assert.deepEqual(f.ports.written, []);
  a.ctx.ui.input = async label => { assert.match(label, /^Ferry AI token/); return rotated; };
  f.ports.token = async () => rotated; // the file now holds what was typed
  assert.match(await a.call('ferry-token'), /AI token saved\. The Ferry receiver is reconnecting with it now/);
  assert.deepEqual(f.ports.written, [rotated]); assert.equal((await store.read()).token, rotated);
  await until(() => f.claims === 2 && f.receiver?.status === 'connected', 'immediate reconnection');
  assert.equal(a.checks.length, checks, 'no consent dialog'); await a.call('ferry-disconnect');
  // Without a running receiver it only saves and says how to connect.
  a.ctx.ui.input = async () => rotated;
  assert.match(await a.call('ferry-token'), /AI token saved\. Run \/ferry-connect to connect with it\./); assert.equal(f.claims, 2);
});
