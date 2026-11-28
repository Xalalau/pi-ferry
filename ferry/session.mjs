// Exclusive, tool-free AgentSessions. Zones: Pi agent, Ferry-only selection and SDK controls.
import { randomUUID } from 'node:crypto';
import { createAgentSession, createExtensionRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { credentialLike, modelOptions } from './local.mjs';
import { localProvider } from './sdk-provider.mjs';
import { failure, finalReply } from './views.mjs';

const system = `You are a local text assistant in Ferry. You have no tools or access to files. Return only the user-visible answer, never reasoning. When useful offer ordinary follow-ups in a footer, e.g. <!-- telegram_button [[{Details|Show details}{Shorter|Make it shorter}]] -->. A button is just a new user prompt, not approval or an operator command.`;
function resources() {
  const extensions = { extensions: [], errors: [], runtime: createExtensionRuntime() };
  return { getExtensions: () => extensions, getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }), getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }), getSystemPrompt: () => system, getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [], extendResources() {}, async reload() {} };
}
const nameOf = s => s?.sessionName || 'Untitled';
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;

export async function createLocalSession(scratch, binding) {
  if (process.cwd() !== scratch || process.env.PI_CODING_AGENT_DIR !== scratch || process.env.HOME !== scratch || process.env.PI_OFFLINE !== '1') throw new Error('Isolated bootstrap required.');
  const options = modelOptions(binding.origin, binding.ids ?? [binding.id], binding.reasoningIds);
  const provider = await localProvider(scratch, options);
  // Only references to real sessions created by this activation. No index discovery,
  // serialized transcripts, persisted selection, synthetic messages, or Web impersonation.
  const sessions = new Map(), archived = new Set(), closed = new AbortController();
  let selected = null, owner = null;
  const ready = s => !!s && sessions.get(s.sessionId) === s && !s.sessionFile && provider.matches(s.model) &&
    !s.getActiveToolNames().length && !s.getCallableToolNames().length && !s.pendingMessageCount;
  const state = () => closed.signal.aborted || (selected && !ready(selected)) ? 'unavailable' : owner || (selected && !selected.isIdle) ? 'busy' : selected ? 'idle' : 'detached';
  // Acquire synchronously before the first await. ABI intentionally gives the worker
  // no raw session, provider, tools, queues, arbitrary session path or mutable list.
  async function exclusive(fn, allowDetached = false) {
    const current = state();
    if (current !== 'idle' && !(allowDetached && current === 'detached')) throw new Error('Session unavailable.');
    const lease = {}; owner = lease;
    try { return await fn(selected, () => owner === lease && !closed.signal.aborted); }
    finally { if (owner === lease) owner = null; }
  }
  const createSession = () => exclusive(async (_s, current) => {
    if (sessions.size >= 64) throw new Error('Session limit reached.');
    const { session: s, modelFallbackMessage } = await createAgentSession({ modelRuntime: provider.runtime,
      model: provider.models[0], scopedModels: provider.models.map(model => ({ model })), thinkingLevel: 'off',
      cwd: scratch, agentDir: scratch, tools: [], noTools: 'all', resourceLoader: resources(),
      sessionManager: SessionManager.inMemory(scratch, { id: randomUUID() }), settingsManager: SettingsManager.inMemory({
        retry: { enabled: false, maxRetries: 0, provider: { maxRetries: 0 } }, cacheWarming: 'off',
        compaction: { enabled: false, reserveTokens: 4096, keepRecentTokens: 2048 },
      }) });
    if (!current() || modelFallbackMessage || sessions.has(s.sessionId)) { s.dispose(); throw new Error('Local session unavailable.'); }
    sessions.set(s.sessionId, s);
    if (!ready(s)) { sessions.delete(s.sessionId); s.dispose(); throw new Error('Local session unavailable.'); }
    selected = s;
  }, true);
  const withModel = (kind, signal, act) => exclusive(async (session, owned) => {
    const model = session.model.id;
    const op = { kind, session, model, routes: new Set(), sent: 0, signal: AbortSignal.any([signal, closed.signal]),
      current: () => owned() && selected === session && ready(session) && session.model.id === model };
    op.signal.throwIfAborted();
    const abort = () => {
      if (selected !== session || !owned()) return;
      if (kind === 'compact') session.abortCompaction();
      else if (!session.isIdle) void session.abort().catch(() => {});
    };
    op.signal.addEventListener('abort', abort, { once: true });
    try { return await provider.run(op, () => act(session, op)); }
    finally { op.signal.removeEventListener('abort', abort); }
  });
  await createSession();
  return {
    state,
    info() {
      const stats = selected?.getSessionStats(), usage = stats?.contextUsage;
      // All-zero/missing usage is not evidence that the endpoint measured zero tokens.
      return { id: selected?.sessionId ?? null, name: selected ? nameOf(selected) : '', model: selected?.model.id ?? '',
        thinking: selected?.thinkingLevel ?? '', tokens: count(usage?.tokens), contextWindow: count(usage?.contextWindow),
        totalTokens: count(stats?.tokens.total) || null, userMessages: count(stats?.userMessages),
        assistantMessages: count(stats?.assistantMessages), persistent: false };
    },
    listSessions: () => [...sessions.values()].map(s => ({ id: s.sessionId, name: nameOf(s), archived: archived.has(s.sessionId) })),
    createSession,
    selectSession: id => exclusive(() => {
      const target = sessions.get(id);
      if (!ready(target) || !target.isIdle) throw new Error('Session unavailable.');
      selected = target;
    }, true),
    disconnect: () => exclusive(() => { selected = null; }),
    rename: name => exclusive(s => {
      if (typeof name !== 'string' || !name.trim() || !name.isWellFormed() || Buffer.byteLength(name) > 80 ||
          /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) || credentialLike(name)) throw new Error('Invalid session name.');
      s.setSessionName(name.trim());
    }),
    setArchived: (id, value) => exclusive(() => {
      if (!sessions.has(id) || typeof value !== 'boolean') throw new Error('Invalid archive selection.');
      if (value) archived.add(id); else archived.delete(id);
    }, true),
    listModels: () => [...options.ids],
    setModel: id => exclusive(async s => {
      const model = provider.models.find(m => m.id === id);
      if (!model) throw new Error('Unknown local model.');
      await s.setModel(model);
    }),
    thinkingLevels: () => selected?.getAvailableThinkingLevels() ?? [],
    setThinking: level => exclusive(s => {
      if (!s.getAvailableThinkingLevels().includes(level)) throw new Error('Unsupported thinking level.');
      s.setThinkingLevel(level);
    }),
    compact: signal => withModel('compact', signal, async (s, op) => {
      const before = s.sessionManager.getLeafId();
      let result;
      try { result = await s.compact(); }
      catch (err) {
        if (op.signal.aborted) throw new Error('Local compaction interrupted.');
        if (!op.sent && ['Already compacted', 'Nothing to compact (session too small)'].includes(err?.message)) throw new Error('Nothing to compact.');
        throw new Error('Local compaction not confirmed; not retried.');
      }
      const entry = s.sessionManager.getLeafEntry();
      if (!op.current() || op.signal.aborted || !op.sent || op.sent !== op.routes.size || entry?.type !== 'compaction' ||
          entry.id === before || entry.firstKeptEntryId !== result.firstKeptEntryId) throw new Error('Local compaction not confirmed.');
      return { tokensBefore: count(result.tokensBefore), estimatedTokensAfter: count(result.estimatedTokensAfter) };
    }),
    run: (text, signal) => withModel('prompt', signal, async (s, op) => {
      if (typeof text !== 'string' || !text.trim() || !text.isWellFormed() || credentialLike(text) || Buffer.byteLength(text) > 65536) throw new Error('Invalid local turn.');
      const offset = s.messages.length;
      op.text = text;
      await s.prompt(text, { expandPromptTemplates: false });
      const tail = s.messages.slice(offset), final = tail.at(-1), users = tail.filter(m => m.role === 'user');
      const content = users[0]?.content;
      const admitted = Array.isArray(content) && content.length === 1 && content[0].type === 'text' ? content[0].text : content;
      if (!op.current() || op.sent !== 1 || users.length !== 1 || admitted !== text || final?.role !== 'assistant' ||
          final.provider !== s.model.provider || final.model !== op.model || final.api !== s.model.api) return failure('No confirmed local model answer.');
      if (final.stopReason === 'aborted') return { ...failure('Local turn interrupted.'), interrupted: true };
      if (op.signal.aborted || final.stopReason === 'error') return failure('No confirmed local model answer; request was not retried.');
      return finalReply(final);
    }),
    close() {
      closed.abort(); for (const s of sessions.values()) s.dispose();
      sessions.clear(); archived.clear(); selected = null;
    },
  };
}
