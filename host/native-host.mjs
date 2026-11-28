// Adapter for one native Telegram runtime and real, independently owned Web sessions.
// No Bot API, file conversion, queue, rendering or menu implementation lives here.
import { randomUUID } from 'node:crypto';

export const FORWARDED_EVENTS = [
  'input', 'before_agent_start', 'model_select', 'thinking_level_select',
  'session_before_compact', 'session_compact', 'session_compact_failed',
  'agent_start', 'turn_start', 'turn_end', 'agent_end', 'agent_before_settle', 'agent_settled',
  'message_start', 'message_update', 'message_end',
  'tool_execution_start', 'tool_execution_update', 'tool_execution_end',
  'ui_prompt_start', 'ui_prompt_end',
];
const DELEGATED = new Set(['sendMessage', 'sendUserMessage', 'exec', 'getCommands', 'getAllTools', 'getActiveTools', 'setActiveTools', 'getThinkingLevel', 'setThinkingLevel', 'setModel', 'getSettings', 'setSessionName', 'getSessionName', 'appendEntry', 'setLabel']);

export function createNativeHost({ getSession, newSession, navigate, keepAlive, diagnostics, report = () => {} }) {
  const clients = new Map();
  const tools = new Map();
  const commands = new Map();
  let binding = null;
  let epoch = 0;
  let events = new Map();
  let ready = false;
  let nativeStatus;
  let buffered = [];
  let releaseLease = () => {};
  const same = id => binding?.id === id;
  const publishStatus = () => {
    for (const client of clients.values()) {
      const text = same(client.id)
        ? nativeStatus || (ready ? 'Telegram: selected; waiting for bridge status' : 'Telegram: connecting…')
        : 'Telegram: not connected to this session';
      try { client.ctx.ui.setStatus('telegram', text); } catch { report(); }
    }
  };
  const projectUi = (ctx, snapshot) => new Proxy(ctx.ui, { get(target, key) {
    if (key === 'theme') {
      try { return (snapshot && clients.get(snapshot.id)?.ctx.ui.theme) || target.theme || { fg: (_color, text) => text }; }
      catch { return { fg: (_color, text) => text }; }
    }
    if (key === 'setStatus') return (name, text) => {
      if (name !== 'telegram') return target.setStatus(name, text);
      if (snapshot !== binding) return; // Late callbacks from a previous selection cannot repaint the new one.
      nativeStatus = text;
      publishStatus();
    };
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const installTools = (client) => {
    for (const [name, definition] of tools) {
      client.pi.registerTool({
        ...definition,
        exposure: same(client.id) ? (definition.exposure || 'direct') : 'hidden',
        async execute(...args) {
          if (clients.get(client.id) !== client || !same(client.id) || !ready) throw Error('This session is not the active Telegram session.');
          const current = tools.get(name);
          if (!current) throw Error('Native Telegram tool unavailable.');
          const inputCtx = args[4];
          return current.execute(...args.slice(0, 4), facade(inputCtx, binding));
        },
      });
    }
  };
  const installCommands = client => {
    for (const [name] of commands) {
      if (client.statusRegistered && name === 'telegram-status') continue;
      client.pi.registerCommand(name, {
        description: `Native service-owned Telegram command: ${name}`,
        async handler(args, ctx) {
          if (name === 'telegram-status') { ctx.ui.notify(await diagnostics(args.includes('--debug')), 'info'); return; }
          if (clients.get(client.id) !== client || !same(client.id)) throw Error('Telegram is service-owned. Select this session with /sessions in Telegram.');
          if (['telegram-connect', 'telegram-setup', 'telegram-disconnect'].includes(name)) throw Error('Transport and pairing are service-owned. Use /sessions or /disconnect in Telegram.');
          return commands.get(name).handler(args, facade(ctx, binding));
        },
      });
    }
  };
  function facade(controlCtx, snapshot) {
    if (!snapshot) return new Proxy(controlCtx, { get(target, key) {
      if (key === 'ui') return projectUi(controlCtx, snapshot);
      if (key === 'newSession') return async () => { await newSession(); return { cancelled: false }; };
      return Reflect.get(target, key);
    } });
    return new Proxy(controlCtx, { get(target, key) {
      if (key === 'ui') return projectUi(controlCtx, snapshot);
      if (binding !== snapshot || !clients.has(snapshot.id)) throw Error('Selected Web session binding is unavailable.');
      const session = snapshot.session;
      const inner = session.inner;
      if (key === 'sessionManager') return inner.sessionManager;
      if (key === 'cwd') return session.cwd;
      if (key === 'mode') return 'rpc';
      if (key === 'hasUI') return true;
      if (key === 'modelRegistry') return clients.get(snapshot.id)?.ctx.modelRegistry || Reflect.get(target, key);
      if (key === 'model') return inner.model;
      if (key === 'thinkingLevel') return inner.thinkingLevel;
      if (key === 'scopedModels') return inner.scopedModels;
      if (key === 'isIdle') return () => !session.isRunning();
      if (key === 'hasPendingMessages') return () => inner.pendingMessageCount > 0;
      if (key === 'abort') return () => inner.abort();
      if (key === 'compact') return options => { void inner.compact(options?.customInstructions).then(options?.onComplete, options?.onError).catch(report); };
      if (key === 'getContextUsage') return () => inner.getContextUsage();
      if (key === 'getSystemPrompt') return () => inner.systemPrompt;
      if (key === 'isProjectTrusted') return () => inner.settingsManager.isProjectTrusted();
      if (key === 'newSession') return async () => {
        if (binding !== snapshot || session.isRunning()) throw Error('Telegram session changed or is busy.');
        await newSession();
        return { cancelled: false };
      };
      if (key === 'switchSession') return async path => { await navigate({ path }); return { cancelled: false }; };
      return Reflect.get(target, key);
    } });
  }
  const dispatch = async (event, ctx, snapshot = binding) => {
    let result;
    for (const handler of events.get(event.type) || []) {
      const next = await handler(event, facade(ctx, snapshot));
      if (next !== undefined) {
        result = next;
        if (event.type === 'before_agent_start' && next.systemPrompt !== undefined) event.systemPrompt = next.systemPrompt;
        if (event.type === 'input' && next.action === 'handled') break;
      }
    }
    return result;
  };
  return {
    get binding() { return binding; },
    get tools() { return tools; },
    get isReady() { return ready; },
    hasClient(id) { return clients.has(id); },
    register(pi, ctx, { statusRegistered = false } = {}) {
      const id = ctx.sessionManager.getSessionId();
      const client = { id, pi, ctx, statusRegistered };
      clients.set(id, client);
      installTools(client);
      installCommands(client);
      publishStatus();
      return () => { if (clients.get(id) === client) clients.delete(id); };
    },
    async forward(id, event, ctx, api) {
      const client = clients.get(id);
      if (!same(id) || !client || (api && api !== client.pi)) return;
      if (!ready) {
        if (['before_agent_start', 'input', 'turn_end', 'agent_before_settle', 'session_before_compact'].includes(event.type)) return;
        if (buffered.length < 4096 || event.type !== 'message_update') buffered.push({ event: structuredClone(event), ctx, client });
        return;
      }
      return dispatch(event, ctx);
    },
    select(session) {
      ready = false;
      nativeStatus = undefined;
      releaseLease();
      const id = session?.sessionId;
      buffered = [];
      binding = session ? { id, get session() { const live = getSession(id); if (!live) throw Error('Selected session disappeared.'); return live; }, token: randomUUID() } : null;
      for (const client of clients.values()) installTools(client);
      if (session) {
        releaseLease = keepAlive?.(session, () => same(id)) ?? (() => {});
      } else releaseLease = () => {};
      publishStatus();
    },
    createApi(pi) {
      events = new Map();
      tools.clear();
      commands.clear();
      const generation = ++epoch;
      const snapshot = binding;
      const guard = () => { if (generation !== epoch || snapshot !== binding) throw Error('Stale native Telegram host generation.'); };
      return new Proxy(pi, { get(target, key) {
        if (key === 'on') return (name, handler) => {
          if (FORWARDED_EVENTS.includes(name)) {
            const list = events.get(name) || [];
            list.push(handler); events.set(name, list);
            return () => { const index = list.indexOf(handler); if (index >= 0) list.splice(index, 1); };
          }
          return pi.on(name, (event, ctx) => handler(event, facade(ctx, snapshot)));
        };
        if (key === 'registerTool') return definition => {
          tools.set(definition.name, definition);
          pi.registerTool(definition);
          for (const client of clients.values()) installTools(client);
        };
        if (key === 'registerCommand') return (name, definition) => {
          commands.set(name, definition);
          pi.registerCommand(name, { ...definition, handler: (args, ctx) => definition.handler(args, facade(ctx, snapshot)) });
          for (const client of clients.values()) installCommands(client);
        };
        if (DELEGATED.has(key)) return (...args) => {
          guard();
          const client = snapshot && clients.get(snapshot.id);
          if (snapshot && !client) throw Error('Selected Web session binding is unavailable.');
          // Only the native, token-checked replacement gateway belongs to the controller.
          if (key === 'sendUserMessage' && typeof args[0] === 'string' && /^\/telegram-connect --internal new [\da-f-]+$/i.test(args[0]) && args[1]?.expandPromptTemplates) return target[key](...args);
          if (!client && ['sendMessage', 'sendUserMessage', 'exec'].includes(key)) throw Error('Select a session first.');
          const api = client?.pi || target;
          return api[key](...args);
        };
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      } });
    },
    async connected() {
      // Attach to an already running Web session without restarting or interrupting it.
      if (binding?.session.isRunning() && !buffered.some(item => item.event.type === 'agent_start')) {
        const client = clients.get(binding.id);
        if (client) await dispatch({ type: 'agent_start' }, client.ctx);
      }
      const pending = buffered;
      buffered = [];
      for (const item of pending) {
        if (clients.get(item.client.id) === item.client) await dispatch(item.event, item.ctx);
      }
      const client = binding && clients.get(binding.id);
      if (client) {
        const direct = [...tools.values()].filter(tool => tool.defaultActive !== false && (!tool.exposure || ['direct', 'model-only'].includes(tool.exposure))).map(tool => tool.name);
        client.pi.setActiveTools([...new Set([...client.pi.getActiveTools(), ...direct])]);
      }
      ready = true;
      publishStatus();
    },
    async command(name, args, ctx) {
      const command = commands.get(name);
      if (!command) throw Error('Native Telegram command unavailable.');
      return command.handler(args, facade(ctx, binding));
    },
    stop() {
      ready = false; releaseLease(); buffered = []; binding = null; epoch += 1;
      for (const client of clients.values()) installTools(client);
      nativeStatus = undefined;
      publishStatus();
    },
  };
}
