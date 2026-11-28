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
  const f = { state: 'idle', models: ids, writes: [], selected };
  const c = createControls({ mode: 'live-pi', state: () => f.state, info: () => selected,
    listModels: () => f.models, modelDescriptor: id => ({ id, provider: selected.provider, reasoning: true }),
    thinkingLevels: () => ['off', 'high'], setModel(id) { selected.model = id; f.writes.push(id); },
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

for (const [n, pages] of [[91, 16], [128, 22]]) test(`all ${n} models reachable through bounded page chooser`, async () => {
  const f = fixture(n);
  const first = await f.cmd('/model'); let v = await click(f, first, new RegExp(`^1/${pages}$`));
  for (let i = 0; !cells(v).some(b => b.text === String(pages)); i++) {
    assert.ok(!v.error, v.text); assert.ok(i < 3); assert.ok(cells(v).length <= 16);
    assert.ok(v.inline_keyboard.length <= 8 && v.inline_keyboard.every(row => row.length <= 4));
    v = await click(f, v, /Next pages/);
  }
  v = await click(f, v, new RegExp(`^${pages}$`));
  assert.ok(cells(v).some(b => b.text === `${pages}/${pages}`));
  v = await click(f, v, new RegExp(f.models.at(-1))); await click(f, v, /Activate/);
  assert.deepEqual(f.writes, [f.models.at(-1)]);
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
  assert.match((await f.cmd('/abort', { queued: 1 })).text, /no Ferry turn.*kept/s);
  assert.match((await f.cmd('/stop', { queued: 0, cleared: 1 })).text, /no Ferry turn.*Cleared waiting turns: 1/s);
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
