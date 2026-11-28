// No ambient profile/network. Exercise Pi's local command lifecycle separately from worker/SDK qualification.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerFerryExtension } from '../pi-extension.mjs';

const gen = 'a'.repeat(32);
function fixture() {
  const host = {}, wrappers = new Map(), log = [], sessions = new Set(); let controller, selected, claims = 0;
  const web = { findLive: id => wrappers.get(id) };
  const ports = {
    web: async () => web,
    network: async () => ({ ferryOrigin: value => value, liveBridgeTransport: origin => ({
      async claim() { claims++; log.push('claim:' + origin); return { generation: gen, job: null, queue_count: 0 }; }, result() { assert.fail('no work'); },
    }) }),
    token: async path => { log.push(`token:${path}`); return 'not-a-token-for-a-real-server'; },
    session: async () => ({ publish(w) { sessions.add(w); }, attachPublished(w) { assert.ok(sessions.has(w)); selected = w; }, isPublished: w => sessions.has(w), async close() { sessions.clear(); selected = undefined; log.push('closed'); } }),
    async worker({ transport, signal, respectSessionBusy }) {
      assert.ok(respectSessionBusy); controller = signal;
      await transport.claim({ busy: false }, signal); if (!signal.aborted) await new Promise(r => signal.addEventListener('abort', r, { once: true }));
    },
  };
  function add(id, consent = true) {
    const sm = { getSessionId: () => id, getSessionFile: () => `/fixture/${id}` };
    wrappers.set(id, { sessionId: id, cwd: '/fixture', sessionFile: sm.getSessionFile(), inner: { sessionManager: sm }, isAlive: () => true, isChatOnly: () => false, hasSuppressedCompletionNotifications: () => false });
    const commands = new Map(), events = new Map(), notices = [], checks = [];
    const ctx = { sessionManager: sm, cwd: '/fixture', hasUI: true, ui: { input: async label => label.startsWith('Path') ? '/private/token.file' : 'http://192.168.1.5:42817', confirm: async (title,text) => { checks.push(title+' '+text); return consent; }, notify: s => notices.push(s), setStatus() {} } };
    registerFerryExtension({ registerCommand(k,v) { commands.set(k, v); }, on(k,v) { events.set(k,v); } }, ports, host);
    return { commands, events, ctx, notices, checks, call: (cmd, args='') => commands.get(cmd).handler(args,ctx), event: k => events.get(k)({},ctx) };
  }
  return { add, wrappers, log, sessions, ports, get controller() { return controller; }, get selected() { return selected; }, get claims() { return claims; } };
}

test('Ferry registers only its own commands; cancellation, pasted arguments and non-Web contexts never read the credential', async () => {
  const f = fixture(), p = f.add('first-fixture', false);
  assert.deepEqual([...p.commands.keys()].sort(), ['ferry-connect','ferry-disconnect','ferry-share','ferry-status','ferry-unshare']); assert.deepEqual(f.log, []);
  await p.call('ferry-connect', 'never echo a pasted value'); assert.ok(!p.notices.join().includes('never echo'));
  await p.call('ferry-connect'); assert.equal(p.checks.length,1); assert.match(p.checks[0],/Unencrypted private network/); assert.match(p.checks[0],/tools and permissions/);
  f.wrappers.clear(); await p.call('ferry-connect'); assert.match(p.notices.at(-1),/regular session/);
  p.ctx.hasUI = false; await p.call('ferry-connect'); assert.deepEqual(f.log, []);
});

test('one worker; other sessions do not inherit publication, overtake or tear down the owner', async () => {
  const f = fixture(), a = f.add('first-fixture'), b = f.add('second-fixture'), stranger = f.add('other-fixture');
  await a.call('ferry-connect'); assert.equal(f.claims,1); assert.equal(f.selected.sessionId,'first-fixture'); assert.match(a.notices.at(-1),/Connected/);
  await b.call('ferry-status'); assert.match(b.notices.at(-1), /not shared/); await b.call('ferry-disconnect'); assert.ok(!f.controller.aborted);
  await b.call('ferry-connect'); assert.equal(f.claims,1); await b.call('ferry-share'); assert.equal(f.sessions.size,2);
  assert.equal(f.selected.sessionId,'first-fixture'); stranger.event('session_shutdown'); assert.ok(!f.controller.aborted);
  b.event('session_before_tree'); assert.ok(f.controller.aborted); await new Promise(setImmediate);
  assert.deepEqual(f.log,['token:/private/token.file','claim:http://192.168.1.5:42817','closed']); assert.equal(f.sessions.size,0);
  await a.call('ferry-connect'); await a.call('ferry-disconnect'); assert.equal(f.claims,2); assert.equal(f.sessions.size,0);
});

test('changed owner during confirmation never publishes or reads the token; failed registration is not online', async () => {
  const f = fixture(), p = f.add('fixture-root');
  p.ctx.ui.confirm = async () => { p.event('session_shutdown'); return true; }; await p.call('ferry-connect'); assert.deepEqual(f.log,[]);
  p.ctx.ui.confirm = async () => true;
  f.ports.network = async () => ({ ferryOrigin: String, liveBridgeTransport: () => ({ claim: async () => ({ job: { text:'unexpected' }, generation:gen,queue_count:0 }) }) });
  await p.call('ferry-connect'); assert.ok(!p.notices.includes('Connected.')); assert.match(p.notices.at(-1), /could not connect.*registration/i); assert.equal(f.sessions.size,0);
});
