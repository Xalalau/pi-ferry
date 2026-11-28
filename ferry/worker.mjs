// One poll owner, one exclusive model turn, independent reads/controls while busy.
// Zones: Ferry admission, generation/lease and cancellation fencing.
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { credentialLike } from './local.mjs';
import { commandName, failure, maxTextBytes, menuPrefix, readOnlyView } from './views.mjs';

const opaque = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[^!-~]/.test(value);
const hexId = () => randomBytes(16).toString('hex');
function validJob(job) {
  return job && typeof job.id === 'string' && job.id.length === 32 && /^[0-9a-f]+$/.test(job.id) && opaque(job.lease) &&
    ['command', 'action', 'prompt'].includes(job.kind) && typeof job.text === 'string' && job.text.trim() &&
    job.text.isWellFormed() && Buffer.byteLength(job.text) <= maxTextBytes && !credentialLike(job.text);
}

export async function runWorker({ transport, pi, signal, interval = 500 }) {
  const client_id = hexId(), stopped = new AbortController();
  const live = AbortSignal.any([signal, stopped.signal]);
  const seen = new Set();
  const menu = new Map(['status', 'queue', 'help'].map(name => [menuPrefix + hexId(), name]));
  let generation, active, lost;
  const fail = () => { lost = true; stopped.abort(); };
  const publish = async (fence, result) => {
    live.throwIfAborted();
    const ack = await transport.result({ ...result, ...fence }, live);
    if (!opaque(ack?.message_id)) throw new Error('Missing publication receipt.');
  };
  try {
    while (!live.aborted) {
      const busy = !!active;
      const claim = await transport.claim({ client_id, busy }, live);
      live.throwIfAborted();
      if (!opaque(claim?.generation) || (generation && claim.generation !== generation) || !Number.isSafeInteger(claim.queue_count) || claim.queue_count < 0) throw new Error('Invalid or changed binding.');
      generation = claim.generation;
      const job = claim.job;
      if (job !== null) {
        if (!validJob(job) || seen.has(job.id) || seen.size >= 4096) throw new Error('Invalid or repeated claim.');
        seen.add(job.id); // Never forget and redispatch inside this activation, even under a new lease.
        const fence = { client_id, generation, id: job.id, lease: job.lease };
        const readOnlyClick = job.kind === 'action' && job.text.startsWith(menuPrefix);
        if (job.kind === 'command' || readOnlyClick) {
          const name = readOnlyClick ? menu.get(job.text) : commandName(job.text);
          let result = readOnlyView(name, menu, pi.state(), !!active, claim.queue_count);
          if (!readOnlyClick && (name === 'abort' || name === 'stop')) {
            // Waiting work is Ferry's lane; /stop clears it server-side. Never clear an SDK/global queue.
            const turn = active;
            let text = 'No active local turn to interrupt.';
            if (turn?.running) {
              turn.cancel.abort();
              await turn.done;
              text = turn.interrupted ? 'Local turn interrupted.' : 'Local turn settled; interruption not confirmed.';
            }
            const cleared = Number.isSafeInteger(claim.cleared_count) && claim.cleared_count >= 0 ? `Cleared waiting turns: ${claim.cleared_count}.` : 'Cleared count not reported by Ferry.';
            result = { text: `${text} ${name === 'abort' ? 'Waiting turns kept.' : cleared} Waiting at claim: ${claim.queue_count}.` };
          }
          await publish(fence, result ?? failure('Unsupported command or expired menu.'));
        } else {
          if (busy || active || pi.state() !== 'idle') throw new Error('Overlapping prompt claim refused.');
          const turn = { cancel: new AbortController(), running: true, interrupted: false };
          active = turn;
          turn.done = (async () => {
            let result;
            try { result = await pi.run(job.text, AbortSignal.any([live, turn.cancel.signal])); }
            catch { result = failure('Local model unavailable; turn was not retried.'); }
            turn.running = false;
            const { interrupted, ...publication } = result;
            turn.interrupted = turn.cancel.signal.aborted && interrupted === true;
            if (active === turn && !live.aborted) await publish(fence, publication);
          })().catch(fail).finally(() => { if (active === turn) active = undefined; });
        }
      }
      await delay(interval, undefined, { signal: live });
    }
  } catch (error) {
    if (!signal.aborted && !lost) throw error;
  } finally {
    stopped.abort();
    await active?.done;
  }
  if (lost) throw new Error('Publication outcome unknown.');
}
