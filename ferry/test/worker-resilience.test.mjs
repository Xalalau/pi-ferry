// A running model turn survives a short Ferry outage; nothing is replayed or refused
// answers retried. No model, network or profile: a scripted transport and clock.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runWorker } from '../worker.mjs';

const id = n => n.toString(16).padStart(32, '0');
const lost = () => Object.assign(Error('Ferry request failed.'), { refused: false });
const refused = () => Object.assign(Error('Ferry request failed.'), { refused: true });
async function within(p, ms = 4000) {
  const t = new AbortController();
  try { return await Promise.race([p, delay(ms, null, { signal: t.signal }).then(() => assert.fail('timed out'))]); } finally { t.abort(); }
}
function fixture({ claimFailures = [], resultFailures = [], turnMs = 60 } = {}) {
  const stop = new AbortController(), log = [], clock = { t: 0 };
  const job = { id: id(1), lease: id(2), kind: 'prompt', text: 'Answer slowly' };
  let leased = false, runs = 0;
  const pi = { state: () => 'idle', info: () => ({ id: 'session-a' }), mode: 'live-pi',
    async run(text, signal) { runs++; log.push('run'); await delay(turnMs, null, { signal }); return { text: 'Done.' }; } };
  const transport = {
    async claim({ busy }) {
      clock.t += 500;
      const failure = claimFailures.find(f => f.at === log.filter(e => e.startsWith('claim')).length);
      log.push(`claim${busy ? ':busy' : ''}`);
      if (failure) { clock.t += failure.ms ?? 0; throw failure.error(); }
      const lease = !leased && !busy; if (lease) leased = true;
      return { generation: id(9), queue_count: 0, job: lease ? job : null };
    },
    async result(body) {
      const n = log.filter(e => e.startsWith('result')).length; log.push('result');
      const failure = resultFailures[n]; if (failure) throw failure();
      assert.deepEqual({ id: body.id, lease: body.lease, text: body.text }, { id: job.id, lease: job.lease, text: 'Done.' });
      return { message_id: id(3) };
    },
  };
  const done = runWorker({ pi, transport, signal: stop.signal, interval: 1, respectSessionBusy: true, now: () => clock.t });
  return { stop, log, done, get runs() { return runs; } };
}

test('a lost busy poll during a turn is retried; the answer is published once and the activation then restarts', async () => {
  const f = fixture({ claimFailures: [{ at: 3, error: lost }, { at: 4, error: lost }], turnMs: 2500 });
  await within(f.done, 8000); // ended by itself after the shaky turn, without an error
  assert.equal(f.runs, 1); assert.equal(f.log.filter(e => e === 'result').length, 1);
  assert.ok(f.log.indexOf('result') > f.log.lastIndexOf('claim:busy') - 50);
});

test('an outage longer than the heartbeat window, a refused poll, or a lost idle poll still ends the activation', async () => {
  const long = fixture({ claimFailures: [{ at: 3, error: lost, ms: 12000 }], turnMs: 3000 });
  await assert.rejects(within(long.done, 8000), /Ferry request failed/);
  const stale = fixture({ claimFailures: [{ at: 3, error: refused }], turnMs: 3000 });
  await assert.rejects(within(stale.done, 8000), /Ferry request failed/);
  assert.equal(stale.log.filter(e => e.startsWith('claim')).length, 4, 'a refusal is never retried');
  const idle = fixture({ claimFailures: [{ at: 0, error: lost }] });
  await assert.rejects(within(idle.done), /Ferry request failed/); assert.equal(idle.runs, 0);
});

test('a result POST that got no answer is resent unchanged; a refused one is not', async () => {
  const f = fixture({ resultFailures: [lost, lost] });
  await delay(2600); f.stop.abort(); await within(f.done);
  assert.deepEqual(f.log.filter(e => e === 'result').length, 3); assert.equal(f.runs, 1);
  const r = fixture({ resultFailures: [refused] });
  await assert.rejects(within(r.done), /Publication outcome unknown/);
  assert.equal(r.log.filter(e => e === 'result').length, 1);
});
