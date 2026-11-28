import test from 'node:test';
import assert from 'node:assert/strict';
import { createControls } from '../controls.mjs';
import { runWorker } from '../worker.mjs';

// No host, model, session registry or Telegram API. Same control/result ports
// as the connector; menu labels and submenu state come from lib/menu-queue.
const id = n => n.toString(16).padStart(32, '0');
const item = (n, fields = {}) => ({ source: id(n), version: 3, position: n, label: `shared item ${n}`, priority: false, skipped: false, continuation: false, ...fields });
const ctrl = () => createControls({ state: () => 'busy', info: () => ({ id: 'fixture-a' }), run: assert.fail });
const draw = (c, snapshot, queued = snapshot?.total ?? 0) => c.command('/queue', { busy: true, queued, queueSnapshot: snapshot, signal: new AbortController().signal, interrupt: assert.fail });
const buttons = view => view.inline_keyboard.flat();
const command = (verb, it) => `/queue ${verb} ${it.source} ${it.version}`;

test('native nonempty list and selected submenu: exact grants, page ordinals, literal source and no Steer', async () => {
  const c = ctrl(), rows = [item(5, { priority: true }), item(6, { skipped: true, label: '<b>literal &amp; </pre> label</b>' }), item(7), item(8)];
  const list = await draw(c, { page: 2, total: 16, items: rows });
  assert.match(list.text, /⏳ Queue:/); assert.match(list.text, /Page 2 of 4/); assert.match(list.text, /Type \/queue clear/);
  assert.ok(!buttons(list).some(b => ['/queue clear', '/next'].includes(b.command)));
  assert.ok(list.inline_keyboard.length <= 8 && buttons(list).length <= 16);
  assert.deepEqual(buttons(list).filter(b => b.command.startsWith('/queue show ')).map(b => b.command), rows.map(it => command('show', it)));
  assert.match(buttons(list).find(b => b.command === command('show', rows[0])).text, /^5\. 👍 shared item 5$/);
  assert.match(buttons(list).find(b => b.command === command('show', rows[1])).text, /^6\u0335\u200A\. 👎/);
  assert.ok(buttons(list).some(b => b.command === '/queue page 1')); assert.ok(buttons(list).some(b => b.command === '/queue page 3'));
  const it = rows[1];
  const detail = await draw(c, { page: 2, total: 16, items: [it], selected: it.source });
  assert.match(detail.text, /^6\. 👎\n<b>literal &amp; <\/pre> label<\/b>/); assert.match(detail.text, /Steer is unavailable/);
  assert.ok(!detail.text.includes(it.source));
  assert.deepEqual(buttons(detail).map(b => b.command), ['/queue page 2', ...['normal', 'priority', 'keep', 'skip'].map(v => command(v, it))]);
  assert.deepEqual(buttons(detail).map(b => b.text), ['⬆️ Back', '🔵 Normal', '⚫️ Priority', '⚫️ Keep', '🔴 Skip']);
  const cont = item(14, { continuation: true, label: '/continue' });
  const fixed = await draw(c, { page: 4, total: 16, items: [cont], selected: cont.source });
  assert.match(fixed.text, /^14\.\n\/continue/); assert.match(fixed.text, /FIFO/);
  assert.deepEqual(buttons(fixed).map(b => b.command), ['/queue page 4', command('keep', cont), command('skip', cont)]);
});

test('missing, stale and malformed snapshots do not manufacture choices or print untrusted labels', async () => {
  const c = ctrl(), it = item(1);
  assert.match((await draw(c, { page: 1, total: 0, items: [] })).text, /Queue is empty/);
  const legacy = await draw(c, undefined, 3); assert.match(legacy.text, /item review unavailable/); assert.ok(!buttons(legacy).some(b => b.command.startsWith('/queue show')));
  for (const snapshot of [null, { stale: true }, { page: 1, total: 1, items: [] }, { page: 1, total: 17, items: [it] },
    { page: 2, total: 1, items: [it] }, { page: 1, total: 1, selected: id(2), items: [it] },
    { page: 1, total: 2, items: [it, it] }, ...[{ version: -1 }, { source: 'guessed' }, { label: 'rejectMe\n/stop' }, { label: 'ferry_int_' + 'a'.repeat(43) },
      { label: 'x'.repeat(2100) }, { skipped: 'yes' }, { continuation: true, priority: true }].map(bad => ({ page: 1, total: 1, items: [{ ...it, ...bad }] }))]) {
    const v = await draw(c, snapshot); assert.ok(v.error && !v.inline_keyboard); assert.doesNotMatch(v.text, /rejectMe|ferry_int_/);
  }
  assert.ok((await c.command(command('skip', it), { queued: 1, busy: true, signal: new AbortController().signal })).error);
});

test('worker forwards only command snapshot, /next ignores skipped receipts, model-looking queue commands stay literal', { timeout: 3000 }, async () => {
  const stop = new AbortController(), started = Promise.withResolvers(), finish = Promise.withResolvers();
  const it = item(1, { skipped: true, label: 'shared choice' }), snapshot = { page: 1, total: 1, items: [it], selected: it.source };
  const literal = command('priority', it), inputs = [], results = []; let i = 0;
  await runWorker({ interval: 1, signal: stop.signal,
    pi: { state: () => 'idle', info: () => ({ id: 'fixture-a' }), async run(text, signal) {
      inputs.push(text); assert.equal(text, literal); started.resolve(); await finish.promise; assert.ok(!signal.aborted); return { text: 'Model reply' };
    } },
    transport: {
      async claim({ busy }) {
        const c = { generation: 'fixture', queue_count: 1, queue_snapshot: snapshot };
        if (i === 0) { i++; return { ...c, job: { id: id(i), lease: 'lease1', kind: 'prompt', text: literal } }; }
        await started.promise;
        if (i === 1) { i++; assert.ok(busy); return { ...c, job: { id: id(i), lease: 'lease2', kind: 'command', text: '/queue' } }; }
        if (results.length && i === 2) { i++; return { ...c, queue_ready_count: 0, job: { id: id(i), lease: 'lease3', kind: 'command', text: '/next' } }; }
        return { ...c, job: null };
      },
      async result(v) {
        results.push(v);
        if (v.id === id(2)) assert.ok(buttons(v).some(b => b.text === '🔴 Skip' && b.command === command('skip', it)));
        if (v.id === id(3)) { assert.match(v.text, /empty/); finish.resolve(); }
        if (v.id === id(1)) setImmediate(() => stop.abort());
        return { message_id: 'ack' };
      },
    },
  });
  assert.deepEqual(inputs, [literal]); assert.deepEqual(results.map(v => v.id), [2, 3, 1].map(id));
});
