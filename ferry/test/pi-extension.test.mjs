// Local command lifecycle against the real grant directory; no profile, SDK, token or network.
import test from 'node:test';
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
  read: async () => ({ status: 'none' }), async save(origin, token) { saves.push([origin, token]); }, forget: async () => false });
function fixture() {
  const host = {}, wrappers = new Map(), log = []; let signal, pi, claims = 0;
  const web = { findLive: id => wrappers.get(id) };
  const store = memoryStore();
  const ports = {
    web: async () => web, saved: async () => store,
    network: async () => ({ ferryOrigin: String, liveBridgeTransport: origin => ({
      async claim() { claims++; log.push('claim:' + origin); return { generation: gen, job: null, queue_count: 0 }; }, result: assert.fail,
    }) }),
    token: async path => { log.push(`token:${path}`); return 'not-a-token-for-a-real-server'; },
    session: async options => {
      const adapter = pi = createLivePiSession({ ...options, archiveState: () => ({ sessions:{} }), setArchived: assert.fail,
        refreshIndex: assert.fail, createRegular: assert.fail, runTurn: assert.fail });
      return { ...adapter, close() { adapter.close(); log.push('closed'); } };
    },
    async worker(options) {
      assert.ok(options.respectSessionBusy); signal = options.signal;
      await options.transport.claim({ busy: false }, signal);
      if (!signal.aborted) await new Promise(r => signal.addEventListener('abort', r, { once: true }));
    },
  };
  function add(id, consent = true) {
    const sm = { getSessionId: () => id, getSessionFile: () => `/fixture/${id}`, getCwd: () => '/fixture', getLeafId: () => id,
      isPersisted: () => true, getHeader: () => ({ type:'session', id, cwd:'/fixture' }) };
    const inner = { sessionManager: sm, sessionId:id, sessionFile:sm.getSessionFile(), getSessionStats: () => ({}),
      isIdle:true, hasPendingBashMessages:false, pendingMessageCount:0, agent:{ hasQueuedMessages: () => false } };
    const run = { promptRunning:false, running:false, streaming:false, mutatingCommands:0, pendingPrompts:0, replacement:null,
      waitingForMcp:false, queuedMessages:0, bashRunning:false, runningTools:0, retrying:false, compacting:false };
    const w = { sessionId:id, cwd:'/fixture', sessionFile:sm.getSessionFile(), inner, isAlive: () => true, isChatOnly: () => false,
      isRunning: () => run.running, hasSuppressedCompletionNotifications: () => false, async waitUntilReady() {},
      getDebugSnapshot: () => ({ sessionId:id, state:'alive', extensions:'bound', stale:false, awaitingInput:false, pendingUiRequests:0, customUis:0, run }) };
    wrappers.set(id,w);
    const commands = new Map(), tools = new Map(), events = new Map(), notices = [], checks = [], statuses = [];
    const ctx = { sessionManager: sm, cwd: '/fixture', hasUI: true, ui: {
      input: async label => label.startsWith('Path') ? '/private/token.file' : 'http://192.168.1.5:42817',
      confirm: async (title,text) => { checks.push(title+' '+text); return consent; }, notify: s => notices.push(s), setStatus: (_,s) => statuses.push(s),
    } };
    registerFerryExtension({ registerTool(t) { tools.set(t.name,t); }, registerCommand(k,v) { commands.set(k,v); }, on(k,v) { events.set(k,v); } }, ports, host);
    const call = async (cmd, args='') => { await commands.get(cmd).handler(args,ctx); return notices.at(-1); };
    return { commands, tools, ctx, notices, checks, statuses, w, run, call, event: k => events.get(k)({},ctx), hook: (k,e) => events.get(k)(e,ctx) };
  }
  return { add, wrappers, log, ports, store, get pi() { return pi; }, get signal() { return signal; }, get claims() { return claims; } };
}

test('Ferry registers its own commands and one guarded artifact tool; cancellation, pasted arguments and non-Web contexts never read the credential', async () => {
  const f = fixture(), p = f.add('first-fixture', false);
  assert.deepEqual([...p.commands.keys()].sort(), ['ferry-connect','ferry-disconnect','ferry-forget','ferry-share','ferry-status','ferry-unshare']); assert.deepEqual(f.log, []);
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

test('one receiver; foreign sessions cannot overtake or disconnect it; published session lifecycle still fails closed', async () => {
  const f = fixture(), a = f.add('first-fixture'), b = f.add('second-fixture'), stranger = f.add('other-fixture');
  assert.match(await a.call('ferry-connect'),/Connected/); assert.equal(f.claims,1); assert.equal(f.pi.info().id,a.w.sessionId);
  assert.match(await b.call('ferry-status'),/not shared/); await b.call('ferry-disconnect'); assert.ok(!f.signal.aborted);
  await b.call('ferry-connect'); assert.equal(f.claims,1); await b.call('ferry-share'); assert.equal(f.pi.listSessions().length,2);
  assert.equal(f.pi.info().id,a.w.sessionId); stranger.event('session_shutdown'); assert.ok(!f.signal.aborted);
  b.event('session_before_tree'); assert.ok(f.signal.aborted); await new Promise(setImmediate);
  assert.deepEqual(f.log,['token:/private/token.file','claim:http://192.168.1.5:42817','closed']); assert.equal(f.pi.listSessions().length,0);
  // Neither A's old 'Connected' nor B's old 'Shared' notification is current state.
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
    await assert.rejects(f.pi.selectSession(b.w.sessionId)); await b.call('ferry-disconnect');
    for (const hook of ['session_before_fork','session_before_tree','session_before_switch','session_shutdown']) b.event(hook);
    assert.equal(f.signal.aborted,false); assert.equal(f.claims,1); await a.call('ferry-disconnect');
    assert.match(await b.call('ferry-status'),/disconnected/);
    await b.call('ferry-connect'); assert.match(await b.call('ferry-status'),/shared and selected/); await b.call('ferry-disconnect');
  }
});

test('withdrawn setup owner can shut down without stopping the receiver or touching the selected peer', async () => {
  const f = fixture(), a = f.add('first-fixture'), b = f.add('second-fixture');
  await a.call('ferry-connect'); await b.call('ferry-share'); await f.pi.selectSession(b.w.sessionId);
  assert.match(await a.call('ferry-unshare'),/no longer shared/); assert.equal(a.statuses.at(-1),undefined);
  for (const event of ['session_before_switch','session_before_tree','session_before_fork','session_shutdown']) a.event(event);
  assert.equal(f.signal.aborted,false); assert.match(await b.call('ferry-status'),/shared and selected/);
  assert.match(await a.call('ferry-disconnect'),/No Ferry connection managed/); // no owner role inherited across lifecycle
  const successor = f.add(a.w.sessionId); assert.match(await successor.call('ferry-share'),/withdrawn.*reconnect/);
  await successor.call('ferry-disconnect'); assert.equal(f.signal.aborted,false);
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

test('loss of a non-owner grant during force-disconnect confirmation cannot tear down the receiver', async () => {
  const f = fixture(), a = f.add('first-fixture'), b = f.add('second-fixture');
  await a.call('ferry-connect'); await b.call('ferry-share');
  const gate = Promise.withResolvers(); b.ctx.ui.confirm = () => gate.promise;
  const stopping = b.call('ferry-disconnect'); b.ctx.ui.confirm = async () => true; await b.call('ferry-unshare');
  gate.resolve(true); await stopping; assert.equal(f.signal.aborted,false);
  await a.call('ferry-disconnect'); assert.equal(f.signal.aborted,true);
});

test('worker failure is reported once; status is disconnected, not the error or an earlier success', async () => {
  const f = fixture(), a = f.add('first-fixture'), lost = Promise.withResolvers();
  f.ports.worker = async ({transport,signal}) => { await transport.claim({},signal); await lost.promise; throw Error('sensitive transport detail'); };
  await a.call('ferry-connect'); lost.resolve(); await new Promise(setImmediate);
  assert.match(a.notices.at(-1),/unconfirmed.*nothing will be replayed/); assert.doesNotMatch(a.notices.join(),/sensitive/);
  assert.match(await a.call('ferry-status'),/^Ferry is disconnected/); assert.equal(f.claims,1);
});

test('changed owner during confirmation never publishes or reads the token; failed registration is not online', async () => {
  const f = fixture(), p = f.add('fixture-root');
  p.ctx.ui.confirm = async () => { p.event('session_shutdown'); return true; }; await p.call('ferry-connect'); assert.deepEqual(f.log,[]);
  p.ctx.ui.confirm = async () => true;
  f.ports.network = async () => ({ ferryOrigin: String, liveBridgeTransport: () => ({ claim: async () => ({ job: { text:'unexpected' }, generation:gen,queue_count:0 }) }) });
  assert.match(await p.call('ferry-connect'),/could not connect.*registration/i); assert.equal(f.pi.listSessions().length,0);
  assert.match(await p.call('ferry-status'),/disconnected/);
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

test('a confirmed registration saves the server and token once; the next connect asks only for consent', async t => {
  const { f, a, store, prompts, file } = await savedFixture(t);
  assert.match(await a.call('ferry-connect'), /^Connected\..*Saved this Ferry server and AI token in this Pi profile.*\/ferry-forget removes them\.$/);
  assert.equal(prompts.length, 2);
  const saved = await stat(file); assert.equal(saved.mode & 0o7777, 0o600); assert.equal(saved.uid, process.geteuid());
  assert.equal(await readFile(file, 'utf8'), JSON.stringify({ format: 'pi-ferry-connection-v1', origin: lan, tokenFile: '/private/token.file', token: savedToken }) + '\n');
  await a.call('ferry-disconnect');
  prompts.length = 0; a.checks.length = 0;
  assert.equal(await a.call('ferry-connect'), 'Connected. Open Agent in Ferry and send a message to this Pi session.');
  assert.deepEqual(prompts, [], 'no origin or token-path prompt'); assert.equal(a.checks.length, 1);
  assert.match(a.checks[0], /^Give Ferry access to this Pi session\? http:\/\/192\.168\.1\.5:42817\n\nSaved connection\. To change the Ferry server or AI token, run \/ferry-forget/);
  assert.match(a.checks[0], /tools and permissions/); assert.match(a.checks[0], /Unencrypted private network/);
  assert.equal((await stat(file)).ino, saved.ino, 'unchanged data is not rewritten');
  // The saved path is read again (no prompt); its token is unchanged, so nothing is rewritten.
  assert.deepEqual(f.log.filter(e => e.startsWith('token:')), ['token:/private/token.file', 'token:/private/token.file']);
  assert.deepEqual(f.log.filter(e => e.startsWith('claim:')), [`claim:${lan}`, `claim:${lan}`]);
  await a.call('ferry-disconnect');
  // Declining the single dialog shares nothing and sends nothing.
  a.ctx.ui.confirm = async () => false; await a.call('ferry-connect');
  assert.equal(f.claims, 2); assert.match(await a.call('ferry-status'), /disconnected/); assert.equal((await store.read()).status, 'saved');
});

test('registration failure saves nothing; with a saved connection it points to /ferry-forget and keeps the file', async t => {
  const { f, a, store, file } = await savedFixture(t);
  f.ports.network = async () => ({ ferryOrigin: String, liveBridgeTransport: () => ({ claim: async () => { throw Error('HTTP 401 private'); }, result: assert.fail }) });
  const first = await a.call('ferry-connect');
  assert.match(first, /could not connect \(AI token registration\)/); assert.doesNotMatch(first, /ferry-forget|private/);
  assert.deepEqual(await store.read(), { status: 'none' });
  await store.save(lan, '/private/token.file', savedToken); const before = await readFile(file);
  assert.match(await a.call('ferry-connect'), /AI token registration\) with the saved connection\. If the AI token was regenerated, write it to the saved token file and run \/ferry-connect again\. If the Ferry server moved, run \/ferry-forget, then \/ferry-connect\./);
  assert.deepEqual(await readFile(file), before); assert.match(await a.call('ferry-status'), /disconnected/);
});

test('an unusable saved file warns once, falls back to both prompts and is replaced only after confirmed registration', async t => {
  for (const damage of [file => chmod(file, 0o644), file => writeFile(file, '{"format":"pi-ferry-connection-v1"}\n')]) {
    const { a, store, prompts, file } = await savedFixture(t);
    await store.save(lan, '/private/token.file', savedToken); await damage(file);
    const notices = a.notices.length;
    assert.match(await a.call('ferry-connect'), /^Connected\..*Saved this Ferry server/);
    assert.deepEqual(a.notices.slice(notices).filter(n => /unusable/.test(n)).length, 1); assert.equal(prompts.length, 2);
    assert.equal((await stat(file)).mode & 0o7777, 0o600); assert.equal((await store.read()).status, 'saved');
    await a.call('ferry-disconnect');
  }
});

test('a saved connection prefers a readable token file at the saved path and falls back to the saved copy', async t => {
  const { f, a, store, prompts, file } = await savedFixture(t);
  await a.call('ferry-connect'); await a.call('ferry-disconnect');
  // A regenerated token written over the same file is used and replaces the saved copy.
  const rotated = 'ferry_int_' + 'R'.repeat(43), seen = [];
  const transport = f.ports.network;
  f.ports.network = async () => { const n = await transport(); return { ...n, liveBridgeTransport: (o, k) => { seen.push(k); return n.liveBridgeTransport(o, k); } }; };
  f.ports.token = async path => { f.log.push(`token:${path}`); return rotated; };
  prompts.length = 0;
  assert.match(await a.call('ferry-connect'), /^Connected\..*Saved this Ferry server and AI token/);
  assert.deepEqual(prompts, []); assert.deepEqual(seen, [rotated]);
  assert.deepEqual(await store.read(), { status: 'saved', origin: lan, tokenFile: '/private/token.file', token: rotated });
  await a.call('ferry-disconnect');
  // The file is gone (e.g. a recreated container): the saved copy still connects, nothing is rewritten.
  const before = await stat(file);
  f.ports.token = async path => { f.log.push(`token:${path}`); throw Error('ENOENT'); };
  assert.equal(await a.call('ferry-connect'), 'Connected. Open Agent in Ferry and send a message to this Pi session.');
  assert.deepEqual(prompts, []); assert.deepEqual(seen, [rotated, rotated]); assert.equal((await stat(file)).ino, before.ino);
  await a.call('ferry-disconnect');
});

test('a failed save keeps the live connection and says so', async t => {
  const { f, a, store } = await savedFixture(t);
  f.ports.saved = async () => ({ ...store, save: async () => { throw Error('disk full'); } });
  await a.call('ferry-connect');
  assert.match(a.notices.at(-2), /^Connected\. Open Agent/); assert.match(a.notices.at(-1), /could not be saved.*ask for them again/);
  assert.match(await a.call('ferry-status'), /connected.*shared and selected/); await a.call('ferry-disconnect');
});

test('/ferry-forget removes only the saved file after confirmation and never disconnects', async t => {
  const { f, a, store, file } = await savedFixture(t);
  a.checks.length = 0;
  assert.match(await a.call('ferry-forget'), /No Ferry connection is saved.*Nothing was removed/); assert.equal(a.checks.length, 0);
  assert.match(await a.call('ferry-forget', 'now'), /without arguments/);
  await a.call('ferry-connect'); assert.equal((await store.read()).status, 'saved');
  a.ctx.ui.confirm = async () => false; await a.call('ferry-forget'); assert.equal((await store.read()).status, 'saved');
  a.ctx.ui.confirm = async (title, text) => { a.checks.push(title + ' ' + text); return true; };
  assert.match(await a.call('ferry-forget'), /removed\. Any running Ferry connection is unchanged/);
  assert.match(a.checks.at(-1), /^Forget the saved Ferry connection\? http:\/\/192\.168\.1\.5:42817\n\n.*does not disconnect a running Ferry connection/);
  await assert.rejects(stat(file), { code: 'ENOENT' });
  assert.match(await a.call('ferry-status'), /connected.*shared and selected/); assert.equal(f.signal.aborted, false);
  await a.call('ferry-disconnect');
});
