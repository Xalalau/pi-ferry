// One poll owner, one exclusive model turn. Zones: Ferry admission, lease/cancellation fencing.
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { credentialLike } from './local.mjs';
import { failure, maxTextBytes } from './views.mjs';
import { createControls } from './controls.mjs';

const opaque = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[^!-~]/.test(value);
const hexId = () => randomBytes(16).toString('hex');
function validJob(job) {
  return job && typeof job.id === 'string' && job.id.length === 32 && /^[0-9a-f]+$/.test(job.id) && opaque(job.lease) &&
    ['command', 'action', 'prompt'].includes(job.kind) && typeof job.text === 'string' && job.text.trim() &&
    job.text.isWellFormed() && Buffer.byteLength(job.text) <= maxTextBytes && !credentialLike(job.text);
}

export async function runWorker({ transport, pi, signal, interval = 500, respectSessionBusy = false }) {
  const client_id = hexId(), stopped = new AbortController();
  const live = AbortSignal.any([signal, stopped.signal]);
  const seen = new Set(), controls = createControls(pi);
  let generation, active, control, lost;
  const fail = () => { lost = true; stopped.abort(); };
  const publish = async (fence, result) => {
    live.throwIfAborted();
    const ack = await transport.result({ ...result, ...fence }, live);
    if (!opaque(ack?.message_id)) throw new Error('Missing publication receipt.');
  };
  try {
    while (!live.aborted) {
      // A published Pi also has local/Web/Telegram writers. Do not claim their next turn as ours.
      const busy = !!(active || control) || (respectSessionBusy && pi.state() === 'busy');
      const claim = await transport.claim({ client_id, busy, controls_version: 2 }, live);
      live.throwIfAborted();
      if (!opaque(claim?.generation) || (generation && claim.generation !== generation) || !Number.isSafeInteger(claim.queue_count) || claim.queue_count < 0) throw new Error('Invalid or changed binding.');
      generation = claim.generation;
      const job = claim.job;
      if (job !== null) {
        if (!validJob(job) || seen.has(job.id) || seen.size >= 4096) throw new Error('Invalid or repeated claim.');
        seen.add(job.id);
        const fence = { client_id, generation, id: job.id, lease: job.lease };
        const continuation = job.kind === 'command' && job.text === '/continue';
        if (control) {
          // A result may have committed on Ferry while its ACK is still in flight. Drain
          // that exact publication, never dispatch the new claim on an unknown outcome.
          if (!control.publishing) throw Error('Overlapping control claim refused.');
          await control.done; live.throwIfAborted();
        }
        if (job.kind === 'command' && !continuation) {
          // Long directory operations/manual compaction must not stop heartbeats. The
          // server serializes claimed commands; no other work may start behind this one.
          const turn = active;
          const interrupt = async () => {
            if (!turn || active !== turn || !turn.running || controls.currentId() !== turn.origin) return 'No active local turn to interrupt.';
            turn.cancel.abort(); await turn.done;
            return turn.interrupted ? 'Local turn interrupted.' : 'Local turn settled; interruption not confirmed.';
          };
          const op = control = { publishing: false };
          // /next may interrupt only for executable work, not a skipped receipt.
          const queued = job.text === '/next' && claim.queue_ready_count !== undefined ? claim.queue_ready_count : claim.queue_count;
          if (!Number.isSafeInteger(queued) || queued < 0 || queued > claim.queue_count) throw Error('Invalid waiting count.');
          op.done = controls.command(job.text, { busy: !!turn, queued, queueSnapshot: job.text === '/queue' ? claim.queue_snapshot : undefined, cleared: claim.cleared_count, signal: live, interrupt })
            .then(result => { op.publishing = true; return publish(fence, result); }).catch(fail).finally(() => { if (control === op) control = undefined; });
        } else {
          if (busy || active) throw Error('Overlapping prompt claim refused.');
          const state = pi.state();
          const prompt = job.kind === 'action' ? controls.followUp(job.text) : continuation ? 'continue' : job.text;
          if (state !== 'idle' || !prompt) {
            await publish(fence, failure(state === 'detached' ? 'No selected session. Use /sessions or /new.' : 'Session unavailable or follow-up expired.'));
          } else {
            controls.beforeTurn();
            const turn = { cancel: new AbortController(), running: true, interrupted: false, origin: controls.currentId() };
            active = turn;
            turn.done = (async () => {
              let result;
              const input = controls.turnText(prompt);
              try { result = Buffer.byteLength(input) <= maxTextBytes ? await pi.run(input, AbortSignal.any([live, turn.cancel.signal])) : failure('Turn exceeds the input limit.'); }
              catch { result = failure(respectSessionBusy ? 'Pi turn outcome not confirmed. Check Pi before sending again; nothing was retried.' : 'Local model unavailable; turn was not retried.'); }
              turn.running = false;
              turn.interrupted = turn.cancel.signal.aborted && result.interrupted === true;
              if (active === turn && !live.aborted) await publish(fence, turn.origin === controls.currentId() ? controls.finalMenu(result, turn.origin) : failure('Session changed; answer withheld.'));
            })().catch(fail).finally(() => { if (active === turn) active = undefined; });
          }
        }
      }
      await delay(interval, undefined, { signal: live });
    }
  } catch (error) {
    if (!signal.aborted && !lost) throw error;
  } finally {
    stopped.abort();
    await Promise.all([active?.done, control?.done]);
  }
  if (lost && !signal.aborted) throw new Error('Publication outcome unknown.');
}
