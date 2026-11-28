// Claim-level fixtures: actual Ferry controls and native presenters; no session discovery, network or inference.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createControls } from '../controls.mjs';
import { registerTelegramStatusLineProvider } from '../../dist/lib/status.js';
import { finalReply } from '../views.mjs';

const signal = new AbortController().signal;
function fixture(n = 1) {
  const ids = Array.from({length: n}, (_, i) => 'model-' + String(i + 1).padStart(3, '0'));
  const selected = { id: 'session-a', name: 'Selected', model: ids[0], provider: 'local', thinking: 'off' };
  const f = { state: 'idle', models: ids.map(id => ({ provider: 'local', id, reasoning: true })), writes: [], selected };
  const c = createControls({ mode: 'live-pi', state: () => f.state, info: () => selected,
    listModelDescriptors: signal => f.readModels ? f.readModels(signal) : f.models, listModels: () => assert.fail('legacy model list is not live authority'),
    modelDescriptor: () => assert.fail('bare model lookup is not live authority'),
    thinkingLevels: () => f.models?.some(m => m.provider === selected.provider && m.id === selected.model && m.reasoning) ? ['off', 'high'] : ['off'],
    setModel(id, provider) { Object.assign(selected, { model: id, provider }); f.writes.push([id, provider]); },
    setThinking(level) { selected.thinking = level; f.writes.push(level); }, listSessions: () => f.sessions,
    selectSession(id) { selected.id = id; f.writes.push(id); } });
  return Object.assign(f, c, { cmd: (text, ctx) => c.command(text, { busy: false, queued: 0, interrupt: assert.fail, signal, ...ctx }) });
}
const cells = v => v.inline_keyboard?.flat() ?? [];
const click = (f, v, label, ctx) => {
  const b = cells(v).find(c => label.test(c.text)); assert.ok(b, `Missing ${label}: ${JSON.stringify(v)}`);
  return f.cmd(b.command, ctx);
};

test('/next waits for an external writer without destructive advice; no runnable work is not an empty queue', async () => {
  const f = fixture(); f.state = 'busy';
  const v = await f.cmd('/next', { queued: 3 });
  assert.match(v.text, /waiting for Pi/i); assert.doesNotMatch(v.text, /\/abort|\/stop/);
  const none = await f.cmd('/next', { queued: 3, ready: 0, busy: true });
  assert.match(none.text, /no runnable/i); assert.match(none.text, /3 waiting/i);
  assert.match((await f.cmd('/next', { queued: 0, ready: 0 })).text, /queue is empty/i);
});

test('counts-only review preserves count and offers no item or destructive buttons', async () => {
  const q = await fixture().cmd('/queue', { queued: 3 });
  assert.match(q.text, /Waiting turns: 3\b/); assert.match(q.text, /item review unavailable/i);
  assert.ok(cells(q).every(b => b.command === '/queue' || b.command === '/start'));
});

for (const [n, pages] of [[91, 16], [128, 22], [187, 32]]) test(`all ${n} models reachable through bounded page chooser`, async () => {
  const f = fixture(n);
  const first = await f.cmd('/model'); let v = await click(f, first, new RegExp(`^1/${pages}$`));
  for (let i = 0; !cells(v).some(b => b.text === String(pages)); i++) {
    assert.ok(!v.error, v.text); assert.ok(i < 3); assert.ok(cells(v).length <= 16);
    assert.ok(v.inline_keyboard.length <= 8 && v.inline_keyboard.every(row => row.length <= 4));
    v = await click(f, v, /Next pages/);
  }
  v = await click(f, v, new RegExp(`^${pages}$`));
  assert.ok(cells(v).some(b => b.text === `${pages}/${pages}`));
  const { id, provider } = f.models.at(-1);
  v = await click(f, v, new RegExp(id)); assert.ok(!(await click(f, v, /Activate/)).error);
  assert.deepEqual(f.writes, [[id, provider]]);
});

test('a click selects the exact local provider, even with the active provider’s slash-bearing ID', async () => {
  const f = fixture(), id = 'org/model:v2';
  f.models = [{ provider: 'hosted', id, reasoning: false }, { provider: 'local', id, reasoning: true },
    { provider: 'third', id: 'unique', reasoning: false }];
  Object.assign(f.selected, { model: id, provider: 'hosted' });
  assert.ok(!cells(await f.cmd('/start')).some(b => b.command === '/thinking'));
  assert.ok((await f.cmd('/thinking high')).error);
  assert.ok((await f.cmd(`/model ${id}`)).error, 'bare slash-bearing ID is ambiguous');
  let v = await f.cmd('/model');
  assert.ok(cells(v).some(b => b.text === `🟢 hosted/${id}`));
  v = await click(f, v, /^local\/org\/model:v2$/); assert.match(v.text, /local\/org\/model:v2/);
  v = await click(f, v, /Activate/); assert.ok(cells(v).some(b => b.text === `🟢 local/${id}`));
  v = await f.cmd('/status'); assert.ok(cells(v).some(b => b.command === '/thinking'));
  assert.ok(!(await click(f, await click(f, v, /Thinking/), /^high$/)).error);
  assert.ok(!(await f.cmd(`/model hosted/${id}`)).error);
  assert.ok(!(await f.cmd('/model unique')).error);
  assert.deepEqual(f.writes, [[id, 'local'], 'high', [id, 'hosted'], ['unique', 'third']]);
});

test('model tickets revalidate current descriptor authority; a refresh exposes new rows, not withdrawn ones', async () => {
  const f = fixture(), target = { id: 'org/restricted', provider: 'local', reasoning: false };
  f.models.push(target);
  let v = await click(f, await f.cmd('/model'), /local\/org\/restricted/);
  // Simulate a narrower authorization scope while the confirmation is on the timeline.
  f.models = [f.models[0], { ...target, provider: 'new-provider' }];
  assert.ok((await click(f, v, /Activate/)).error);
  assert.ok((await f.cmd('/model local/org/restricted')).error);
  v = await f.cmd('/model'); assert.doesNotMatch(JSON.stringify(v), /local\/org\/restricted/);
  v = await click(f, v, /new-provider\/org\/restricted/);
  assert.ok((await click(f, v, /Activate/, { busy: true })).error);
  assert.deepEqual(f.writes, []);
  assert.ok(!(await f.cmd('/model org/restricted')).error, 'a unique legacy ID can contain a slash');
  assert.deepEqual(f.writes, [['org/restricted', 'new-provider']]);
  f.models = [];
  assert.match((await f.cmd('/model')).text, /No eligible models/);
  assert.ok((await f.cmd('/model new-provider/org/restricted')).error, 'already active is not evidence of authorization');
  assert.equal(f.writes.length, 1);
});

test('model openings and tickets await fresh availability; status and thinking do not probe providers', async () => {
  const f = fixture(2); let calls = 0, fail = false;
  f.readModels = async readSignal => {
    assert.equal(readSignal,signal); calls++;
    if (fail) throw Error('private-provider-diagnostic');
    return f.models;
  };
  for (const cmd of ['/start','/status','/thinking']) await f.cmd(cmd);
  assert.equal(calls,0);
  const menu = await f.cmd('/model'); assert.equal(calls,1);
  const detail = await click(f,menu,/model-002/); assert.equal(calls,2);
  fail = true; const result = await click(f,detail,/Activate/);
  assert.ok(result.error); assert.doesNotMatch(JSON.stringify(result),/private-provider-diagnostic|model-002/);
  assert.equal(calls,3); assert.deepEqual(f.writes,[]);
  assert.ok((await f.cmd('/model')).error); assert.equal(calls,4);
});

test('a cancelled or changed control scope during asynchronous model revalidation cannot publish or switch', async () => {
  for (const change of ['cancel','selection','provider','name','thinking']) {
    const f = fixture(2), cancel = new AbortController(), read = Promise.withResolvers();
    const detail = await click(f,await f.cmd('/model'),/model-002/);
    f.readModels = signal => { assert.equal(signal,cancel.signal); return read.promise; };
    const choosing = click(f,detail,/Activate/,{signal:cancel.signal});
    if (change === 'cancel') cancel.abort();
    else f.selected[change === 'selection' ? 'id' : change] = 'changed';
    read.resolve(f.models);
    if (change === 'cancel') await assert.rejects(choosing);
    else { const v = await choosing; assert.ok(v.error); assert.equal(cells(v).length,0); }
    assert.deepEqual(f.writes,[]);
  }
});

test('standalone model selection still uses only its launch IDs and the ID-only setter', async () => {
  const ids = ['first', 'org/local:small'], writes = [], selected = { id: 'standalone', model: ids[0] };
  const c = createControls({ info: () => selected, state: () => 'idle', listModels: () => ids,
    listModelDescriptors: () => assert.fail('standalone is not live'),
    setModel(...args) { writes.push(args); selected.model = args[0]; } });
  const cmd = text => c.command(text, { signal, busy: false, queued: 0 });
  assert.ok((await cmd('/model other/org/local:small')).error);
  assert.ok(!(await cmd('/model org/local:small')).error);
  assert.deepEqual(writes, [[ids[1]]]);
});

test('model labels use only safe IDs; private descriptor fields are neither read nor published', async () => {
  const f = fixture(), token = 'ferry_int_' + 'x'.repeat(43);
  Object.defineProperty(f.models[0], 'headers', { enumerable: true, get: () => assert.fail('read private fields') });
  for (const [provider, id] of [['https://example', 'private'], ['nested/provider', 'private'], ['local', 'unsafe\n'],
    ['local', 'https://example/private'], [token, 'private'], ['local', token]]) f.models.push({ provider, id, reasoning: true });
  f.selected.model = token;
  for (const cmd of ['/model', '/status', '/thinking', '/model local/https://example/private', '/model ' + token]) {
    const v = await f.cmd(cmd);
    assert.doesNotMatch(JSON.stringify(v), /private|unsafe|example|ferry_int_|nested\/provider/);
    if (cmd === '/model') assert.ok(cells(v).some(b => b.text === 'local/model-001'));
    if (cmd.startsWith('/model ')) assert.ok(v.error);
  }
  assert.deepEqual(f.writes, []);
});

test('status does not call private Telegram providers, and shows only selected aggregate usage', async () => {
  let calls = 0;
  const remove = registerTelegramStatusLineProvider(() => { calls++; return { label: 'Private DM', value: 'canary' }; }, { id: 'parity-fixture' });
  try {
    const f = fixture(); Object.assign(f.selected, { tokens: 25, contextWindow: 100, totalTokens: 321, userMessages: 2, assistantMessages: 3, firstMessage: 'canary' });
    for (const cmd of ['/status','/start']) {
      const v = await f.cmd(cmd); assert.equal(calls, 0); assert.doesNotMatch(v.text, /canary/);
      assert.match(v.text, /25\.0%/); assert.match(v.text, /321/); assert.match(v.text, /2 user.*3 assistant/);
      assert.ok(cells(v).some(c => c.command === '/settings'));
    }
  } finally { remove(); }
});

test('live help advertises file input/output only for the negotiated claim; standalone never inherits it', async () => {
  const f = fixture(), standalone = createControls({ state: () => 'idle', info: () => ({ id: 'session-a' }) });
  for (const cmd of ['/start', '/help']) {
    assert.match((await f.cmd(cmd, { mediaVersion: 1 })).text, /send files together.*can return files/);
    assert.match((await f.cmd(cmd)).text, /not attachments/);
    assert.doesNotMatch((await standalone.command(cmd, { signal, busy: false, queued: 0, mediaVersion: 1 })).text, /send files together/);
  }
});

test('detached status routes waiting work to review instead of offering an impossible creation', async () => {
  const f = fixture(); f.selected.id = null; f.state = 'detached';
  const v = await f.cmd('/status', { queued: 2 }); assert.match(v.text, /No selected session\. Waiting Ferry turns: 2/);
  assert.deepEqual(cells(v).map(b => b.command), ['/sessions','/queue']);
  assert.ok(cells(await f.cmd('/status')).some(b => b.command === '/new'));
});

test('runnable count is independent of the displayed page; no global inference from a partial list', async () => {
  const f = fixture();
  const items = Array.from({ length: 4 }, (_, i) => ({ source: String(i).padStart(32, '0'), version: 1, position: i+1,
    label: 'waiting', priority: false, skipped: true, continuation: false }));
  const draw = (total, ready) => f.cmd('/queue', { queued: total, ready, queueSnapshot: { total, page: 1, items } });
  assert.match((await draw(4)).text, /Waiting turns: 4\. Runnable: 0\..*Skip/);
  assert.doesNotMatch((await draw(5)).text, /Runnable:|All waiting turns/);
  assert.match((await draw(5, 1)).text, /Waiting turns: 5\. Runnable: 1\./);
  assert.ok((await draw(5, 2)).error);
});

test('busy Pi permits browsing, never activation, interruption, archive or session switching', async () => {
  const f = fixture(10); f.state = 'busy';
  let v = await f.cmd('/model'); assert.match(v.text, /Browsing only/);
  v = await click(f, v, /➡/); v = await click(f, v, /model-010/);
  assert.ok(!cells(v).some(b => /Activate/.test(b.text)));
  assert.ok((await f.cmd('/model model-010')).error);
  assert.ok((await f.cmd('/thinking high')).error);
  assert.ok(!cells(await f.cmd('/thinking')).some(b => /high/.test(b.text)));
  v = await click(f, await f.cmd('/settings'), /Time injection/);
  assert.match(v.text, /UTC.*hidden \(default\)/); assert.doesNotMatch(v.text, /Telegram/);
  assert.ok(!cells(v).some(b => /always/.test(b.text)));
  // An adapter without interruptBusy cannot interrupt: say so, never claim it.
  assert.match((await f.cmd('/abort', { queued: 1 })).text, /no Ferry turn.*No interruption requested.*kept/s);
  assert.match((await f.cmd('/stop', { queued: 0, cleared: 1 })).text, /no Ferry turn.*No interruption requested.*Cleared waiting turns: 1/s);
  assert.deepEqual(f.writes, []);
  f.state = 'idle'; v = await click(f, await f.cmd('/model'), /model-002/);
  assert.ok((await click(f, v, /Activate/, { queued: 1 })).error);
  v = await click(f, await f.cmd('/model'), /model-002/); f.selected.provider = 'other';
  assert.ok((await click(f, v, /Activate/)).error); assert.deepEqual(f.writes, []);
});

test('busy target evidence marks a published row without issuing a choice; recheck previously idle target', async () => {
  const f = fixture();
  const a = { id: 'session-a', name: 'A', archived: false }, b = { id: 'session-b', name: 'B', busy: true, archived: false };
  f.sessions = [a, b]; let v = await f.cmd('/sessions active');
  assert.match(v.text, /2\. B \[running\]/); assert.ok(!cells(v).some(c => c.text === '2'));
  assert.ok((await f.cmd('/sessions 2')).error); assert.deepEqual(f.writes, []);
  b.busy = false; v = await f.cmd('/sessions active'); b.busy = true;
  assert.ok((await click(f, v, /^2$/)).error); assert.deepEqual(f.writes, []);
  b.busy = false; v = await f.cmd('/sessions active'); assert.equal((await click(f, v, /^2$/)).text, 'Connected to B.');
});

test('follow-up preference governs actual publication and custody; scoped to session and activation', async () => {
  const f = fixture(), result = { text: 'Answer', inline_keyboard: [[{ text: 'More', prompt: 'Explain' }]] };
  // beforeTurn is the same selection boundary used by the worker.
  const answer = () => { f.beforeTurn(); return f.finalMenu(result, f.selected.id); };
  const old = cells(answer())[0];
  const buttons = async () => click(f, await f.cmd('/settings'), /Follow-up buttons/);
  let v = await buttons(); assert.ok((await click(f, v, /Hide answer/, { busy: true })).error);
  assert.equal(cells(answer()).length, 1);
  v = await buttons(); await click(f, v, /Hide answer/);
  assert.deepEqual(answer(), { text: 'Answer' }); assert.equal(f.followUp(old.prompt), undefined);
  assert.ok(cells(await f.cmd('/status')).some(b => b.command === '/settings'));
  f.selected.id = 'session-b'; assert.equal(cells(answer()).length, 1);
  f.selected.id = 'session-a'; assert.deepEqual(answer(), { text: 'Answer' });
  v = await buttons(); await click(f, v, /Show answer/); assert.equal(f.followUp(old.prompt), undefined);
  assert.equal(f.followUp(cells(answer())[0].prompt), 'Explain');
  assert.ok(f.finalMenu(result, 'session-b').error);
});

test('native and Ferry comment forms are ordinary footer prompts; no approvals, sibling replay or template execution', () => {
  const f = fixture(), reply = text => finalReply({ role: 'assistant', stopReason: 'stop', content: [
    {type: 'thinking', thinking: 'do not publish'}, {type: 'text', text}] });
  const v = reply('ferry_button in prose.\n<!-- ferry_button {"label":"A","prompt":"/stop"} -->\nMiddle.\n<!-- ferry_button label="B" prompt="Explain ferry_button" -->\nEnd.');
  assert.match(v.text, /ferry_button in prose\./); assert.match(v.text, /Middle\./); assert.match(v.text, /End\./);
  assert.deepEqual(cells(v), [{ text: 'A', prompt: '/stop' }, { text: 'B', prompt: 'Explain ferry_button' }]);
  f.beforeTurn(); const offered = cells(f.finalMenu(v, f.selected.id));
  assert.ok(offered.every(b => !('command' in b) && b.prompt.startsWith('ferry:follow:')));
  assert.equal(f.followUp(offered[0].prompt), '/stop'); assert.equal(f.followUp(offered[1].prompt), undefined);
  for (const markup of ['<!-- telegram_confirm {"question":"Approve tool?"} -->', '<!-- ferry_button {"label":"Disabled","disabled":true} -->',
    '<!-- ferry_button {"label":"Bad\\u202Elabel","prompt":"/stop"} -->', '<!-- ferry_button {"label":"Bad","prompt":"\\u003cthink>hide"} -->']) {
    assert.deepEqual(cells(reply('Answer. ' + markup)), []);
  }
  assert.deepEqual(f.writes, []);
});

test('/stop and /abort interrupt a busy Pi session outside a Ferry turn and report the actual outcome', async () => {
  const f = fixture(), calls = [];
  let outcome = 'stopped';
  const c = createControls({ mode: 'live-pi', state: () => f.state, info: () => f.selected,
    interruptBusy: async () => { calls.push(f.state); if (outcome instanceof Error) throw outcome; return outcome; } });
  const cmd = (text, ctx) => c.command(text, { busy: false, queued: 0, interrupt: assert.fail, signal, ...ctx });
  // Idle: nothing to interrupt, no abort issued.
  assert.match((await cmd('/abort')).text, /^No active local turn to interrupt\. Waiting turns kept\./);
  assert.match((await cmd('/stop', { cleared: 0 })).text, /^No active local turn to interrupt\. Cleared waiting turns: 0\./);
  assert.deepEqual(calls, []);
  f.state = 'busy';
  assert.match((await cmd('/abort', { queued: 2 })).text, /^Pi was busy outside an active Ferry turn\. Pi interrupted its current work and is idle\. Waiting turns kept\. Waiting at claim: 2\.$/);
  assert.match((await cmd('/stop', { cleared: 3 })).text, /^Pi was busy outside an active Ferry turn\. Pi interrupted its current work and is idle\. Cleared waiting turns: 3\./);
  outcome = 'requested';
  assert.match((await cmd('/stop', { cleared: 0 })).text, /Interruption requested; Pi has not confirmed it stopped yet\./);
  outcome = Error('abort rejected');
  const failed = (await cmd('/abort')).text;
  assert.match(failed, /interruption request failed; Pi may still be working/); assert.doesNotMatch(failed, /interrupted its/);
  outcome = 'idle'; assert.match((await cmd('/abort')).text, /^No active local turn to interrupt\./);
  assert.equal(calls.length, 5);
  // An active Ferry turn keeps the exact-turn path; the session-wide abort is not used.
  const exact = (await cmd('/abort', { busy: true, interrupt: async () => 'Ferry turn interrupted.' })).text;
  assert.match(exact, /^Ferry turn interrupted\. Waiting turns kept\./); assert.equal(calls.length, 5);
  // The standalone worker has no session-wide abort.
  const standalone = createControls({ state: () => 'busy', info: () => f.selected, interruptBusy: assert.fail });
  assert.match((await standalone.command('/abort', { busy: false, queued: 0, interrupt: assert.fail, signal })).text, /^No active local turn to interrupt\./);
});
