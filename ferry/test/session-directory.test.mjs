// Ferry-local picker regression tests: only explicitly supplied rows, no filesystem/SDK discovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createControls } from '../controls.mjs';

const signal = new AbortController().signal;
const row = (id, name, archived = false) => ({ id, name, archived, firstMessage: 'PRIVATE TRANSCRIPT' });
const pages = archived => Array.from({ length: 26 }, (_, i) => row(`${archived ? 'archived' : 'active'}-session-${i}`, `Name ${i + 1}`, archived));
const cells = v => v.inline_keyboard?.flat() ?? [];
const button = (v, label) => { const b = cells(v).find(b => b.text === label); assert.ok(b, `Missing ${label}: ${v.text}`); return b.command; };
function fixture(rows, viewTickets = true) {
  const f = { rows, selected: null, busy: false, writes: [], clock: 0 };
  const c = createControls({ mode: 'live-pi', listSessions: () => f.rows, info: () => ({ id: f.selected }),
    state: () => f.busy ? 'busy' : f.selected ? 'idle' : 'detached',
    selectSession(id) { f.selected = id; f.writes.push(id); } }, { now: () => f.clock });
  f.cmd = (cmd, ctx) => c.command(cmd, { signal, busy: false, queued: 0, viewTickets, ...ctx });
  return f;
}

test('names and numbers, not ID hints; a known full ID never becomes another published session', async () => {
  const first = row('01a220e6-8a20-7011-8000-000000000001', 'First'), second = row('01a220e6-8a20-7011-8000-000000000002', 'Second');
  const f = fixture([first]), v = await f.cmd('/sessions active');
  assert.match(v.text, /1\. First/); assert.doesNotMatch(v.text, /01a220e6|ID:/);
  f.rows = [second];
  for (const cmd of [`/sessions ${first.id.slice(0, 8)}`, `/sessions ${first.id}`, '/sessions 1', button(v, '1')]) assert.ok((await f.cmd(cmd)).error, cmd);
  f.rows = [row(first.id + '-successor', 'Longer ID')];
  assert.ok((await f.cmd(`/sessions ${first.id}`)).error); assert.deepEqual(f.writes, []);
  f.rows = [second]; assert.equal((await f.cmd(`/sessions ${second.id}`)).text, 'Connected to Second.');
});

for (const views of [true, false]) test(`one-shot pager is bound to this directory, not a later list (views=${views})`, async () => {
  const f = fixture([...pages(false), ...pages(true)], views);
  const active = await f.cmd('/sessions active'), next = button(active, 'Next');
  assert.match(next, views ? /^\/view [a-f0-9]{32}$/ : /^\/pick [a-f0-9]{32}$/);
  await f.cmd('/sessions archived'); assert.ok((await f.cmd(next)).error);
  const two = await f.cmd('/sessions page 2'); assert.match(two.text, /^Archived sessions — page 2\/3/);
  const prev = button(two, 'Previous'), other = button(two, 'Next');
  assert.ok(!(await f.cmd('/queue')).error); // a server diagnostic is not a new picker
  assert.match((await f.cmd(prev)).text, /^Archived sessions — page 1\/3/);
  assert.ok((await f.cmd(prev)).error); assert.ok((await f.cmd(other)).error);
  const old = button(await f.cmd('/sessions active'), 'Next'); await f.cmd('/sessions active'); assert.ok((await f.cmd(old)).error);
  const expired = button(await f.cmd('/sessions active'), 'Next'); f.clock += 300001;
  assert.ok((await f.cmd(expired)).error); assert.ok((await f.cmd('/sessions page 2')).error);
  assert.deepEqual(f.writes, []);
});

test('empty is a real numbered snapshot: a later publication needs a category refresh', async () => {
  const f = fixture([]); assert.match((await f.cmd('/sessions active')).text, /No sessions/);
  f.rows = [row('new-session', 'Newly published')];
  const v = await f.cmd('/sessions page 1'); assert.match(v.text, /No sessions/); assert.doesNotMatch(v.text, /Newly published/);
  assert.ok(!cells(v).some(b => b.text === '1')); assert.ok((await f.cmd('/sessions 1')).error);
  const refreshed = await f.cmd('/sessions active'); assert.match(refreshed.text, /1\. Newly published/);
  assert.ok(!(await f.cmd(button(refreshed, '1'))).error); assert.deepEqual(f.writes, ['new-session']);
});

test('one projection for text, eligibility and stable ordinals during reorder, withdrawal and busy paging', async () => {
  const rows = pages(false), f = fixture(rows);
  const next = button(await f.cmd('/sessions active'), 'Next');
  f.rows = rows.filter(r => r !== rows[12]).reverse(); rows[13].busy = true; rows[14].name = 'Shared café';
  let v = await f.cmd(next, { queued: 1 }); assert.match(v.text, /Browsing only/); assert.match(v.text, /13\. .*\[unavailable\]/);
  assert.match(v.text, /14\. Name 14 \[running\]/); assert.match(v.text, /15\. Shared café/);
  assert.doesNotMatch(v.text, /PRIVATE TRANSCRIPT|Name 13|active-session-12\b/);
  assert.ok(cells(v).every(b => !/^\d+$/.test(b.text)));
  f.busy = true; v = await f.cmd(button(v, 'Next')); assert.match(v.text, /page 3\/3/);
  f.busy = false; v = await f.cmd(button(v, 'Previous')); assert.ok(!cells(v).some(b => ['13','14'].includes(b.text)));
  assert.match(button(v, '15'), /^\/pick /); assert.ok((await f.cmd('/sessions 13')).error);
  assert.ok(!(await f.cmd('/sessions 15')).error); assert.deepEqual(f.writes, [rows[14].id]);
});

test('safe full names, no private fallback, no switch through /view; /queue preserves the exact pending selection', async () => {
  const full = 'é'.repeat(40), f = fixture([row('published-a', full), row('published-b', 'Header\nprivate'), row('published-c', 'é'.repeat(41))]);
  const v = await f.cmd('/sessions active'), select = button(v, '1');
  assert.ok(v.text.includes(full)); assert.match(v.text, /2\. Untitled\n3\. Untitled/);
  assert.doesNotMatch(v.text, /PRIVATE TRANSCRIPT|private|published-[abc]/);
  assert.match(select, /^\/pick /); assert.ok((await f.cmd(select.replace('/pick ', '/view '))).error);
  assert.ok(!(await f.cmd('/queue', { busy: true })).error);
  assert.ok(!(await f.cmd(select)).error); assert.ok((await f.cmd(select)).error);
  assert.deepEqual(f.writes, ['published-a']);
});
