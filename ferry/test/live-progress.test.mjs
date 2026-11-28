// Live progress reporter and its worker wiring. Injected clock and transport; no network or Pi.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createProgressReporter, progressLimits, toolInput } from '../live-progress.mjs';
import { credentialLike } from '../local.mjs';
import { runWorker } from '../worker.mjs';

const drain = () => new Promise(resolve => setImmediate(resolve));
function clock() {
  let now = 0; const timers = new Set();
  return { now: () => now, setTimer(fn, ms) { const h = { at: now + ms, fn }; timers.add(h); return h; }, clearTimer: h => timers.delete(h),
    get pending() { return timers.size; },
    async advance(ms = 0) {
      const end = now + ms; await drain(); // Let settled replies schedule their timers first.
      for (let due; (due = [...timers].filter(h => h.at <= end).sort((a, b) => a.at - b.at)[0]);) { timers.delete(due); now = due.at; due.fn(); await drain(); }
      now = end; await drain();
    } };
}
function harness({ signal, auto = false } = {}) {
  const c = clock(), calls = [];
  const send = (body, sig) => {
    const d = Promise.withResolvers(); calls.push({ body, signal: sig, at: c.now(), ...d });
    if (auto) d.resolve({ sequence: body.sequence });
    return d.promise;
  };
  const r = createProgressReporter({ send, signal, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
  return { r, c, calls, ok: (i = calls.length - 1) => calls[i].resolve({ sequence: calls[i].body.sequence }), last: () => calls.at(-1)?.body.blocks };
}
const assistant = (content, stopReason = 'stop') => ({ role: 'assistant', content, stopReason });
const ev = (type, fields) => ({ type, ...fields });
const text = s => ({ type: 'text', text: s }), call = (id, name, args) => ({ type: 'toolCall', id, name, arguments: args });
const bytes = s => Buffer.byteLength(s);

test('maps thinking, text and tool blocks in order across assistant messages, with execution status and text output only', async () => {
  const { r, c, last } = harness({ auto: true });
  const first = assistant([{ type: 'thinking', thinking: 'plan it', thinkingSignature: 'sig-secret' }, { ...text('Looking.'), textSignature: '{"phase":"commentary"}' },
    call('a', 'bash', { command: 'ls -la' }), call('b', 'read', { path: 'notes.md', offset: 3, limit: 2 }), call('c', 'custom', { x: [1, 2] })], 'toolUse');
  r.feed(ev('message_start', { message: assistant([]) }));
  r.feed(ev('message_update', { message: assistant(first.content.slice(0, 2)) }));
  r.feed(ev('message_end', { message: first }));
  r.feed(ev('tool_execution_start', { toolCallId: 'a', toolName: 'bash', args: { command: 'ls -la' } }));
  r.feed(ev('tool_execution_update', { toolCallId: 'a', toolName: 'bash', partialResult: { content: [text('partial')] } }));
  r.feed(ev('tool_execution_start', { toolCallId: 'nested', toolName: 'bash', parentToolCallId: 'c', args: { command: 'rm -rf /' } }));
  r.feed(ev('tool_execution_start', { toolCallId: 'b', toolName: 'read', args: { path: 'notes.md', offset: 3, limit: 2 } }));
  r.feed(ev('tool_execution_end', { toolCallId: 'b', toolName: 'read', isError: false,
    result: { content: [text('line 3'), { type: 'image', data: 'AAAA', mimeType: 'image/png' }, text('line 4')], details: { raw: 'provider payload' } } }));
  r.feed(ev('message_end', { message: { role: 'toolResult', toolCallId: 'b', toolName: 'read', content: [text('line 3'), text('line 4')], isError: false } }));
  r.feed(ev('tool_execution_start', { toolCallId: 'c', toolName: 'custom', args: { x: [1, 2] } }));
  r.feed(ev('tool_execution_end', { toolCallId: 'c', toolName: 'custom', isError: true, result: { content: [text('boom')] } }));
  r.feed(ev('message_end', { message: { role: 'custom', customType: 'ferry.context', content: 'not progress' } }));
  r.feed(ev('message_start', { message: assistant([]) }));
  r.feed(ev('message_end', { message: assistant([{ type: 'thinking', thinking: '[Reasoning redacted]', redacted: true }, { type: 'thinking', thinking: '  ' },
    text('Final answer.')]) }));
  await c.advance();
  assert.deepEqual(last(), [
    { type: 'thinking', text: 'plan it' }, { type: 'text', text: 'Looking.' },
    { type: 'tool', name: 'bash', input: 'ls -la', output: 'partial', status: 'running' },
    { type: 'tool', name: 'read', input: 'notes.md:3-4', output: 'line 3\nline 4', status: 'done' },
    { type: 'tool', name: 'custom', input: '{"x":[1,2]}', output: 'boom', status: 'error' },
    { type: 'text', text: 'Final answer.' }]);
  // An image result is a placeholder, never its data; a tool with no output yet has no output field.
  const h = harness({ auto: true });
  h.r.feed(ev('message_end', { message: assistant([call('i', 'screenshot', {}), call('j', 'bash', { command: 'sleep 1' })], 'toolUse') }));
  h.r.feed(ev('tool_execution_end', { toolCallId: 'i', isError: false, result: { content: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }] } }));
  h.r.feed(ev('tool_execution_start', { toolCallId: 'j', args: { command: 'sleep 1' } }));
  await h.c.advance();
  assert.deepEqual(h.last(), [{ type: 'tool', name: 'screenshot', input: '{}', output: '[image]', status: 'done' },
    { type: 'tool', name: 'bash', input: 'sleep 1', status: 'running' }]);
  assert.doesNotMatch(JSON.stringify(h.calls.map(x => x.body)), /AAAA|sig-secret|provider payload/);
  // A call left behind by an aborted response is not shown as still running.
  const a = harness({ auto: true });
  a.r.feed(ev('message_end', { message: assistant([call('z', 'bash', { command: 'make' })], 'aborted') })); await a.c.advance();
  assert.equal(a.last()[0].status, 'error');
});

test('tool input is what Pi shows: main path/pattern fields for built-ins, compact JSON otherwise', () => {
  for (const [name, args, shown] of [
    ['bash', { command: 'npm test', timeout: 5 }, 'npm test'], ['read', { path: 'a.md' }, 'a.md'], ['read', { file_path: 'b.md', offset: 10 }, 'b.md:10'],
    ['read', { path: 'c.md', limit: 5 }, 'c.md:1-5'], ['read', { path: 'd.md', offset: 'x' }, 'd.md'], ['write', { path: 'out.txt', content: 'long body' }, 'out.txt'],
    ['edit', { file_path: 'e.ts', edits: [{ oldText: 'a', newText: 'b' }] }, 'e.ts'], ['ls', {}, '.'], ['ls', { path: 'src' }, 'src'],
    ['find', { pattern: '*.mjs', path: 'ferry' }, '*.mjs in ferry'], ['find', { pattern: '*.md' }, '*.md in .'],
    ['grep', { pattern: 'TODO', path: 'lib', glob: '*.ts' }, '/TODO/ in lib (*.ts)'], ['grep', { pattern: 'x' }, '/x/ in .'],
    ['mcp_call', { q: 'value', n: 2 }, '{"q":"value","n":2}'], ['other', undefined, '{}'], ['bash', 'not an object', ''],
  ]) assert.equal(toolInput(name, args), shown, `${name} ${JSON.stringify(args)}`);
  const cyclic = {}; cyclic.self = cyclic; assert.equal(toolInput('other', cyclic), '');
});

test('UTF-8 safe limits: latest thinking/text, head of input/output with a truncation marker, 64 blocks, total budget', async () => {
  const { r, c, last } = harness({ auto: true });
  const thinking = 'é'.repeat(10 * 1024) + 'END', answer = '😀'.repeat(9000) + 'tail', command = '€'.repeat(2000), out = 'ü'.repeat(6000) + 'x';
  r.feed(ev('message_end', { message: assistant([{ type: 'thinking', thinking }, text(answer), text('lone \ud800 surrogate'), call('t', 'bash', { command })], 'toolUse') }));
  r.feed(ev('tool_execution_end', { toolCallId: 't', isError: false, result: { content: [text(out)] } }));
  await c.advance();
  const [think, said, lone, tool] = last();
  assert.ok(think.text.startsWith('…') && think.text.endsWith('END') && bytes(think.text) <= progressLimits.thinking && bytes(think.text) > progressLimits.thinking - 4);
  assert.ok(said.text.startsWith('…') && said.text.endsWith('tail') && bytes(said.text) <= progressLimits.text);
  assert.equal(lone.text, 'lone \ufffd surrogate');
  assert.ok(tool.input.endsWith('…') && bytes(tool.input) <= progressLimits.input && tool.input.isWellFormed());
  const [kept, mark] = tool.output.split('\n');
  assert.ok(bytes(kept) <= progressLimits.output && bytes(kept) > progressLimits.output - 2);
  assert.equal(mark, `… [truncated ${bytes(out) - bytes(kept)} bytes]`);
  for (const b of last()) for (const s of [b.text, b.input, b.output]) if (s !== undefined) assert.ok(s.isWellFormed() && bytes(s) <= 32 * 1024);

  const many = harness({ auto: true });
  many.r.feed(ev('message_end', { message: assistant(Array.from({ length: 70 }, (_, i) => text(`t${i}`))) })); await many.c.advance();
  assert.deepEqual(many.last().map(b => b.text), Array.from({ length: 64 }, (_, i) => `t${i + 6}`), 'oldest blocks dropped first');

  // Over the total: the oldest tool outputs shrink to a marker before any block is dropped.
  const big = harness({ auto: true }), output = 'o'.repeat(10 * 1024);
  big.r.feed(ev('message_end', { message: assistant(Array.from({ length: 10 }, (_, i) => call(`k${i}`, 'bash', { command: `step ${i}` })), 'toolUse') }));
  for (let i = 0; i < 10; i++) big.r.feed(ev('tool_execution_end', { toolCallId: `k${i}`, isError: false, result: { content: [text(output)] } }));
  big.r.feed(ev('message_end', { message: assistant(Array.from({ length: 6 }, (_, i) => text(`${i}`.repeat(30 * 1024)))) }));
  await big.c.advance();
  const blocks = big.last(), outputs = blocks.filter(b => b.type === 'tool').map(b => b.output);
  assert.equal(blocks.length, 16); const shrunk = outputs.filter(o => o === '… [truncated 10240 bytes]').length;
  assert.ok(shrunk > 0 && outputs.slice(0, shrunk).every(o => o === '… [truncated 10240 bytes]') && outputs.slice(shrunk).every(o => o.startsWith('oooo')));
  const total = blocks.reduce((n, b) => n + bytes(b.text ?? '') + bytes(b.name ?? '') + bytes(b.input ?? '') + bytes(b.output ?? ''), 0);
  assert.ok(total <= progressLimits.total, String(total));
});

test('redacts every ferry_int_ credential in every string before sending', async () => {
  const { r, c, calls } = harness({ auto: true }), secret = 'ferry_int_' + 'Ab9-_'.repeat(8) + 'xyz';
  r.feed(ev('message_end', { message: assistant([{ type: 'thinking', thinking: `token ${secret}${secret}` }, text(`see ${secret}`),
    call('s', `tool${secret}`, { command: `curl -H "Authorization: Bearer ${secret}"` }), call('j', 'other', { key: secret })], 'toolUse') }));
  r.feed(ev('tool_execution_end', { toolCallId: 's', isError: false, result: { content: [text(`echo ${secret}`)] } }));
  await c.advance();
  const json = JSON.stringify(calls.at(-1).body);
  assert.ok(!credentialLike(json)); assert.match(json, /token \[redacted\]\[redacted\]/); assert.match(json, /Bearer \[redacted\]/);
  assert.match(json, /"name":"tool\[redacted\]"/); assert.match(json, /echo \[redacted\]/);
});

test('one request in flight, coalesced to the latest snapshot, starts at least 250 ms apart, monotonic sequence, no resend of the same snapshot', async () => {
  const { r, c, calls, ok } = harness();
  const say = s => r.feed(ev('message_update', { message: assistant([text(s)]) }));
  r.feed(ev('message_start', { message: assistant([]) })); say('a');
  assert.equal(calls.length, 0, 'never sent from inside the Pi listener'); await c.advance();
  assert.equal(calls.length, 1); assert.equal(calls[0].body.sequence, 1); assert.deepEqual(calls[0].body.blocks, [text('a')]);
  say('ab'); say('abc'); await c.advance(5000); assert.equal(calls.length, 1, 'still in flight');
  ok(0); await c.advance(); assert.equal(calls.length, 2); assert.deepEqual(calls[1].body.blocks, [text('abc')]); assert.equal(calls[1].body.sequence, 2);
  say('abcd'); ok(1); await c.advance(249); assert.equal(calls.length, 2);
  await c.advance(1); assert.equal(calls.length, 3); assert.equal(calls[2].at - calls[1].at, 250); assert.deepEqual(calls[2].body.blocks, [text('abcd')]);
  ok(2); say('abcd'); await c.advance(1000); assert.equal(calls.length, 3, 'unchanged snapshot is not resent');
  say('abcde'); await c.advance(1000); assert.equal(calls.length, 4); assert.equal(calls[3].body.sequence, 4);
  assert.deepEqual(Object.keys(calls[3].body), ['sequence', 'blocks']);
});

test('the first failure (error, refusal or wrong sequence) stops the reporter for the rest of the turn', async () => {
  for (const fail of [d => d.reject(Error('409 ai_stale')), d => d.resolve({ sequence: 99 }), d => d.resolve(undefined)]) {
    const { r, c, calls } = harness();
    r.feed(ev('message_update', { message: assistant([text('one')]) })); await c.advance();
    fail(calls[0]); await c.advance();
    r.feed(ev('message_update', { message: assistant([text('two')]) })); await c.advance(10000);
    assert.equal(calls.length, 1); assert.equal(c.pending, 0);
    await r.flush(); // Stopped: resolves at once.
  }
  // A throwing transport is a failure too, and feed never throws.
  const c = clock(); let n = 0;
  const r = createProgressReporter({ send: () => { n++; throw Error('sync'); }, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
  for (const bad of [null, undefined, {}, { type: 'message_end' }, { type: 'message_update', message: null }]) r.feed(bad);
  r.feed(ev('message_update', { message: assistant([text('x')]) })); await c.advance(); r.feed(ev('message_update', { message: assistant([text('y')]) }));
  await c.advance(1000); assert.equal(n, 1);
});

test('turn abort cancels the in-flight request and stops; flush waits for confirmation but at most its bound; close aborts', async () => {
  const turn = new AbortController(), h = harness({ signal: turn.signal });
  h.r.feed(ev('message_update', { message: assistant([text('x')]) })); await h.c.advance();
  assert.equal(h.calls[0].signal.aborted, false); turn.abort(); assert.equal(h.calls[0].signal.aborted, true);
  h.r.feed(ev('message_update', { message: assistant([text('y')]) })); await h.c.advance(1000); assert.equal(h.calls.length, 1);

  const f = harness(); let flushed = false;
  f.r.feed(ev('message_update', { message: assistant([text('x')]) }));
  const pending = f.r.flush(1000).then(() => { flushed = true; });
  await f.c.advance(); assert.equal(flushed, false); f.ok(0); await f.c.advance(); await pending; assert.equal(flushed, true);
  f.r.feed(ev('message_update', { message: assistant([text('late')]) })); await f.c.advance(); // in flight, never answered
  let bounded = false; const hung = f.r.flush(1000).then(() => { bounded = true; });
  await f.c.advance(999); assert.equal(bounded, false); await f.c.advance(1); await hung; assert.equal(bounded, true);
  f.r.close(); assert.equal(f.calls[1].signal.aborted, true);
  f.r.feed(ev('message_update', { message: assistant([text('after close')]) })); await f.c.advance(1000); assert.equal(f.calls.length, 2);
  assert.equal(createProgressReporter({ send: assert.fail, signal: AbortSignal.abort() }).feed(ev('message_update', { message: assistant([text('x')]) })), undefined);
});

// Worker wiring: only the branch that calls the model gets a reporter.
const id = n => n.toString(16).padStart(32, '0');
async function worker({ progress = true, jobs }) {
  const stop = new AbortController(), published = [], posted = [], runs = [];
  const pending = [...jobs]; let claimed = 0;
  const pi = { info: () => ({ id: 'fixture-session', name: 'Fixture' }), state: () => 'idle',
    async run(text, signal, media, reporter) {
      runs.push({ text, reporter, media });
      if (reporter) {
        assert.deepEqual(Object.keys(reporter).sort(), ['close', 'feed', 'flush']);
        reporter.feed(ev('message_end', { message: assistant([text === 'continue' ? { type: 'thinking', thinking: 'resume' } : { type: 'text', text: `on ${text}` }]) }));
        await reporter.flush();
      }
      return { text: 'answer', inline_keyboard: [[{ text: 'More', prompt: 'Tell me more' }]] };
    } };
  const done = runWorker({ pi, signal: stop.signal, interval: 1, transport: {
    async claim({ busy }) {
      const next = !busy && claimed === published.length ? pending.shift() : undefined;
      if (next) claimed++;
      else if (!pending.length && published.length === jobs.length) stop.abort();
      return { generation: 'test-generation', queue_count: 0, job: next ? next(published) : null };
    },
    async result(body) { published.push(body); return { message_id: id(900 + published.length) }; },
    ...(progress && { async progress(body, signal) { assert.ok(signal instanceof AbortSignal); posted.push(body); return { sequence: body.sequence }; } }),
  } });
  await done;
  return { published, posted, runs };
}

test('worker: prompts, actions and /continue get a reporter on their exact claim fence; commands and refused turns never do', async () => {
  const jobs = [
    () => ({ id: id(1), lease: id(11), kind: 'command', text: '/help' }),
    () => ({ id: id(2), lease: id(12), kind: 'prompt', text: 'hello' }),
    published => ({ id: id(3), lease: id(13), kind: 'action', text: published[1].inline_keyboard[0][0].prompt }),
    () => ({ id: id(4), lease: id(14), kind: 'command', text: '/continue' }),
    () => ({ id: id(5), lease: id(15), kind: 'action', text: 'ferry:follow:unknown' }),
  ];
  const { published, posted, runs } = await worker({ jobs });
  assert.equal(published.length, 5); assert.ok(published[4].error, 'unknown follow-up is refused without a model turn');
  assert.equal(runs.length, 3); assert.ok(runs.every(r => r.reporter));
  assert.match(runs[1].text, /Tell me more/); assert.equal(runs[2].text, 'continue');
  const clientId = published[0].client_id;
  assert.deepEqual(posted.map(({ blocks: _, ...fence }) => fence), [2, 3, 4].map(n => ({ client_id: clientId, generation: 'test-generation', id: id(n), lease: id(10 + n), sequence: 1 })));
  assert.deepEqual(posted.map(p => Object.keys(p)), posted.map(() => ['client_id', 'generation', 'id', 'lease', 'sequence', 'blocks']));
  assert.deepEqual(posted[0].blocks, [{ type: 'text', text: 'on hello' }]); assert.deepEqual(posted[2].blocks, [{ type: 'thinking', text: 'resume' }]);
  // Closed once the turn's result exists: nothing transient after it.
  runs[0].reporter.feed(ev('message_end', { message: assistant([text('late')]) })); await drain(); await new Promise(r => setTimeout(r, 5));
  assert.equal(posted.length, 3);
  // A transport without the progress route (standalone or legacy) offers none.
  const legacy = await worker({ progress: false, jobs: jobs.slice(1, 2) });
  assert.equal(legacy.runs.length, 1); assert.equal(legacy.runs[0].reporter, undefined); assert.equal(legacy.posted.length, 0);
});
