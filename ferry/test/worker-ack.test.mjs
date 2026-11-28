// A Ferry result can commit before its HTTP response. No model, network or profiles.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runWorker } from '../worker.mjs';

const id = n => n.toString(16).padStart(32, '0');
async function bounded(p, ms = 1000) {
  const timer = new AbortController();
  try { return await Promise.race([p, delay(ms, null, { signal:timer.signal }).then(() => assert.fail('checkpoint timed out'))]); }
  finally { timer.abort(); }
}
function fixture({ rejected = false } = {}) {
  const stop = new AbortController(), ack = Promise.withResolvers(), polling = Promise.withResolvers(), held = Promise.withResolvers();
  const calls = [], writes = [], publications = [], holds = new Set(); let phase = 'first', busyPolls = 0;
  const first = { id:id(1), lease:id(11), kind:rejected ? 'prompt' : 'command', text:rejected ? 'do not run' : '/status' };
  const second = { id:id(2), lease:id(12), kind:'command', text:'/name After ACK' };
  const pi = { selected:rejected ? null : 'session-a', state() { return this.selected ? 'idle' : 'detached'; },
    info() { return { id:this.selected, name:'A' }; }, run:assert.fail, rename:async name => { writes.push(name); },
    holdControl() { const h = {}; holds.add(h); if (phase === 'leased') held.resolve(); return () => holds.delete(h); } };
  const done = runWorker({ pi, signal:stop.signal, interval:2, transport:{
    async claim({ busy }) {
      calls.push(busy); let job = null;
      if (phase === 'first') { phase = 'awaiting-result'; job = first; }
      else if (phase === 'committed') {
        // No queue yet, so these are genuine busy heartbeats. Go can admit
        // and lease the next control as soon as the first transaction commits.
        assert.equal(busy, true); if (++busyPolls >= 3) polling.resolve();
      } else if (phase === 'queued') { assert.equal(busy, true); phase = 'leased'; job = second; }
      else if (phase === 'leased' && !writes.length) {
        // If the held source was recalled, another busy poll could now CLAIM
        // (and apply the server-side part of) /stop. No such request is safe.
        assert.fail('polled again with an unacknowledged predecessor and a held control');
      }
      return { generation:id(10), job, queue_count:0 };
    },
    async result(body, signal) {
      publications.push({ id:body.id, text:body.text, error:body.error, signal });
      if (body.id === first.id) { phase = 'committed'; return ack.promise; }
      assert.equal(body.id, second.id); phase = 'finished'; return { message_id:id(22) };
    },
  }});
  void done.catch(() => {});
  const until = p => bounded(Promise.race([p, done.then(() => assert.fail('worker stopped early'))]));
  return { stop, done, ack, calls, writes, holds, publications, pi, async admitSecond() {
    await until(polling.promise); phase = 'queued'; await until(held.promise);
    const n = calls.length; await delay(16); assert.equal(calls.length, n);
    assert.deepEqual(writes, []); assert.deepEqual(publications.map(x => x.id), [first.id]);
  }, async published() {
    for (let i = 0; i < 100 && publications.length === 1; i++) await delay(2);
    assert.deepEqual(publications.map(x => x.id), [first.id, second.id]);
  } };
}

test('busy heartbeats continue through a delayed control ACK; exactly one leased successor waits and no third claim is requested', async () => {
  const f = fixture();
  try {
    await f.admitSecond(); assert.equal(f.holds.size, 2);
    f.ack.resolve({ message_id:id(21) }); await f.published();
    assert.deepEqual(f.writes, ['After ACK']); assert.equal(f.holds.size, 0);
  } finally { f.ack.resolve({message_id:id(21)}); f.stop.abort(); await f.done; }
});

test('unavailable-session refusal publishes once without inference or stopping busy polls', async () => {
  const f = fixture({ rejected:true });
  try {
    await f.admitSecond(); assert.equal(f.publications[0].error,true); assert.match(f.publications[0].text,/No selected session/);
    f.ack.resolve({ message_id:id(21) }); await f.published();
    assert.deepEqual(f.writes, []); assert.match(f.publications[1].text,/No selected session/);
  } finally { f.ack.resolve({message_id:id(21)}); f.stop.abort(); await f.done; }
});

test('missing prior ACK fences the held control; session replacement cannot borrow a successful old ACK', async () => {
  for (const fault of ['reject', 'malformed', 'replacement']) {
    const f = fixture();
    try {
      await f.admitSecond();
      if (fault === 'reject') f.ack.reject(Error('lost result ACK'));
      else { if (fault === 'replacement') f.pi.selected = 'session-b'; f.ack.resolve(fault === 'malformed' ? {} : { message_id:id(21) }); }
      await bounded(assert.rejects(f.done, fault === 'replacement' ? /held control/i : /unknown/i));
      assert.deepEqual(f.writes, []); assert.equal(f.publications.length, 1);
    } finally { f.stop.abort(); f.ack.resolve({message_id:id(21)}); await f.done.catch(() => {}); }
  }
});

test('unresponsive ordered publication is fenced inside the 15s freshness window; late ACK does not dispatch or replay', {timeout:8000}, async () => {
  const f = fixture();
  try {
    await f.admitSecond(); await bounded(assert.rejects(f.done, /unknown/i), 7000);
    assert.equal(f.publications[0].signal.aborted, true);
    f.ack.resolve({ message_id:id(21) }); await delay(4);
    assert.deepEqual(f.writes, []); assert.equal(f.publications.length, 1);
  } finally { f.stop.abort(); f.ack.resolve({message_id:id(21)}); await f.done.catch(() => {}); }
});
