// One input on a caller-authorized, already shared Web wrapper. No session ownership,
// provider hooks, transcript replay, command dispatch, or transport here.
import { randomUUID } from 'node:crypto';
import { credentialLike } from './local.mjs';
import { finalVoiceReply } from './voice.mjs';
import { failure, finalReply, maxTextBytes } from './views.mjs';

const withheld = () => failure('No confirmed shared Pi answer.');
const unconfirmed = () => failure('Answer withheld; Pi interruption not confirmed.');
function requireProof(value) { if (!value) throw Error('Unconfirmed turn.'); }
// A registry refresh can replace the model object; the selection is provider and ID.
export const sameModel = (a, b) => a === b || (!!a && !!b && a.provider === b.provider && a.id === b.id);
// Redacted, fixed-vocabulary diagnostics for operators (docker logs); never content.
export const diagnose = (what, detail) => { try { console.error(`[pi-ferry] ${what}${detail ? `: ${detail}` : ''}`); } catch { /* never into Pi */ } };

// A Responses model can include commentary *and* final_answer text in the same
// stopped assistant message. Never copy signatures, tool arguments or thinking.
function visible(block) {
  if (block.type !== 'text') return false;
  if (!block.textSignature?.startsWith('{')) return true;
  const { phase } = JSON.parse(block.textSignature);
  return phase === undefined || phase === 'final_answer';
}

// The routing hint is for this activation's own input only, never for a lookalike
// custom message written by a peer, or for a subsequent Telegram/local prompt.
const starting = new WeakMap();
export const isLivePiInput = (inner, message) => message?.customType === 'ferry.input' &&
  typeof message.details?.nonce === 'string' && starting.get(inner)?.matches(message) === true;
export const liveOutputGrant = (inner, message) => isLivePiInput(inner,message) ? starting.get(inner).output : undefined;
const maxContextBytes = 16 * 1024;

// Turn instructions travel as ONE hidden custom message that Pi's run preparation
// appends right after the Ferry input, never as system prompt options: a per-turn
// system patch is folded into the prompt head and defeats provider prefix caching.
// Record the exact text before the run starts so the observer can match it.
export function recordLiveContext(inner, message, text) {
  const armed = isLivePiInput(inner, message) && starting.get(inner);
  if (!armed || armed.locked || armed.context !== undefined || typeof text !== 'string' || !text.trim() ||
      !text.isWellFormed() || Buffer.byteLength(text) > maxContextBytes || credentialLike(text)) return false;
  armed.context = text;
  return true;
}

export function liveVoiceEnabled(inner, message) {
  const voice = isLivePiInput(inner,message) && starting.get(inner).voice;
  if (!voice?.canRequest) return false;
  try { voice.assertCurrent(); return true; } catch { return false; }
}

// `progress` (optional) receives only events of THIS turn that the observer has
// already accepted. It is display-only: it never decides or delays acceptance.
export async function runLivePiTurn(wrapper, text, signal, isCurrent, media, voice, progress) {
  let unsubscribe, onStop, timer, disarm;
  const succeed = async reply => { try { await progress?.flush(1000); } catch { /* display only */ } return reply; };
  try {
    if (signal.aborted) return unconfirmed();
    requireProof(typeof text === 'string' && (text.trim() || Array.isArray(media?.content)) && text.isWellFormed() &&
      Buffer.byteLength(text) <= maxTextBytes && !credentialLike(text) && isCurrent() === true);
    const { inner, sessionId } = wrapper, { agent, sessionManager, model, thinkingLevel } = inner;
    const current = () => isCurrent() === true && wrapper.isAlive() === true && wrapper.inner === inner &&
      !!sessionId && wrapper.sessionId === sessionId && inner.sessionId === sessionId && inner.agent === agent &&
      inner.sessionManager === sessionManager && sameModel(inner.model, model) && inner.thinkingLevel === thinkingLevel &&
      wrapper.isChatOnly() === false && wrapper.hasSuppressedCompletionNotifications() === false;
    let why = '';
    function uncontested(idle = false, compacting = false) {
      if (!current()) { why = 'session identity, model or thinking level changed'; return false; }
      const { run } = wrapper.getDebugSnapshot();
      // Our direct SDK dispatch does NOT increment Web's prompt/mutation counters.
      // pendingPrompts alone misses the first competing Web prompt. Conversely,
      // streaming/runningTools during our turn are normal; do not disable tools.
      // Pi's own automatic compaction inside our run is part of the turn.
      const checks = { webPrompt: run.promptRunning === false && run.pendingPrompts === 0, webCommand: run.mutatingCommands === 0,
        replacement: run.replacement === null, mcpWait: run.waitingForMcp === false, queued: run.queuedMessages === 0 &&
        inner.pendingMessageCount === 0 && agent.hasQueuedMessages() === false, bash: run.bashRunning === false && inner.hasPendingBashMessages === false,
        compacting: compacting || run.compacting === false, retrying: run.retrying === false,
        idle: !idle || (wrapper.isRunning() === false && inner.isIdle === true && run.runningTools === 0 && agent.signal === undefined) };
      const failed = Object.keys(checks).filter(k => !checks[k]);
      if (failed.length) why = `contested: ${failed.join(', ')}`;
      return !failed.length;
    }
    requireProof(uncontested(true));
    const base = sessionManager.getLeafId(), nonce = randomUUID();
    const content = media?.content ?? text;
    const input = { customType: 'ferry.input', details: { nonce }, content, display: true };
    const matches = m => m.customType === input.customType && m.details?.nonce === nonce && m.content === content && m.display === true;
    // Idle test and call are synchronous; _startRun takes the busy flag before
    // its first await. The extension may record this turn's context text on it.
    const armed = { matches, voice }, spent = new Set();
    const contextMatches = m => typeof armed.context === 'string' && m.customType === 'ferry.context' &&
      m.details?.nonce === nonce && m.content === armed.context && m.display === false;
    const seen = [], metadata = new Set(), calls = new Map(), executing = new Set();
    let runSignal, source, context, open, assistant, turnOpen = false, ended = false, settled = false, issuedAbort = false;
    let invalid = false, wake;
    const abandon = new Promise(resolve => { wake = resolve; });
    function refuse(reason) { if (!invalid) diagnose('Ferry turn withheld', reason || why || 'unexpected event'); invalid = true; wake(false); }
    function report(event) {
      if (!progress || invalid || !source) return;
      try { progress.feed(event); } catch { /* Never into Pi. */ }
    }

    // Check only the entries actually observed on this dispatch, stopping at the
    // admission leaf. In 1.6 custom message_end precedes persistence as a
    // custom_message entry; ordinary finalized messages retain object identity.
    function exactBranch() {
      let id = sessionManager.getLeafId();
      let i = seen.length;
      for (let remaining = i + metadata.size; id !== base && remaining > 0; remaining--) {
        const e = sessionManager.getEntry(id);
        if (!e) return false;
        if (!metadata.has(e)) {
          if (!i) return false;
          const m = seen[--i], custom = m === source ? matches : m === context ? contextMatches : undefined;
          if (custom ? e.type !== 'custom_message' || !custom(e) : e.type !== 'message' || e.message !== m) return false;
        }
        id = e.parentId;
      }
      return id === base && i === 0;
    }

    let compaction = false; // inside Pi's automatic (non-retry) compaction of this run
    function observe(event) {
      if (invalid) return;
      try {
        why = '';
        // Automatic threshold compaction before the run (preparing it) or after its final
        // answer (before settlement) is Pi's own work on this session, not another writer.
        if (event.type === 'compaction_start') {
          requireProof(!compaction && !open && !turnOpen && uncontested(false, true)); compaction = true; return;
        }
        if (event.type === 'compaction_end') {
          requireProof(compaction && event.willRetry !== true && uncontested(false, true)); compaction = false;
          const e = sessionManager.getLeafEntry();
          if (event.result && !event.aborted) { requireProof(e?.type === 'compaction'); metadata.add(e); }
          return;
        }
        requireProof(!compaction && uncontested());
        // Per the SessionManager projection these entries carry no model input.
        // Web progress/delivery metadata is not a second prompt; a custom_MESSAGE,
        // context edit, compaction, changed settings, or unknown event is different.
        if (event.type === 'session_info_changed' || event.type === 'entry_appended') {
          const e = event.type === 'session_info_changed' ? sessionManager.getLeafEntry() : event.entry;
          requireProof(['session_info', 'custom', 'label', 'usage'].includes(e.type));
          metadata.add(e); return;
        }
        const m = event.message;
        if (event.type === 'agent_start') {
          requireProof(!runSignal && agent.signal instanceof AbortSignal && !agent.signal.aborted);
          armed.locked = true; // before_agent_start has run; no later context recording.
          // _recordSelection may silently persist the PRE-EXISTING selection
          // immediately before agent.prompt (model, then thinking). Don't mistake
          // that for input, nor skip an arbitrary leaf change during preflight.
          let id = sessionManager.getLeafId();
          for (const type of ['thinking_level_change', 'model_change']) {
            if (id === base) break;
            const e = sessionManager.getEntry(id);
            if (e?.type !== type) continue;
            requireProof(type === 'thinking_level_change' ? e.thinkingLevel === thinkingLevel :
              model && e.provider === model.provider && e.modelId === model.id);
            metadata.add(e); id = e.parentId;
          }
          requireProof(exactBranch());
          runSignal = agent.signal; // candidate only; not yet abort authority
          return;
        }
        if (event.type === 'agent_settled') {
          // We only ever abort the core signal. A session-wide abort came from elsewhere.
          requireProof(ended && !settled && event.aborted === false);
          settled = true;
          return;
        }
        requireProof(runSignal && runSignal === agent.signal && !ended);
        switch (event.type) {
          case 'turn_start':
            requireProof(!turnOpen && (!source || seen.at(-1)?.role === 'toolResult'));
            turnOpen = true; assistant = undefined;
            break;
          case 'message_start':
            requireProof(turnOpen && !open);
            if (m.role === 'system') requireProof(!seen.length && m.content === ''); // SDK loadout patch before source
            // _prepareRun: trigger, then nextTurn messages, then handler messages. Only
            // our armed context may follow the source, immediately and exactly once.
            else if (m.role === 'custom') requireProof(source ? !context && seen.at(-1) === source && contextMatches(m) : matches(m));
            else if (m.role === 'assistant') requireProof(source && !assistant && (armed.context === undefined || context));
            else requireProof(m.role === 'toolResult' && calls.has(m.toolCallId) && calls.get(m.toolCallId) === m.toolName);
            open = m;
            break;
          case 'message_update':
            requireProof(open?.role === 'assistant' && m.role === 'assistant');
            break;
          case 'message_end':
            requireProof(open && (m.role === 'assistant' ? open.role === 'assistant' : m === open));
            open = undefined; seen.push(m);
            if (m.role === 'custom') {
              if (source) { requireProof(!context && contextMatches(m)); context = m; }
              else { requireProof(matches(m)); source = m; }
            }
            if (m.role === 'toolResult') calls.delete(m.toolCallId);
            if (m.role === 'assistant') {
              assistant = m;
              requireProof(['stop', 'toolUse'].includes(m.stopReason) || (issuedAbort && m.stopReason === 'aborted'));
              if (m.stopReason !== 'aborted') for (const b of m.content) if (b.type === 'toolCall') {
                requireProof(b.id && b.name && !calls.has(b.id)); calls.set(b.id, b.name);
              }
            }
            break;
          case 'tool_execution_start':
            requireProof(event.parentToolCallId ? executing.has(event.parentToolCallId) :
              calls.has(event.toolCallId) && calls.get(event.toolCallId) === event.toolName);
            executing.add(event.toolCallId);
            break;
          case 'tool_execution_update': requireProof(executing.has(event.toolCallId)); break;
          case 'tool_execution_end': requireProof(executing.delete(event.toolCallId)); break;
          case 'turn_end':
            requireProof(turnOpen && !open && assistant && m === assistant && !calls.size && !executing.size);
            turnOpen = false;
            break;
          case 'agent_end':
            requireProof(source && !turnOpen && event.willRetry === false && assistant && assistant === seen.at(-1) &&
              event.messages.length === seen.length && seen.every((msg, i) => msg === event.messages[i]));
            ended = true;
            break;
          default: refuse(`unexpected ${String(event.type).slice(0, 40)}`); // queue changes, retry, boundary drafts, bash, unknown work
        }
        report(event);
      } catch { refuse(why || `unexpected ${String(event?.type).slice(0, 40)}`); } // This listener must never throw into Pi or hold its event loop.
    }
    onStop = () => {
      try {
        // No await between checking the captured signal and agent-core's synchronous
        // abort. Never use AgentSession.abort(): it also aborts retry/compaction and
        // joins other work. Don't abort during startup, queue-drain or settlement
        // gaps: SDK may already have selected input not yet visible to subscribers.
        requireProof(!invalid && source && !ended && (open?.role === 'assistant' || executing.size) &&
          uncontested() && exactBranch() && runSignal === agent.signal && !runSignal.aborted);
        issuedAbort = true;
        agent.abort();
        // A tool/extension needn't cooperate. A raised signal alone isn't proof
        // of interruption; allow a short window for an actual aborted final.
        timer = setTimeout(refuse, 500);
      } catch { refuse(); }
    };
    unsubscribe = inner.subscribe(observe);
    signal.addEventListener('abort', onStop, { once: true });
    requireProof(!invalid && !signal.aborted && uncontested(true) && sessionManager.getLeafId() === base);
    if (media?.outputDir) {
      const available = () => starting.get(inner) === armed && !invalid && !ended && !signal.aborted && uncontested();
      armed.output = { dir: media.outputDir, available,
        async record(id, paths, toolSignal, ctx) {
          // A selected wrapper, nonce, active agent.signal or tool name alone is
          // NOT a publication grant. Bind this exact top-level call to the observed
          // Ferry message and still-current branch before *any* filesystem work.
          const authorized = () => requireProof(available() && source && !open && turnOpen && executing.has(id) &&
            calls.get(id) === 'ferry_attach' && ctx.sessionManager === sessionManager && ctx.signal === runSignal &&
            runSignal === agent.signal && !runSignal.aborted && !toolSignal?.aborted && exactBranch());
          authorized(); requireProof(!spent.has(id)); spent.add(id);
          const original = assistant?.content.find(b => b.type === 'toolCall' && b.id === id && b.name === 'ferry_attach')?.arguments?.paths;
          requireProof(Array.isArray(paths) && Array.isArray(original) && paths.length === original.length && paths.every((p,i) => p === original[i]));
          await media.record([...paths],authorized);
        } };
    }
    requireProof(!starting.has(inner)); starting.set(inner, armed);
    disarm = () => { if (starting.get(inner) === armed) starting.delete(inner); };
    // Keep a rejection handler even if stop/contamination wins.
    const dispatch = inner.sendCustomMessage(input, { triggerTurn: true }).then(() => true, () => false);
    const done = await Promise.race([dispatch, abandon]);
    if (!done || invalid || !settled || !uncontested(true) || !exactBranch()) return signal.aborted ? unconfirmed() : withheld();
    if (signal.aborted) return issuedAbort && runSignal.aborted && assistant.stopReason === 'aborted'
      ? { ...failure('Shared Pi turn interrupted.'), interrupted: true } : unconfirmed();
    if (runSignal.aborted || assistant.stopReason !== 'stop') return withheld();
    const blocks = assistant.content.filter(visible), files = media?.files();
    if (files?.length && blocks.every(b => typeof b.text === 'string' && !b.text.trim())) return await succeed({ text:'', files });
    const result = finalReply({ role: 'assistant', stopReason: 'stop', content: blocks });
    const reply = files?.length && !result.error ? { ...result, files } : result;
    if (reply.error) return reply;
    if (!voice) return await succeed(reply);
    const confirmed = () => !invalid && settled && !signal.aborted && !runSignal.aborted && uncontested(true) && exactBranch();
    // A new disclosure after model execution: don't hand its answer to a
    // speech provider on an attachment grant lost during the turn.
    if (voice.canRequest && reply.text) {
      requireProof(confirmed() && await Promise.race([voice.authorizeSpeech(), abandon]) === true && confirmed());
    }
    const spoken = await Promise.race([finalVoiceReply(voice,reply,blocks,confirmed), abandon]);
    return spoken && confirmed() ? await succeed(spoken) : withheld();
  } catch { return signal?.aborted ? unconfirmed() : withheld(); }
  finally {
    try { progress?.close(); } catch { /* display only */ }
    disarm?.(); clearTimeout(timer);
    if (onStop) signal.removeEventListener('abort', onStop);
    unsubscribe?.();
  }
}
