// One poll owner, one exclusive model turn. Zones: Ferry admission, lease/cancellation fencing.
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { credentialLike } from './local.mjs';
import { failure, maxTextBytes } from './views.mjs';
import { createControls } from './controls.mjs';
import { manifest, mediaId } from './media.mjs';
import { createProgressReporter } from './live-progress.mjs';

const opaque = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[^!-~]/.test(value);
const hexId = () => randomBytes(16).toString('hex');
// Both shipped transports bound ordinary JSON requests to 5s. A serialized
// result cannot spend Ferry's entire 15s heartbeat window waiting for its ACK.
const orderedAckMs = 5000;
// Ferry retires a client 15 s after its last heartbeat. A running model turn rides out
// a shorter outage (busy polls never lease another turn) instead of being abandoned.
const heartbeatGraceMs = 11000, retryMs = 1000;
const log = (what, detail) => { try { console.error(`[pi-ferry] ${what}${detail ? `: ${detail}` : ''}`); } catch { /* never into Pi */ } };
function validJob(job, media) {
  return job && typeof job.id === 'string' && job.id.length === 32 && /^[0-9a-f]+$/.test(job.id) && (media ? mediaId(job.lease) : opaque(job.lease)) &&
    ['command', 'action', 'prompt'].includes(job.kind) && !Object.hasOwn(job,'file_ids') &&
    (!Object.hasOwn(job,'attachments') || (media && job.kind === 'prompt' && Array.isArray(job.attachments))) &&
    typeof job.text === 'string' && (job.text.trim() || (job.text === '' && job.attachments?.length)) &&
    job.text.isWellFormed() && Buffer.byteLength(job.text) <= maxTextBytes && !credentialLike(job.text);
}

export async function runWorker({ transport, pi, signal, interval = 500, respectSessionBusy = false, now = () => performance.now() }) {
  const client_id = hexId(), stopped = new AbortController();
  const live = AbortSignal.any([signal, stopped.signal]);
  const seen = new Set(), controls = createControls(pi);
  const offer = !live.aborted && pi.mode === 'live-pi' && pi.mediaVersion === 1 && typeof transport.attachment === 'function' &&
    typeof transport.attachmentCheck === 'function' && await (await import('./media-stage.mjs')).canStageMedia();
  let generation, media, active, control, lost, heartbeat = now(), shaky = false, restart = false;
  const fail = () => { lost = true; stopped.abort(); };
  const publish = async (fence, result, files, signal = live) => {
    signal.throwIfAborted();
    const ack = await transport.result({ ...result, ...fence }, signal, files);
    if (!(media ? mediaId(ack?.message_id) : opaque(ack?.message_id))) throw new Error('Missing publication receipt.');
  };
  // Commands and refused turns share the ordered reply slot, NOT the active
  // model-turn slot. While this result is in flight ordinary busy polls can
  // renew the lease and observe revocation without granting interrupt authority.
  function orderedReply(fence, build, release) {
    const op = control = { publishing: false };
    op.done = (async () => {
      const reply = await build(); live.throwIfAborted(); op.publishing = true;
      const start = performance.now(), timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(), orderedAckMs);
      const deadline = AbortSignal.any([live, timeout.signal]), expired = Promise.withResolvers();
      deadline.addEventListener('abort', expired.resolve, { once:true });
      const timely = () => {
        deadline.throwIfAborted();
        if (performance.now() - start >= orderedAckMs) throw Error('Late publication receipt.');
      };
      try {
        // A misbehaving transport may ignore abort or fulfill after its
        // deadline. Observe its one attempt, never let it unlock later work.
        const publication = publish(fence, reply, undefined, deadline).then(() => { timely(); return release?.(); });
        await Promise.race([publication, expired.promise]); timely();
      } finally { clearTimeout(timer); deadline.removeEventListener('abort', expired.resolve); }
    })().catch(fail).finally(() => { if (control === op) control = undefined; });
  }
  try {
    while (!live.aborted) {
      // A published Pi also has local/Web/Telegram writers. Do not claim their next turn as ours.
      const busy = !!(active || control) || (respectSessionBusy && pi.state() === 'busy');
      let claim;
      try { claim = await transport.claim({ client_id, busy, controls_version: 2 }, live, offer); }
      catch (error) {
        live.throwIfAborted();
        if (error?.refused === true || !(busy && active && now() - heartbeat < heartbeatGraceMs)) { log('Ferry poll failed', active ? 'outage outlasted the heartbeat window' : 'no turn running'); throw error; }
        // A lost busy response can only have leased a control; restart after this turn.
        if (!shaky) log('Ferry poll failed during a turn', 'retrying inside the heartbeat window');
        shaky = true; await delay(retryMs, undefined, { signal: live }); continue;
      }
      live.throwIfAborted(); heartbeat = now();
      if (!opaque(claim?.generation) || (generation && claim.generation !== generation) || !Number.isSafeInteger(claim.queue_count) || claim.queue_count < 0) throw new Error('Invalid or changed binding.');
      const negotiated = offer && claim.media_version === 1;
      if ((claim.media_version !== undefined && (!negotiated || !mediaId(claim.generation))) || (media !== undefined && negotiated !== media)) throw Error('Invalid or changed media capability.');
      media = negotiated; generation = claim.generation;
      const job = claim.job;
      if (job !== null) {
        if (!validJob(job,media) || seen.has(job.id) || seen.size >= 4096) throw new Error('Invalid or repeated claim.');
        const attachments = job.attachments === undefined ? undefined : Object.freeze(manifest(job.attachments));
        seen.add(job.id);
        const fence = { client_id, generation, id: job.id, lease: job.lease };
        const continuation = job.kind === 'command' && job.text === '/continue';
        // Fence local directory withdrawal from command admission (even while
        // draining the preceding ACK) through confirmed result publication.
        const command = job.kind === 'command' && !continuation;
        const releaseControl = command ? pi.holdControl?.() : undefined;
        const turn = active; // Capture at admission, not after an ACK or Web writer transition.
        if (control) {
          if (!command || !control.publishing) throw Error('Overlapping control claim refused.');
          const origin = controls.currentId();
          // aiQueueHead excludes a second *claimed* non-turn, not a second
          // HTTP response in flight. At most one successor is held here. V2
          // has no heartbeat-only request: recalling this held source could
          // let a further busy poll lease /stop and clear work on the server.
          // Pause claims only for the remainder of the exact bounded JSON ACK.
          await control.done; live.throwIfAborted();
          if (controls.currentId() !== origin) throw Error('Held control session changed.');
        }
        if (command) {
          // Long directory operations/manual compaction must not stop heartbeats. The
          // server serializes claimed commands; no other work may start behind this one.
          const interrupt = async () => {
            if (!turn || active !== turn || !turn.running || controls.currentId() !== turn.origin) return 'No active local turn to interrupt.';
            turn.cancel.abort(); await turn.done;
            return turn.interrupted ? 'Local turn interrupted.' : 'Local turn settled; interruption not confirmed.';
          };
          // Retain the full waiting count even when every item is marked Skip.
          const queued = claim.queue_count, ready = claim.queue_ready_count;
          if (ready !== undefined && (!Number.isSafeInteger(ready) || ready < 0 || ready > queued)) throw Error('Invalid runnable count.');
          orderedReply(fence, () => controls.command(job.text, { busy: !!turn, queued, ready, viewTickets: claim.view_tickets === true, mediaVersion:media ? 1 : undefined,
            queueSnapshot: job.text === '/queue' ? claim.queue_snapshot : undefined, cleared: claim.cleared_count, signal: live, interrupt }), releaseControl);
        } else {
          if (busy || active) throw Error('Overlapping prompt claim refused.');
          const state = pi.state();
          const prompt = job.kind === 'action' ? controls.followUp(job.text) : continuation ? 'continue' : job.text;
          if (state !== 'idle' || (!prompt && !job.attachments?.length)) {
            orderedReply(fence, () => failure(state === 'detached' ? 'No selected session. Use /sessions or /new.' : 'Session unavailable or follow-up expired.'));
          } else {
            controls.beforeTurn();
            const turn = { cancel: new AbortController(), running: true, interrupted: false, origin: controls.currentId() };
            active = turn;
            turn.done = (async () => {
              let result;
              const signal = AbortSignal.any([live, turn.cancel.signal]);
              // A control, resolved button or legacy claim is not an artifact grant.
              let nextFile = 0, completed = 0, checking = false, denied = false;
              const current = () => !denied && media === true && generation === fence.generation && active === turn && turn.running &&
                !signal.aborted && turn.origin === controls.currentId();
              const mediaJob = media && job.kind === 'prompt' ? { attachments, current, read:(file_id,size,opSignal) => {
                const expected = attachments?.[nextFile];
                if (!current() || completed !== nextFile || !expected || expected.id !== file_id || expected.size !== size) throw Error('File outside current claim.');
                nextFile++;
                const request = AbortSignal.any([signal,opSignal]);
                return transport.attachment({ ...fence,file_id },size,request).then(bytes => {
                  if (request.aborted || !current() || !Buffer.isBuffer(bytes) || bytes.length !== size) throw Error('Incomplete file.');
                  completed++; return bytes;
                });
              }, authorize:async opSignal => {
                if (!current() || checking || completed !== (attachments?.length ?? 0)) throw Error('Incomplete media admission.');
                checking = true;
                try {
                  const request = AbortSignal.any([signal,opSignal]); request.throwIfAborted();
                  if (await transport.attachmentCheck(fence,request) !== true || request.aborted || !current()) throw Error();
                  return true;
                } catch { denied = true; throw Error('Media admission not confirmed.'); }
                finally { checking = false; }
              } } : undefined;
              // Display-only live progress for this model turn, bound to its exact claim
              // fence and abort signal. Commands and refused turns never get one.
              let progress;
              const reporter = () => progress = typeof transport.progress === 'function'
                ? createProgressReporter({ signal, send: (data, sig) => transport.progress({ ...fence, ...data }, sig) }) : undefined;
              try {
                // Only a claimed action can redeem a local template review. String
                // prompts (including model-authored buttons) are never reinterpreted.
                if (job.kind === 'action' && typeof prompt !== 'string') result = await pi.runTemplate(prompt, signal, reporter());
                else {
                  const input = controls.turnText(prompt);
                  result = Buffer.byteLength(input) <= maxTextBytes ? await pi.run(input, signal, mediaJob, reporter()) : failure('Turn exceeds the input limit.');
                }
              }
              catch { result = failure(respectSessionBusy ? 'Pi turn outcome not confirmed. Check Pi before sending again; nothing was retried.' : 'Local model unavailable; turn was not retried.'); }
              finally { progress?.close(); } // Nothing transient may follow the result.
              turn.running = false;
              turn.interrupted = turn.cancel.signal.aborted && result.interrupted === true;
              if (active === turn && !live.aborted) {
                if (turn.origin !== controls.currentId()) await publish(fence,failure('Session changed; answer withheld.'));
                else if (result.files && (!mediaJob || result.error || turn.cancel.signal.aborted)) await publish(fence,failure('File result withheld.'));
                else {
                  // Ferry acknowledges an identical publication again without a duplicate,
                  // so a lost or failed result POST is resent unchanged inside the window.
                  const {files,...reply} = result, body = controls.finalMenu(reply,turn.origin);
                  for (let tries = 1; ; tries++) {
                    try { await publish(fence,body,files); break; }
                    catch (error) {
                      live.throwIfAborted();
                      if (error?.refused === true || now() - heartbeat >= heartbeatGraceMs || tries >= 4) { log('Ferry result not confirmed', `${tries} attempts, ${error?.refused === true ? 'refused by Ferry' : `no answer, ${Math.round((now() - heartbeat) / 1000)} s since the last heartbeat`}`); throw error; }
                      await delay(retryMs, undefined, { signal: live });
                    }
                  }
                }
                // After a shaky turn start a fresh activation, so a control leased by a lost
                // poll response ends as unknown instead of blocking later controls.
                if (shaky) { log('Ferry activation restarted', 'a poll failed during the last turn'); restart = true; stopped.abort(); }
              }
            })().catch(fail).finally(() => { if (active === turn) active = undefined; });
          }
        }
      }
      await delay(interval, undefined, { signal: live });
    }
  } catch (error) {
    if (!signal.aborted && !lost && !restart) throw error;
  } finally {
    stopped.abort();
    await Promise.all([active?.done, control?.done]);
  }
  if (lost && !signal.aborted) throw new Error('Publication outcome unknown.');
}
