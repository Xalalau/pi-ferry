// Explicit, authentic Pi Web mode: the published session retains its REAL tools,
// extensions, context and configured provider. This is not the tool-free connector.
import { isAbsolute, resolve } from 'node:path';
import { SESSION_ID } from '../host/core.mjs';
import { configureTemplateSharing } from './live-templates.mjs';
import { filterSessionGroup } from '../host/navigation.mjs';
import { credentialLike } from './local.mjs';
import { maxTextBytes } from './views.mjs';
import { stageMedia, TranscriptionUnavailable } from './media-stage.mjs';
import { createFerryVoiceSession } from './voice.mjs';

const compactLocalNotice = 'Ferry did not start compaction. When this session is idle, open it in Pi Web and run Pi’s native /compact locally.';
const refuse = () => { throw Error('Live Pi operation unavailable or no longer authorized.'); };
const check = value => { if (!value) refuse(); };
const safeId = s => typeof s === 'string' && SESSION_ID.test(s) && !/\s/.test(s) && !credentialLike(s);
const modelId = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9.:/_-]{0,127}$/.test(s) && !/\s|:\/\//.test(s) && !credentialLike(s);
const safeName = s => typeof s === 'string' && s.trim() && s.isWellFormed() && Buffer.byteLength(s) <= 80 &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s) && !credentialLike(s);
const levels = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const nameOf = s => { const name = s.inner.sessionName; return safeName(name) ? name : 'Published session'; };

// Stop waiting on revocation even if an SDK hook / host factory never returns.
// The losing promise remains observed. Never abort or dispose the shared Pi.
function interruptible(task, signal) {
  return new Promise((ok, fail) => {
    const lost = () => fail(Error('Live Pi authority ended.'));
    signal.addEventListener('abort', lost, { once: true });
    if (signal.aborted) lost();
    task.then(ok, fail).finally(() => signal.removeEventListener('abort', lost));
  });
}

// Stock ports are bound in the owning Web process: findLive is exact-ID hH,
// createRegular(cwd) is webSessionPorts.createRegular('ferry', cwd). No list,
// resolver, opener, SDK constructor, ambient config or transport is accepted.
export function createLivePiSession({ findLive, createRegular, refreshIndex, archiveState, setArchived, keepAlive, workspace, runTurn }) {
  check([findLive, createRegular, refreshIndex, archiveState, setArchived, runTurn].every(f => typeof f === 'function') &&
    (keepAlive === undefined || typeof keepAlive === 'function') && typeof workspace === 'string' && isAbsolute(workspace) && resolve(workspace) === workspace);
  const entries = new Map(), byWrapper = new WeakMap(), retired = new Set(), pendingControls = new Set();
  const reviewGuards = new WeakMap(); // Fresh cancellation signal per reviewed run, never keyed by prompt text.
  let selected, release, operation, selectionEpoch = 0, closed = false, initial = true;

  function regular(w, id, inner, sm) {
    // Look up only the candidate ID. Test identities BEFORE getters which on
    // stock Web delegate into the (possibly replacement) SDK session.
    if (findLive(id) !== w || w.inner !== inner || inner.sessionManager !== sm || w.isAlive() !== true ||
        w.isChatOnly() !== false || w.hasSuppressedCompletionNotifications() !== false ||
        w.sideChat === true || w.cwd !== workspace || sm.getCwd() !== workspace ||
        w.sessionId !== id || inner.sessionId !== id || sm.getSessionId() !== id) return false;
    const h = sm.getHeader();
    return h?.type === 'session' && h.id === id && h.cwd === workspace && h.parentSession === undefined && sm.isPersisted() === true;
  }
  function capture(w) {
    const id = w?.sessionId;
    check(!closed && safeId(id) && !entries.has(id) && !retired.has(id) && !byWrapper.has(w) && findLive(id) === w);
    const inner = w.inner, sm = inner.sessionManager;
    check(regular(w, id, inner, sm));
    const file = w.sessionFile;
    check(typeof file === 'string' && isAbsolute(file) && inner.sessionFile === file && sm.getSessionFile() === file);
    return { id, w, inner, sm, file, stale: false, voice: createFerryVoiceSession(sm) };
  }
  function intact(s) {
    if (!s || closed || s.stale || retired.has(s.id)) return false;
    try {
      if (regular(s.w, s.id, s.inner, s.sm) && s.w.sessionFile === s.file && s.inner.sessionFile === s.file && s.sm.getSessionFile() === s.file) return true;
    } catch { /* Uncertain liveness cannot re-arm this grant. */ }
    s.stale = true; s.voice.close();
    return false;
  }
  function exact(s) {
    if (intact(s)) return true;
    if (operation?.refs.has(s)) operation.cancel.abort();
    return false;
  }
  const granted = s => !!s && entries.get(s.id) === s && exact(s);
  function store(s) {
    check(!closed && !entries.has(s.id) && !retired.has(s.id) && !byWrapper.has(s.w) && entries.size + retired.size < 1024 && exact(s));
    entries.set(s.id, s); byWrapper.set(s.w, s);
  }
  function publish(w) {
    check(!closed);
    const prior = byWrapper.get(w);
    if (prior) { check(granted(prior)); return prior.id; }
    const s = capture(w); store(s); return s.id;
  }
  function bind(s) {
    if (s === selected) return;
    const previous = release;
    const lease = s && keepAlive?.(s.w, () => selected === s && granted(s));
    check(lease === undefined || typeof lease === 'function');
    selected = s; selectionEpoch++; release = lease; initial = false; previous?.();
  }
  function publication(w) {
    const s = byWrapper.get(w);
    if (closed || !w) return 'not shared';
    if (retired.has(s ? s.id : w.sessionId)) return 'retired';
    if (!s) return entries.has(w.sessionId) ? 'stale' : 'not shared';
    return !intact(s) ? 'stale' : s === selected ? 'selected' : 'shared';
  }
  function withdrawal(w) {
    const status = publication(w);
    // Only Ferry can serialize detachment against its queue. No queue sample,
    // Web idle snapshot or confirmation in Pi confers authority to do that.
    if (status !== 'shared') return status;
    const s = byWrapper.get(w);
    if (pendingControls.size || operation?.navigating || operation?.refs.has(s) || !idle(s, true)) return 'busy';
    return 'available';
  }
  function unpublish(w) {
    const status = withdrawal(w);
    if (status !== 'available') return status;
    const s = byWrapper.get(w);
    // Numbered snapshots and opaque chooser tickets bind an ID, not a grant
    // generation. Retire both ID and wrapper until this worker is replaced.
    s.templates = undefined;
    entries.delete(s.id); retired.add(s.id); s.voice.close();
    return 'withdrawn';
  }
  // A command can be resolving a picker before it has acquired an adapter
  // operation, or publishing its receipt after navigation has finished.
  function holdControl() {
    const hold = {};
    pendingControls.add(hold);
    return () => pendingControls.delete(hold);
  }
  function attachPublished(w) {
    const s = byWrapper.get(w);
    check(!closed && initial && !operation && !selected && granted(s));
    bind(s); return s.id; // Local setup only; the extension command itself can be running.
  }

  // pendingPrompts is max(0, pendingPromptCount - 1) in Web 0.18.0.
  // promptRunning, NOT pendingPrompts alone, catches the first external prompt.
  function noWebWriter(s, snap, localCommand = false) {
    const r = snap?.run;
    return snap?.sessionId === s.id && snap.state === 'alive' && snap.stale === false && snap.extensions === 'bound' &&
      (r?.mutatingCommands === 0 || localCommand && r?.mutatingCommands === 1) &&
      (r.promptRunning === false || localCommand && r.promptRunning === true) && r.pendingPrompts === 0 && r.replacement === null &&
      r.waitingForMcp === false && r.queuedMessages === 0 && r.bashRunning === false && s.inner.pendingMessageCount === 0;
  }
  function idle(s, localCommand = false) {
    const snap = s.w.getDebugSnapshot();
    // A slash command sent as a Web prompt itself occupies the prompt and
    // mutating-command slots. Allow that only for withdrawing its own grant.
    const ownPrompt = localCommand && snap?.run?.promptRunning === true;
    return noWebWriter(s, snap, localCommand) && snap.awaitingInput === false && snap.pendingUiRequests === 0 && snap.customUis === 0 &&
      s.inner.hasPendingBashMessages === false && s.inner.agent.hasQueuedMessages() === false &&
      snap.run.streaming === false && snap.run.running === ownPrompt && snap.run.runningTools === 0 && snap.run.retrying === false && snap.run.compacting === false &&
      s.w.isRunning() === ownPrompt && s.inner.isIdle === true;
  }
  const commandStamp = s => { const c = s.w.getDebugSnapshot().lastCommand; return c ? `${c.at}/${c.type}` : null; };
  const checkpoint = s => {
    if (!s) return () => true;
    const leaf = s.sm.getLeafId(), model = s.inner.model, stamp = commandStamp(s);
    return () => idle(s) && s.sm.getLeafId() === leaf && s.inner.model === model && commandStamp(s) === stamp;
  };
  function state() {
    if (closed) return 'unavailable';
    if (selected && !granted(selected)) return 'unavailable';
    if (operation) { operation.observe?.(); return 'busy'; }
    return !selected ? 'detached' : idle(selected) ? 'idle' : 'busy';
  }
  async function exclusive(act, detached = false, inputSignal) {
    const source = selected;
    check(!closed && !operation && !inputSignal?.aborted && (source ? granted(source) && idle(source) : detached));
    const cancel = new AbortController();
    const op = operation = { cancel, signal: inputSignal ? AbortSignal.any([cancel.signal, inputSignal]) : cancel.signal,
      source, reviewCurrent: reviewGuards.get(inputSignal), refs: new Set(source ? [source] : []) };
    // A worker interrupt requests cancellation of *our* turn; unlike owner
    // revocation it doesn't invalidate the identity proof runTurn needs to
    // confirm that interrupt. Even an uncooperative turn cannot hold stop open.
    let timer, task;
    const stop = () => { if (op.dispatched) timer = setTimeout(() => cancel.abort(), 750); else cancel.abort(); };
    inputSignal?.addEventListener('abort', stop, { once: true });
    op.current = () => !closed && operation === op && !cancel.signal.aborted && [...op.refs].every(exact);
    const clear = () => { if (operation === op) operation = undefined; };
    try {
      task = Promise.resolve(act(op)); // Synchronous admission before any yield to another writer.
      const result = await interruptible(task, cancel.signal);
      check(op.current());
      if (inputSignal?.aborted) return result?.interrupted === true && result.error === true
        ? { text: 'Shared Pi turn interrupted.', error: true, interrupted: true }
        : { text: 'Answer withheld; Pi interruption not confirmed.', error: true };
      return result;
    } catch { refuse(); }
    finally {
      clearTimeout(timer); inputSignal?.removeEventListener('abort', stop);
      // Cancellation is NOT settlement: don't offer the same session to another
      // Ferry operation while SDK code may still be working on it.
      if (op.signal.aborted && task) task.then(clear, clear); else clear();
    }
  }
  async function navigate(id, create) {
    return exclusive(async op => {
      op.navigating = true;
      const sourceCurrent = checkpoint(op.source);
      let s;
      if (create) {
        check(entries.size + retired.size < 1024);
        const w = await createRegular(workspace);
        check(op.current() && sourceCurrent()); s = capture(w);
      } else {
        s = entries.get(id); check(granted(s) && idle(s));
      }
      op.refs.add(s);
      const targetCurrent = checkpoint(s);
      await s.w.waitUntilReady();
      const verify = () => check(op.current() && selected === op.source && sourceCurrent());
      verify(); check(targetCurrent());
      if (create) {
        check(!entries.has(s.id) && !byWrapper.has(s.w));
        // SessionManager 1.6.0 flushes the new JSONL at its first user message;
        // naming alone isn't persistence. Do not prompt a model or write a file.
        s.sm.appendMessage({ role: 'user', content: [{ type: 'text', text: '[Ferry] /new — session requested by the operator.' }], timestamp: Date.now() });
        s.inner.refreshContext(); s.inner.setSessionName('Ferry session');
        const committed = checkpoint(s);
        await refreshIndex(); verify(); check(committed()); store(s);
      }
      bind(s);
    }, true);
  }

  // Web owns prompt admission. Direct SDK operations here/inside runTurn must
  // never call wrapper.send(prompt) recursively. A pending acquisition after
  // revocation can only release its own slot, not dispatch the original work.
  async function withPromptAdmission(op, act) {
    const s = op.source, unchanged = checkpoint(s);
    const unlock = await s.w.acquirePromptAdmission();
    check(typeof unlock === 'function');
    let held = true;
    const releaseLock = () => { if (held) { held = false; unlock(); } };
    op.cancel.signal.addEventListener('abort', releaseLock, { once: true });
    try { check(op.current() && !op.signal.aborted && unchanged() && (!op.reviewCurrent || op.reviewCurrent())); return await act(s); }
    finally { op.cancel.signal.removeEventListener('abort', releaseLock); releaseLock(); }
  }
  function candidates(s) {
    const provider = s.inner.model?.provider, choices = new Map();
    if (!modelId(provider)) return choices;
    const scope = s.inner.scopedModels, available = s.inner.modelRuntime.getAvailableSnapshot();
    check(Array.isArray(available) && Array.isArray(scope));
    const scoped = scope.length && new Set(scope.filter(row => row.model.provider === provider).map(row => row.model.id));
    for (const m of available) {
      if (m.provider !== provider || !modelId(m.id) || (scoped && !scoped.has(m.id))) continue;
      choices.set(m.id, choices.has(m.id) ? null : m); // Never pick the first ambiguous match.
    }
    for (const [id, m] of choices) if (!m) choices.delete(id);
    return choices;
  }
  function descriptor(m) {
    return m && modelId(m.provider) && modelId(m.id) ? { id: m.id, provider: m.provider, reasoning: m.reasoning === true } : undefined;
  }
  function thinkingLevels() {
    if (!granted(selected) || !descriptor(selected.inner.model)) return [];
    const result = selected.inner.getAvailableThinkingLevels();
    return Array.isArray(result) && result.every(v => levels.has(v)) ? [...new Set(result)] : [];
  }
  function archived(s, index) {
    check(index?.sessions && typeof index.sessions === 'object' && !Array.isArray(index.sessions));
    return Object.hasOwn(index.sessions, s.id) && filterSessionGroup([s], index, 'archived').length === 1;
  }
  return Object.freeze({
    mode: 'live-pi', mediaVersion: 1, state, publish, publication, withdrawal, unpublish, attachPublished, holdControl,
    voiceSettings: () => granted(selected) ? selected.voice.settings() : undefined,
    setVoice: (expected, change) => exclusive(op => op.source.voice.configure(expected, change)),
    async configureTemplates(w, ui, current) {
      const s = byWrapper.get(w); check(granted(s));
      const attempt = s.templateDialog = {};
      return configureTemplateSharing(s.inner, ui, () => current() && granted(s) && s.templateDialog === attempt, policy => { s.templates = policy; });
    },
    templateSnapshot() {
      const s = selected, policy = s?.templates, epoch = selectionEpoch;
      if (!policy || operation || !granted(s) || !idle(s) || !policy.current()) return;
      const unchanged = checkpoint(s), thinking = s.inner.thinkingLevel;
      return { items: policy.items, current: () => epoch === selectionEpoch && selected === s && granted(s) && s.templates === policy &&
        unchanged() && s.inner.thinkingLevel === thinking && policy.current() };
    },
    async runTemplate(review, signal) {
      check(review.current());
      const attempt = AbortSignal.any([signal]);
      reviewGuards.set(attempt, review.current);
      try { return await this.run(review.text, attempt); } finally { reviewGuards.delete(attempt); }
    },
    // Membership (including a stale original) for fail-closed lifecycle teardown only.
    isPublished: w => entries.has(byWrapper.get(w)?.id),
    info() {
      const s = granted(selected) ? selected : undefined, stats = s?.inner.getSessionStats(), model = descriptor(s?.inner.model);
      return { id: s?.id ?? null, name: s ? nameOf(s) : '', provider: model?.provider ?? '', model: model?.id ?? '',
        thinking: levels.has(s?.inner.thinkingLevel) ? s.inner.thinkingLevel : '', persistent: !!s,
        tokens: count(stats?.contextUsage?.tokens), contextWindow: count(stats?.contextUsage?.contextWindow), totalTokens: count(stats?.tokens?.total) || null,
        userMessages: count(stats?.userMessages), assistantMessages: count(stats?.assistantMessages) };
    },
    listSessions() {
      const rows = [...entries.values()].filter(granted);
      if (!rows.length) return [];
      const index = archiveState();
      return rows.filter(granted).map(s => ({ id: s.id, name: nameOf(s), archived: archived(s, index), busy: !!operation?.refs.has(s) || !idle(s) }));
    },
    selectSession: id => navigate(id, false), createSession: () => navigate(undefined, true),
    disconnect: () => exclusive(op => { op.navigating = true; bind(undefined); }, true),
    setArchived: (id, value) => exclusive(async op => {
      const s = entries.get(id); check(typeof value === 'boolean' && granted(s) && idle(s)); op.refs.add(s);
      const unchanged = checkpoint(s), index = await setArchived(id, value);
      check(op.current() && unchanged() && archived(s, index) === value);
    }, true),
    rename: name => exclusive(async op => {
      check(safeName(name)); op.source.inner.setSessionName(name.trim());
      check(op.current() && op.source.inner.sessionName === name.trim()); await refreshIndex();
    }),
    listModels() {
      if (!granted(selected)) return [];
      const models = candidates(selected), id = selected.inner.model?.id;
      // Keep the active choice visible in the worker's bounded menu.
      return [...new Set([...(models.has(id) ? [id] : []), ...models.keys()])].slice(0, 128);
    },
    modelDescriptor(id) {
      if (!granted(selected) || !modelId(id)) return undefined;
      return descriptor(selected.inner.model?.id === id ? selected.inner.model : candidates(selected).get(id));
    },
    setModel: id => exclusive(op => withPromptAdmission(op, async s => {
      const m = candidates(s).get(id); check(m);
      await s.inner.setModel(m, { persist: false });
      check(op.current() && idle(s) && s.inner.model?.provider === m.provider && s.inner.model.id === id);
    })),
    thinkingLevels,
    setThinking: level => exclusive(op => {
      check(thinkingLevels().includes(level)); op.source.inner.setThinkingLevel(level, { persist: false });
      check(op.current() && op.source.inner.thinkingLevel === level);
    }),
    // SDK 1.6 checks session_before_compact before awaiting summarization,
    // then appends at the *current* leaf without a CAS. Extension sendMessage
    // can append during that await without Web prompt admission. Neither an
    // idle check before dispatch nor a post-write receipt closes this window.
    // Route /compact to this notice BEFORE offering any remote confirmation.
    compactLocalNotice,
    compact: async () => { throw Error(compactLocalNotice); },
    run: (text, signal, mediaJob) => exclusive(op => withPromptAdmission(op, async s => {
      check(typeof text === 'string' && (text.trim() || mediaJob?.attachments?.length) && text.isWellFormed() && Buffer.byteLength(text) <= maxTextBytes && !credentialLike(text));
      const model = s.inner.model, stamp = commandStamp(s);
      const current = op.observe = () => {
        const ok = op.current() && s.inner.model === model && noWebWriter(s, s.w.getDebugSnapshot()) && commandStamp(s) === stamp;
        if (!ok) op.cancel.abort(); // Latch observed contamination; don't accept a later idle snapshot as proof.
        return ok;
      };
      const unchanged = checkpoint(s), preflight = () => check(current() && !op.signal.aborted && unchanged());
      let stage, voice, unobserve;
      try {
        if (mediaJob) {
          // Only runWorker's negotiated, leased prompt admission supplies this
          // media port. A local turn, action, template or legacy job gets none.
          const settings = s.voice.settings();
          if (settings.input || settings.replyMode !== 'off') {
            preflight(); check(typeof mediaJob.current === 'function');
            voice = { ...s.voice.turn({ signal: op.signal, isCurrent: () => current() && mediaJob.current() === true }),
              authorizeSpeech:() => mediaJob.authorize(op.signal) };
            // Before sendCustomMessage we own no SDK events. An intervening
            // writer while fetching/transcribing invalidates the whole attempt.
            unobserve = s.inner.subscribe(() => op.cancel.abort()); check(typeof unobserve === 'function');
          }
          const tools = s.inner.getActiveToolNames();
          const output = tools.includes('ferry_attach') && (tools.includes('write') || tools.includes('bash'));
          const inline = () => model?.input?.includes('image') === true && s.inner.settingsManager?.getBlockImages() === false;
          const vision = inline();
          if (output || mediaJob.attachments) stage = await stageMedia({attachments:mediaJob.attachments,
            read:(id,size) => mediaJob.read(id,size,op.signal), authorize:() => mediaJob.authorize(op.signal)},text,vision,output,preflight,voice);
          // Admission for Pi is after the last byte AND any slow transcription.
          // A denial, stale local branch, or uncertain check is never text input.
          preflight(); check(await mediaJob.authorize(op.signal) === true);
          check(!vision || inline());
        }
        preflight(); voice?.assertCurrent(); unobserve?.(); unobserve = undefined; op.dispatched = true;
        const result = await runTurn(s.w, text, op.signal, current, stage, voice);
        check(current() && idle(s));
        if (voice && !result.error) {
          const settled = checkpoint(s); await stage?.close(); stage = undefined;
          voice.assertCurrent(); check(settled());
        }
        return result;
      } catch (error) {
        if (error instanceof TranscriptionUnavailable && !op.dispatched) {
          preflight(); check(mediaJob.current() === true);
          return { error: true, text: 'Local transcription unavailable. Ferry did not send this prompt to Pi. Check the recording and this session’s speech settings.' };
        }
        throw error;
      } finally { unobserve?.(); voice?.close(); await stage?.close(); }
    }), false, signal),
    close() {
      if (closed) return;
      closed = true; operation?.cancel.abort();
      for (const s of entries.values()) { s.voice.close(); byWrapper.delete(s.w); }
      entries.clear(); retired.clear(); bind(undefined);
    },
  });
}
