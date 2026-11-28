// Exclusive in-memory Pi SDK session. Zones: Pi agent, local model authority.
import { join } from 'node:path';
import { createAgentSession, createExtensionRuntime, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions';
import { localPost, modelBinding } from './local.mjs';
import { failure, finalReply } from './views.mjs';

const system = `You are a local text assistant in Ferry. You have no tools or access to files. Return only the user-visible answer, never reasoning. When useful offer ordinary follow-ups in a footer, e.g. <!-- telegram_button [[{Details|Show details}{Shorter|Make it shorter}]] -->. A button is just a new user prompt, not approval or an operator command.`;
function resources() {
  const extensions = { extensions: [], errors: [], runtime: createExtensionRuntime() };
  return { getExtensions: () => extensions, getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }), getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }), getSystemPrompt: () => system, getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [], extendResources() {}, async reload() {} };
}

export async function createLocalSession(scratch, binding) {
  if (process.cwd() !== scratch || process.env.PI_CODING_AGENT_DIR !== scratch || process.env.HOME !== scratch || process.env.PI_OFFLINE !== '1') throw new Error('Isolated bootstrap required.');
  const { origin, id } = modelBinding(binding.origin, binding.id);
  const provider = 'ferry-local', baseUrl = `${origin}/v1`, api = 'openai-completions';
  const matches = m => m?.provider === provider && m.id === id && m.baseUrl === baseUrl && m.api === api;
  const runtime = await ModelRuntime.create({ authPath: join(scratch, 'auth.json'), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
  let owner;
  runtime.registerProvider(provider, { api, baseUrl, apiKey: 'local-only',
    models: [{ id, name: id, reasoning: false, input: ['text'], contextWindow: 32768, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, compat: { maxTokensField: 'max_tokens', supportsStore: false } }],
    streamSimple(model, context, options) {
      const current = owner;
      if (!current || current.signal.aborted || current.issued || !matches(model) || options?.sessionId !== sessionId) throw new Error('Unowned provider request.');
      current.issued = true;
      // Delegate request construction, stream parsing and reasoning separation to Pi. Replace ONLY the network boundary.
      return streamSimple(model, context, { ...options, maxRetries: 0, cacheRetention: 'none', fetch: async (url, init) => {
        if (owner !== current || current.sent || current.signal.aborted || String(url) !== `${baseUrl}/chat/completions` || init?.method !== 'POST' || typeof init.body !== 'string') throw new Error('Provider destination refused.');
        const payload = JSON.parse(init.body);
        if (payload.model !== id || !payload.stream || payload.tools?.length || Buffer.byteLength(init.body) > 2 * 1024 * 1024) throw new Error('Local request exceeds allowed scope.');
        current.sent = true;
        const signal = AbortSignal.any([current.signal, ...(init.signal ? [init.signal] : []), AbortSignal.timeout(120000)]);
        const data = await localPost(origin, '/v1/chat/completions', init.body, { signal, accept: 'text/event-stream', limit: 4 * 1024 * 1024 });
        return new Response(data, { headers: { 'Content-Type': 'text/event-stream' } });
      } });
    },
  });
  const model = runtime.getModel(provider, id);
  if (!matches(model)) throw new Error('Local model unavailable.');
  const { session, modelFallbackMessage } = await createAgentSession({ modelRuntime: runtime, model, scopedModels: [{ model }],
    thinkingLevel: 'off', cwd: scratch, agentDir: scratch, tools: [], noTools: 'all', resourceLoader: resources(),
    sessionManager: SessionManager.inMemory(scratch), settingsManager: SettingsManager.inMemory({
      retry: { enabled: false, provider: { maxRetries: 0 } }, compaction: { enabled: false }, cacheWarming: 'off',
    }) });
  const sessionId = session.sessionId;
  const ready = () => !modelFallbackMessage && session.sessionId === sessionId && !session.sessionFile && matches(session.model) && session.getActiveToolNames().length === 0;
  if (!ready()) { session.dispose(); throw new Error('Exclusive local session unavailable.'); }
  return {
    state: () => !ready() ? 'unavailable' : !session.isIdle ? 'busy' : owner ? 'starting' : 'idle',
    async run(text, signal) {
      if (owner || !session.isIdle || !ready() || signal.aborted) throw new Error('Session unavailable.');
      const current = { signal, issued: false, sent: false };
      owner = current;
      const abort = () => { if (owner === current && session.sessionId === sessionId && !session.isIdle) void session.abort().catch(() => {}); };
      signal.addEventListener('abort', abort, { once: true });
      const offset = session.messages.length;
      try {
        await session.prompt(text, { expandPromptTemplates: false });
        const tail = session.messages.slice(offset), final = tail.at(-1);
        const users = tail.filter(m => m.role === 'user');
        const content = users[0]?.content;
        const admitted = Array.isArray(content) && content.length === 1 && content[0].type === 'text' ? content[0].text : content;
        if (owner !== current || !ready() || !current.sent || users.length !== 1 || admitted !== text || final?.role !== 'assistant' || final.provider !== provider || final.model !== id || final.api !== api) return failure('No confirmed local model answer.');
        if (final.stopReason === 'aborted') return { ...failure('Local turn interrupted.'), interrupted: true };
        if (final.stopReason === 'error') return failure('No confirmed local model answer; request was not retried.');
        return finalReply(final);
      } finally { signal.removeEventListener('abort', abort); owner = undefined; }
    },
    close() { session.dispose(); },
  };
}
