// Authorized regular Web sessions. Web owns liveness, identity, files and UI state;
// the worker owns command confirmation, queue admission and shared menu tickets.
import { dirname, isAbsolute } from 'node:path';
import { localInference } from './sdk-provider.mjs';
import { webSessionPorts } from '../host/web-directory.mjs';
import { SESSION_ID } from '../host/core.mjs';
import { filterSessionGroup } from '../host/navigation.mjs';
import { credentialLike, modelOptions } from './local.mjs';
import { failure, finalReply, maxTextBytes } from './views.mjs';

const provider = 'ferry-local', api = 'openai-completions';
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const refuse = () => { throw Error('Web session unavailable or outside Ferry authority.'); };
const safeId = id => typeof id === 'string' && SESSION_ID.test(id) && !/\s/.test(id);
const safeName = s => typeof s === 'string' && !!s.trim() && s.isWellFormed() && Buffer.byteLength(s) <= 80 &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s) && !credentialLike(s);
// Proof of SDK-factory provenance only (no session index or stored selection).
// A stopped worker may leave real live Web wrappers behind. Reclaim those only
// for the same source/SDK/model policy, under a new publication/operation grant.
const constructed = new WeakMap();

function resources(sdk) {
  const extensions = { extensions: [], errors: [], runtime: sdk.createExtensionRuntime() };
  return { getExtensions: () => extensions, getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }), getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }), getSystemPrompt: () => 'You are a local text assistant in Ferry. No tools. Return only the user-visible answer.',
    getSystemPromptSource: () => undefined, getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [], extendResources() {}, async reload() {} };
}

// Deliberately *not* a ModelRuntime created from the Web profile. This closed SDK
// port has no credential store, model discovery, virtual router or ambient fallback.
function closedModels(options) {
  const gate = localInference(options), { models } = gate;
  const getModel = (p, id) => p === provider ? models.find(m => m.id === id) : undefined;
  const runtime = Object.freeze({ getModel, getPhysicalModel: getModel, getAvailableSnapshot: () => [...models],
    hasConfiguredAuth: p => p === provider, checkAuth: async p => p === provider || undefined,
    isUsingOAuth: () => false, getAuth: async () => undefined, streamSimple: gate.streamSimple });
  return { runtime, models, getModel, gate };
}

export function createWebSession({ web, scope, models: policy }) {
  const { sdk, ports, rows } = web;
  if (typeof ports?.openControlled !== 'function' || ports.openControlled === ports.openSession) throw Error('Safe Web construction port required; see docs/ferry-web-host.md.');
  const { workspace, agentDir, sessionDir, publishedSessionIds = [], publishWorkspace = false, publishNew = false } = scope;
  if (![workspace, agentDir, sessionDir].every(p => typeof p === 'string' && isAbsolute(p)) ||
      !Array.isArray(publishedSessionIds) || !publishedSessionIds.every(safeId) || typeof publishWorkspace !== 'boolean' ||
      typeof publishNew !== 'boolean' || typeof ports.setArchived !== 'function' || typeof rows !== 'function') refuse();
  const published = new Set(publishedSessionIds), allowed = id => safeId(id) && (publishWorkspace || published.has(id));
  const options = modelOptions(policy.origin, policy.ids, policy.reasoningIds);
  const policyKey = JSON.stringify([workspace, agentDir, sessionDir, options.origin, options.ids, options.reasoningIds]);
  const directory = webSessionPorts({ ...ports, openSession: ports.openControlled }), stopped = new AbortController();
  let selection, operation, drain, release;
  function attachable(w, id) {
    const proof = constructed.get(w?.inner);
    return proof?.policyKey === policyKey && proof.sdk === sdk && w.inner.modelRuntime === proof.runtime &&
      w.isAlive() === true && w.sessionId === id && w.cwd === workspace && w.isChatOnly() === false && w.hasSuppressedCompletionNotifications() === false &&
      w.inner.sessionManager.getSessionId() === id && !w.inner.sessionManager.getHeader()?.parentSession &&
      w.inner.sessionFile === w.sessionFile && dirname(w.sessionFile) === sessionDir &&
      !!proof.runtime.getModel(w.inner.model?.provider, w.inner.model?.id) && w.inner.model.baseUrl === `${options.origin}/v1` && w.inner.model.api === api &&
      !w.inner.getActiveToolNames().length && !w.inner.getCallableToolNames().length;
  }
  function noOtherWriters(w) {
    const run = w.getDebugSnapshot().run;
    return w.inner.pendingMessageCount === 0 && run.mutatingCommands === 0 &&
      run.pendingPrompts === 0 && run.replacement === null && run.waitingForMcp === false && run.runningTools === 0 && run.queuedMessages === 0;
  }
  const idle = w => w.isRunning() === false && w.inner.isIdle === true && noOtherWriters(w);
  function live(s = selection) {
    return s && allowed(s.id) && directory.get(s.id) === s.wrapper && attachable(s.wrapper, s.id) && s.wrapper.inner === s.inner && s.wrapper.sessionFile === s.file;
  }
  function bind(w) {
    const previous = release;
    const s = w && { id: w.sessionId, file: w.sessionFile, wrapper: w, inner: w.inner };
    const lease = s && directory.keepAlive?.(w, () => selection === s && !!live(s));
    selection = s; release = lease; previous?.();
  }
  const state = () => stopped.signal.aborted ? 'unavailable' : operation ? 'busy' : !selection ? 'detached' :
    !live() ? 'detached' : idle(selection.wrapper) ? 'idle' : 'busy';
  const eligible = () => {
    if (stopped.signal.aborted || (!publishWorkspace && !published.size)) return [];
    // Source packages must implement rows(allowed) without whole-profile transcript
    // discovery. Filter again *before* reading titles, calling get, or resolving a file.
    const unique = new Map();
    for (const r of rows(allowed)) {
      if (!allowed(r.id) || r.cwd !== workspace || r.relation || r.parentSessionId || typeof r.path !== 'string' || dirname(r.path) !== sessionDir) continue;
      const w = directory.get(r.id);
      if (w && (!attachable(w, r.id) || w.sessionFile !== r.path)) continue;
      unique.set(r.id, unique.has(r.id) ? null : { id: r.id, path: r.path, wrapper: w });
    }
    return [...unique.values()].filter(Boolean);
  };
  const find = id => allowed(id) && eligible().find(r => r.id === id);
  const nameOf = w => safeName(w?.inner.sessionName) ? w.inner.sessionName : 'Published session';
  async function exclusive(fn, navigation = false) {
    const start = state();
    if (start !== 'idle' && !(navigation && !stopped.signal.aborted && !operation && ['detached','unavailable'].includes(start))) refuse();
    const lease = {}; operation = lease;
    let finish; drain = new Promise(ok => { finish = ok; });
    const current = () => operation === lease && !stopped.signal.aborted;
    try { return await fn(current); }
    finally { operation = undefined; finish(); }
  }
  async function navigate(id, create) {
    return exclusive(async current => {
      const source = selection;
      const row = !create && find(id);
      if (create ? !publishWorkspace && !publishNew : !row) refuse();
      const wasLive = live(source);
      const currentSource = () => current() && source === selection && (!wasLive || (live(source) && idle(source.wrapper)));
      let built;
      const build = async sm => {
        if (!currentSource() || sm.getCwd() !== workspace || sm.getSessionDir() !== sessionDir || !safeId(sm.getSessionId()) || sm.getHeader()?.parentSession ||
            (!create && (sm.getSessionId() !== id || sm.getSessionFile() !== row.path)) || (create && sm.getEntries().length)) refuse();
        const entries = sm.getEntries(), { runtime, models, getModel, gate } = closedModels(options);
        const saved = sm.getBranch().findLast(e => e.type === 'model_change');
        // Even a published filename is not permission to restore an arbitrary
        // tool-enabled, cloud, custom-extension or forked session under a new runtime.
        if (!create && (!saved || entries.some(e => e.type === 'custom' || e.type === 'custom_message' ||
          (e.type === 'model_change' && !getModel(e.provider, e.modelId)) ||
          (e.type === 'message' && !['assistant','user','system'].includes(e.message.role)) ||
          (e.type === 'message' && e.message.role === 'assistant' && (!getModel(e.message.provider, e.message.model) || e.message.content?.some(b => b.type === 'toolCall')))))) refuse();
        const { session, modelFallbackMessage } = await sdk.createAgentSession({ cwd: workspace, agentDir, sessionManager: sm,
          modelRuntime: runtime, model: saved ? getModel(saved.provider, saved.modelId) : models[0], scopedModels: models.map(model => ({ model })),
          thinkingLevel: sm.getBranch().findLast(e => e.type === 'thinking_level_change')?.thinkingLevel ?? 'off',
          resourceLoader: resources(sdk), tools: [], noTools: 'all', settingsManager: sdk.SettingsManager.inMemory({
            retry: { enabled: false, provider: { maxRetries: 0 } }, cacheWarming: 'off', compaction: { enabled: false, keepRecentTokens: 2048, reserveTokens: 4096 },
          }) });
        if (modelFallbackMessage || !currentSource() || session.modelRuntime !== runtime || session.sessionManager !== sm) { session.dispose(); refuse(); }
        constructed.set(session, { policyKey, runtime, sdk, gate }); built = session; return session;
      };
      const w = create ? await directory.createRegular('ferry', workspace, build) : directory.get(id) ?? await directory.open(id, row.path, undefined, build);
      if (!attachable(w, create ? w.sessionId : id) || (create && w.inner !== built)) refuse();
      await w.waitUntilReady();
      if (!currentSource() || !attachable(w, create ? w.sessionId : id) || directory.get(w.sessionId) !== w || !idle(w) || (!create && w.sessionFile !== row.path)) refuse();
      if (create) {
        w.inner.sessionManager.appendMessage({ role: 'user', content: [{ type:'text', text:'[Ferry] /new — session requested by the operator.' }], timestamp: Date.now() });
        w.inner.refreshContext(); w.inner.setSessionName('Ferry session');
        published.add(w.sessionId); directory.refreshIndex();
      }
      bind(w);
    }, true);
  }
  async function modelWork(kind, text, signal, act) {
    return exclusive(async current => {
      const s = selection, model = s.inner.model;
      const op = { kind, text, session: s.inner, model: model.id, routes: new Set(), sent: 0, signal: AbortSignal.any([signal, stopped.signal]),
        current: () => current() && selection === s && live(s) && noOtherWriters(s.wrapper) && s.inner.model.id === model.id };
      op.signal.throwIfAborted();
      // Cancel the exact provider request via its signal, NEVER Web's broad
      // send(abort), inner.abort(), clearQueue(), shutdown() or a replacement.
      return constructed.get(s.inner).gate.run(op, () => act(s.inner, op));
    });
  }
  return {
    state,
    info() {
      const w = !stopped.signal.aborted && live() ? selection.wrapper : null, stats = w?.inner.getSessionStats();
      return { id: w?.sessionId ?? null, name: w ? nameOf(w) : '', model: w?.inner.model.id ?? '', thinking: w?.inner.thinkingLevel ?? '',
        tokens: count(stats?.contextUsage?.tokens), contextWindow: count(stats?.contextUsage?.contextWindow), totalTokens: count(stats?.tokens.total) || null,
        userMessages: count(stats?.userMessages), assistantMessages: count(stats?.assistantMessages), persistent: !!w };
    },
    listSessions() {
      const rows = eligible(); if (!rows.length) return [];
      const archive = directory.archiveState(); if (!archive?.sessions || typeof archive.sessions !== 'object') refuse();
      const archived = new Set(filterSessionGroup(rows, archive, 'archived').map(r => r.id));
      return rows.flatMap(r => directory.get(r.id) === r.wrapper && (!r.wrapper || attachable(r.wrapper,r.id))
        ? [{ id: r.id, name: nameOf(r.wrapper), archived: archived.has(r.id) }] : []);
    },
    selectSession: id => navigate(id, false), createSession: () => navigate(undefined, true),
    disconnect: () => exclusive(() => bind(null), true),
    setArchived: (id, value) => exclusive(async () => {
      if (!find(id) || typeof value !== 'boolean') refuse();
      const updated = await ports.setArchived(id, value);
      if (!updated?.sessions || typeof updated.sessions !== 'object' || !filterSessionGroup([{ id }], updated, value ? 'archived' : 'active').length) refuse();
    }, true),
    rename: name => exclusive(() => { if (!safeName(name)) refuse(); selection.inner.setSessionName(name.trim()); directory.refreshIndex(); }),
    listModels: () => [...options.ids],
    setModel: id => exclusive(async () => { const m = selection.inner.modelRuntime.getModel(provider, id); if (!m) refuse(); await selection.inner.setModel(m, { persist: false }); if (!live() || selection.inner.model.id !== id) refuse(); }),
    thinkingLevels: () => live() ? selection.inner.getAvailableThinkingLevels() : [],
    setThinking: level => exclusive(() => { if (!selection.inner.getAvailableThinkingLevels().includes(level)) refuse(); selection.inner.setThinkingLevel(level, { persist: false }); }),
    run: (text, signal) => modelWork('prompt', text, signal, async (s, op) => {
      if (typeof text !== 'string' || !text.trim() || !text.isWellFormed() || Buffer.byteLength(text) > maxTextBytes || credentialLike(text)) refuse();
      const offset = s.messages.length;
      await s.prompt(text, { expandPromptTemplates: false });
      const tail = s.messages.slice(offset), final = tail.at(-1), users = tail.filter(m => m.role === 'user'), content = users[0]?.content;
      const admitted = Array.isArray(content) && content.length === 1 && content[0].type === 'text' ? content[0].text : content;
      if (!op.current() || op.sent !== 1 || users.length !== 1 || admitted !== text || final?.role !== 'assistant' ||
          final.provider !== provider || final.model !== op.model || final.api !== api) return failure('No confirmed local model answer.');
      if (op.signal.aborted) return { ...failure('Local request interrupted.'), interrupted: final.stopReason === 'aborted' };
      return finalReply(final);
    }),
    compact: signal => modelWork('compact', undefined, signal, async (s, op) => {
      const before = s.sessionManager.getLeafId();
      // SDK compact starts by aborting any current operation. Exclusive + idle
      // admission above must be synchronous with this call; never queue compaction.
      let result;
      try { result = await s.compact(); }
      catch (err) {
        if (!op.sent && !op.signal.aborted && ['Nothing to compact (session too small)', 'Already compacted'].includes(err?.message)) throw Error('Nothing to compact.');
        throw Error('Web compaction not confirmed.');
      }
      const entry = s.sessionManager.getLeafEntry();
      if (!op.current() || op.signal.aborted || !op.sent || op.routes.size !== op.sent || entry?.type !== 'compaction' || entry.id === before || entry.firstKeptEntryId !== result.firstKeptEntryId) refuse();
      return { tokensBefore: count(result.tokensBefore), estimatedTokensAfter: count(result.estimatedTokensAfter) };
    }),
    async close() { stopped.abort(); await drain; bind(null); },
  };
}
