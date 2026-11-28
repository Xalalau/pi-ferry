// Single local inference authority. Zones: SDK provider registration, dispatch and network fencing.
import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import { contentText, lazyStream, normalizeContext } from '@earendil-works/pi-ai';
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions';
import { credentialLike, localPost, modelOptions } from './local.mjs';

const provider = 'ferry-local', api = 'openai-completions';
const summaryId = /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
const refuse = () => { throw new Error('Unowned provider request.'); };
function userText(message) {
  if (message?.role !== 'user') return;
  const c = message.content;
  return typeof c === 'string' ? c : c?.length === 1 && c[0].type === 'text' ? c[0].text : undefined;
}

// Storage/host independent. A Web host can supply its own closed model registry; it
// need not construct a ModelRuntime or discover any profile to use this same gate.
export function localInference(binding) {
  const { origin, ids, reasoningIds } = modelOptions(binding.origin, binding.ids, binding.reasoningIds);
  const baseUrl = `${origin}/v1`, scope = new AsyncLocalStorage();
  const matches = model => model?.provider === provider && ids.includes(model.id) && model.baseUrl === baseUrl && model.api === api;
  const models = Object.freeze(ids.map(id => Object.freeze({ id, name: id, provider, api, baseUrl,
    input: Object.freeze(['text']), contextWindow: 32768, maxTokens: 4096, reasoning: reasoningIds.includes(id),
    thinkingLevelMap: Object.freeze({ off: 'none', minimal: null }),
    compat: Object.freeze({ maxTokensField: 'max_tokens', supportsStore: false, thinkingFormat: 'openai', supportsReasoningEffort: true }),
    cost: Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }) })));
  return { models, matches, run: (op, fn) => scope.run(op, fn),
    streamSimple(model, suppliedContext, options) {
      const context = normalizeContext(suppliedContext);
      // Do not borrow an ambient busy flag. Both the asynchronous SDK call chain and the
      // still-selected session/operation must own this exact model, including on late fetch.
      const op = scope.getStore();
      const valid = () => op && op.current() && !op.signal.aborted && !options?.signal?.aborted && matches(model) &&
        model.id === op.model && matches(op.session.model) && op.session.model.id === op.model &&
        (options?.reasoning ?? 'off') === op.session.thinkingLevel;
      if (!valid() || !(options?.signal instanceof AbortSignal)) refuse();
      const route = options.sessionId, last = userText(context.messages.at(-1));
      if (op.kind === 'prompt') {
        if (route !== op.session.sessionId || !op.session.isStreaming || op.session.isCompacting || op.routes.size ||
            typeof last !== 'string' || last !== op.text) refuse();
      } else {
        // Public compact() sends a fresh routing UUID per summary (two on a split turn),
        // not the transcript ID. Only an expressly owned *manual* compact may do this.
        if (op.kind !== 'compact' || op.session.isStreaming || !op.session.isCompacting || options.cacheRetention !== 'none' ||
            context.messages.length !== 2 || context.messages[0].role !== 'system' || !last ||
            typeof route !== 'string' || !summaryId.test(route) || route === op.session.sessionId ||
            op.routes.has(route) || op.routes.size >= 2 || (op.sdkSignal && op.sdkSignal !== options.signal)) refuse();
        op.sdkSignal = options.signal;
      }
      op.routes.add(route);
      let sent = false;
      // No inherited request hooks, headers, env, auth, cache keys, fetch or providers.
      const pinned = models.find(m => m.id === op.model);
      const requestSignal = AbortSignal.any([op.signal, options.signal, AbortSignal.timeout(120000)]);
      const maxTokens = Math.min(options.maxTokens ?? pinned.maxTokens, pinned.maxTokens);
      if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) refuse();
      const stream = streamSimple(pinned, context, { signal: requestSignal, maxTokens,
        reasoning: options.reasoning, apiKey: 'local-only', env: {}, maxRetries: 0, cacheRetention: 'none',
        onProviderStreamEvent: chunk => { if (!valid() || (chunk?.model && chunk.model !== op.model)) refuse(); },
        fetch: async (url, init) => {
          if (!valid() || sent || String(url) !== `${baseUrl}/chat/completions` || init?.method !== 'POST' ||
              typeof init.body !== 'string' || Buffer.byteLength(init.body) > 2 * 1024 * 1024) refuse();
          const payload = JSON.parse(init.body);
          if (payload.model !== op.model || payload.stream !== true || payload.tools?.length || payload.functions || payload.tool_choice) refuse();
          sent = true; op.sent++;
          const signal = init.signal ? AbortSignal.any([requestSignal, init.signal]) : requestSignal;
          const data = await localPost(origin, '/v1/chat/completions', init.body, { signal, accept: 'text/event-stream', limit: 4 * 1024 * 1024 });
          if (!valid()) refuse();
          return new Response(data, { headers: { 'Content-Type': 'text/event-stream' } });
        } });
      if (op.kind === 'prompt') return stream;
      // Pi checks tool calls and incomplete summaries. Also reject a nominal stop with
      // only reasoning/whitespace, BEFORE compact() replaces good context with it.
      return lazyStream(model, async () => {
        const msg = await stream.result(), text = contentText(msg.content);
        if (!valid() || msg.stopReason !== 'stop' || !text.trim() || !text.isWellFormed() ||
            Buffer.byteLength(text) > 65536 || credentialLike(text) || /<\/?(?:think|thinking|reasoning)\b/i.test(text)) refuse();
        return stream;
      });
    },
  };
}

export async function localProvider(scratch, binding) {
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
  const gate = localInference(binding);
  const runtime = await ModelRuntime.create({ authPath: join(scratch, 'auth.json'), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
  runtime.registerProvider(provider, { api, baseUrl: gate.models[0].baseUrl, apiKey: 'local-only', models: gate.models, streamSimple: gate.streamSimple });
  const models = gate.models.map(({ id }) => runtime.getModel(provider, id));
  if (!models.every(gate.matches)) throw new Error('Local model unavailable.');
  return { ...gate, runtime, models };
}
