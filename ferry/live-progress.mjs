// Transient live progress for one claimed model turn: thinking, visible text and
// tool activity, sent to Ferry as full replacement snapshots. Best effort and never
// part of the turn's result or its correctness checks. Zones: Ferry transport.
import { credentialLike } from './local.mjs';

const KiB = 1024;
export const progressLimits = Object.freeze({ blocks: 64, name: 128, thinking: 16 * KiB, text: 32 * KiB, input: 4 * KiB,
  output: 8 * KiB, total: 240 * KiB, body: 480 * KiB, interval: 250, flush: 1000 });
const credentials = /ferry_int_[A-Za-z0-9_-]{43}/g;
const bytes = s => Buffer.byteLength(s);

// Well-formed and credential-free BEFORE any cut, so a cut can never expose one.
function clean(value) {
  let s = typeof value === 'string' ? value.toWellFormed() : '';
  while (credentialLike(s)) s = s.replace(credentials, '[redacted]');
  return s;
}
// UTF-8 safe byte cuts: never split a code point.
function head(s, max) {
  if (bytes(s) <= max) return s;
  const b = Buffer.from(s); let end = Math.max(0, max);
  while (end > 0 && (b[end] & 0xc0) === 0x80) end--;
  return b.subarray(0, end).toString();
}
function tail(s, max) {
  if (bytes(s) <= max) return s;
  const b = Buffer.from(s); let start = b.length - Math.max(0, max);
  while (start < b.length && (b[start] & 0xc0) === 0x80) start++;
  return b.subarray(start).toString();
}
const ellipsis = '…', latest = (s, max) => bytes(s) <= max ? s : ellipsis + tail(s, max - bytes(ellipsis));
const leading = (s, max) => bytes(s) <= max ? s : head(s, max - bytes(ellipsis)) + ellipsis;
const marker = n => `… [truncated ${n} bytes]`;
function output(s, max) {
  const size = bytes(s);
  if (size <= max) return s;
  const kept = head(s, max);
  return `${kept}\n${marker(size - bytes(kept))}`;
}

const field = v => typeof v === 'string' ? v : '';
// Pi's formatReadLineRange: numbers or numeric strings, omitted when malformed.
function lineRange(offset, limit) {
  const n = v => { if (typeof v === 'string' && v.trim() !== '') v = Number(v); return typeof v === 'number' && Number.isFinite(v) ? v : undefined; };
  if (offset == null && limit == null) return '';
  const start = offset == null ? 1 : n(offset);
  if (start === undefined) return '';
  if (limit == null) return `:${start}`;
  const count = n(limit);
  if (count === undefined) return '';
  const end = start + count - 1;
  return `:${start}${end ? `-${end}` : ''}`;
}
// What Pi itself shows for a call: the main field of built-in tools, else compact JSON.
export function toolInput(name, args) {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  switch (name) {
    case 'bash': return field(a.command);
    case 'read': return field(a.file_path ?? a.path) + lineRange(a.offset, a.limit);
    case 'write': case 'edit': return field(a.file_path ?? a.path);
    case 'ls': return field(a.path) || '.';
    case 'find': return `${field(a.pattern)} in ${field(a.path) || '.'}`;
    case 'grep': return `/${field(a.pattern)}/ in ${field(a.path) || '.'}${field(a.glob) ? ` (${a.glob})` : ''}`;
    default: try { return JSON.stringify(args ?? {}) ?? ''; } catch { return ''; }
  }
}
// Text parts of a tool result, images as a placeholder; never raw image data.
function resultText(result) {
  const content = Array.isArray(result) ? result : result?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  return content.map(p => p?.type === 'text' ? field(p.text) : p?.type === 'image' ? '[image]' : '').filter(Boolean).join('\n');
}
function toolName(value) {
  const s = head(clean(value).replace(/\p{Cc}/gu, ''), progressLimits.name);
  return s || 'tool';
}

// One block per assistant content block, in order across the turn's assistant
// messages; tool blocks keyed by call id carry execution status and output.
function snapshot(messages, tools) {
  const blocks = [], outputs = new Map();
  for (const { content, stopReason } of messages) {
    for (const b of Array.isArray(content) ? content : []) {
      if (b?.type === 'thinking') {
        const text = b.redacted === true ? '' : clean(b.thinking);
        if (text.trim()) blocks.push({ type: 'thinking', text: latest(text, progressLimits.thinking) });
      } else if (b?.type === 'text') {
        const text = clean(b.text);
        if (text) blocks.push({ type: 'text', text: latest(text, progressLimits.text) });
      } else if (b?.type === 'toolCall') {
        const run = typeof b.id === 'string' ? tools.get(b.id) : undefined;
        const block = { type: 'tool', name: toolName(b.name), input: leading(clean(toolInput(b.name, run?.args ?? b.arguments)), progressLimits.input) };
        const text = run && run.result !== undefined ? resultText(run.result) : undefined;
        if (text !== undefined) {
          const full = clean(text);
          block.output = output(full, progressLimits.output); outputs.set(block, bytes(full));
        }
        block.status = run?.status ?? (['aborted', 'error'].includes(stopReason) ? 'error' : 'running');
        blocks.push(block);
      }
    }
  }
  return fit(blocks, outputs);
}
const strings = b => bytes(b.text ?? '') + bytes(b.name ?? '') + bytes(b.input ?? '') + bytes(b.output ?? '');
function fit(blocks, outputs) {
  if (blocks.length > progressLimits.blocks) blocks.splice(0, blocks.length - progressLimits.blocks);
  let total = blocks.reduce((n, b) => n + strings(b), 0);
  // Over budget: shrink the oldest tool outputs first, then drop the oldest blocks.
  for (const b of blocks) {
    if (total <= progressLimits.total) break;
    if (b.output === undefined) continue;
    const before = strings(b); b.output = marker(outputs.get(b)); total += strings(b) - before;
  }
  while (blocks.length > 1 && total > progressLimits.total) total -= strings(blocks.shift());
  // JSON escaping can expand control characters; keep the request body bounded too.
  const sizes = blocks.map(b => bytes(JSON.stringify(b)));
  let json = sizes.reduce((n, s) => n + s + 1, 1);
  while (blocks.length > 1 && json > progressLimits.body) { json -= sizes.shift() + 1; blocks.shift(); }
  return blocks;
}

// At most one request in flight, coalesced to the latest snapshot, request starts
// at least `interval` apart, no retries. The first failure stops this reporter.
export function createProgressReporter({ send, signal, interval = progressLimits.interval, now = () => performance.now(),
  setTimer = setTimeout, clearTimer = clearTimeout }) {
  const messages = [], tools = new Map(), waiters = new Set();
  let open, dirty = false, stopped = false, sequence = 0, lastStart = -Infinity, timer, inflight, lastSent;
  const idle = () => stopped || (!dirty && !inflight && timer === undefined);
  const settle = () => { if (idle()) for (const done of [...waiters]) done(); };
  function stop() {
    if (stopped) return;
    stopped = true;
    if (timer !== undefined) { clearTimer(timer); timer = undefined; }
    inflight?.abort(); inflight = undefined;
    signal?.removeEventListener('abort', stop);
    settle();
  }
  if (signal?.aborted) stopped = true;
  else signal?.addEventListener('abort', stop, { once: true });
  function schedule() {
    if (stopped || inflight || timer !== undefined || !dirty) return;
    // Always deferred: snapshots are built in a timer, never inside Pi's listener.
    // Short and always cleared on close, so it may keep the loop alive meanwhile.
    timer = setTimer(pump, Math.max(0, lastStart + interval - now()));
  }
  function pump() {
    timer = undefined;
    if (stopped || inflight || !dirty) return settle();
    dirty = false;
    let blocks, json;
    try { blocks = snapshot(messages, tools); json = JSON.stringify(blocks); } catch { return stop(); }
    if (json === lastSent) return settle();
    const n = ++sequence, controller = new AbortController();
    inflight = controller; lastStart = now();
    const request = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    Promise.resolve().then(() => send({ sequence: n, blocks }, request)).then(reply => {
      if (inflight !== controller) return;
      if (reply?.sequence !== n) throw Error('Unconfirmed progress.');
      inflight = undefined; lastSent = json;
      if (dirty) schedule(); else settle();
    }).catch(() => { if (inflight === controller) inflight = undefined; stop(); });
  }
  const assistant = m => m?.role === 'assistant';
  return Object.freeze({
    // Pi events already validated by the turn observer. Never throws.
    feed(event) {
      try {
        if (stopped) return;
        const m = event?.message;
        switch (event?.type) {
          case 'message_start': if (!assistant(m)) return; open = { content: m.content, stopReason: undefined }; messages.push(open); break;
          case 'message_update':
            if (!assistant(m)) return;
            if (!open) messages.push(open = { content: m.content });
            open.content = m.content;
            break;
          case 'message_end':
            if (assistant(m)) {
              if (!open) messages.push(open = { content: m.content });
              open.content = m.content; open.stopReason = m.stopReason; open = undefined;
            } else if (m?.role === 'toolResult' && typeof m.toolCallId === 'string') {
              const run = tools.get(m.toolCallId) ?? {};
              tools.set(m.toolCallId, { ...run, result: m.content, status: m.isError === true ? 'error' : 'done' });
            } else return;
            break;
          case 'tool_execution_start':
          case 'tool_execution_update':
          case 'tool_execution_end': {
            if (event.parentToolCallId || typeof event.toolCallId !== 'string') return; // Top-level calls only.
            const run = tools.get(event.toolCallId) ?? { status: 'running' };
            if (event.type === 'tool_execution_start') tools.set(event.toolCallId, { ...run, args: event.args, status: 'running' });
            else if (event.type === 'tool_execution_update') tools.set(event.toolCallId, { ...run, result: event.partialResult });
            else tools.set(event.toolCallId, { ...run, result: event.result, status: event.isError === true ? 'error' : 'done' });
            break;
          }
          default: return;
        }
        dirty = true; schedule();
      } catch { /* Progress is optional; Pi's event loop is not. */ }
    },
    // Wait (bounded) until the latest snapshot is confirmed, the reporter stops, or time runs out.
    flush(ms = progressLimits.flush) {
      if (idle()) return Promise.resolve();
      return new Promise(resolve => {
        const t = setTimer(() => done(), ms);
        const done = () => { waiters.delete(done); clearTimer(t); resolve(); };
        waiters.add(done);
      });
    },
    close: stop,
  });
}
