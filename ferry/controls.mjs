// Ferry claim/delivery ports for the fork's native controls. Zones: Ferry admission, Pi agent.
// Donor trace: host/owner-controls + navigation (directory/numbering); commands (routing,
// confirmations, next); menu-{status,model,thinking,settings,queue} (presenters/callbacks).
// The singleton numeric target is a local presenter key, NOT operator or transport authority.
import { randomBytes } from 'node:crypto';
import { ownerControls } from '../host/owner-controls.mjs';
import { sessionGroup } from '../host/navigation.mjs';
import { SESSION_ID } from '../host/core.mjs';
import { buildTelegramCommandAction, executeTelegramCommandAction, createTelegramCommandHandler,
  handleTelegramNewConfirmationCallback, handleTelegramCompactConfirmationCallback,
  handleTelegramAbortCommand, handleTelegramStopCommand, handleTelegramNextCommand } from '../dist/lib/commands.js';
import { buildTelegramModelMenuState, buildTelegramModelMenuRenderPayload, buildTelegramModelCallbackPlan } from '../dist/lib/menu-model.js';
import { buildTelegramThinkingMenuRenderPayload, handleTelegramThinkingMenuCallbackAction } from '../dist/lib/menu-thinking.js';
import { buildTelegramSettingsMenuText, buildTelegramSettingsMenuReplyMarkup, handleTelegramSettingsMenuCallbackAction } from '../dist/lib/menu-settings.js';
import { createTelegramQueueMenuRuntime } from '../dist/lib/menu-queue.js';
import { createTimeInjectionRuntime } from '../dist/lib/time-injection.js';
import { credentialLike } from './local.mjs';
import { catalogue, controlCommand, failure, nativeView, plainNative, statusPayload } from './views.mjs';

const key = () => randomBytes(16).toString('hex');
const ttl = 5 * 60_000;
const fixed = new Map(Object.entries({ 'menu:model': '/model', 'menu:thinking': '/thinking', 'menu:queue': '/queue',
  'menu:settings': '/settings', 'settings:list': '/settings', 'menu:back': '/start' }));
const detached = 'No selected session. Use /sessions or /new.';
const stale = 'This choice expired or its session changed. Open the menu again.';
const cleanName = value => typeof value === 'string' && value.isWellFormed() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) && !credentialLike(value) && Buffer.byteLength(value) <= 80;
const modelId = id => typeof id === 'string' && /^[a-z\d][a-z\d.:/_-]{0,127}$/i.test(id) && !credentialLike(id);
const message = { message_id: 1, chat: { type: 'private', id: 1 }, from: { id: 1, is_bot: false } };
const noop = () => {};
const cannot = () => { throw Error('Operation refused or session unavailable.'); };

export function createControls(pi, { now = () => performance.now() } = {}) {
  let selected, snapshot, navigation, nav, offered = new Map();
  const prompts = new Map(), timeModes = new Map();
  const info = () => pi.info?.() ?? {};
  const currentId = () => info().id;
  function clearSelection() { snapshot = undefined; navigation = undefined; offered.clear(); prompts.clear(); selected = undefined; }
  function source() {
    const i = info();
    if ((selected?.id ?? null) !== (i.id ?? null)) { clearSelection(); if (i.id) selected = { id: i.id, name: cleanName(i.name) && i.name || 'Untitled' }; }
    return selected ?? null;
  }
  function beforeTurn() { source(); offered.clear(); navigation = undefined; snapshot = undefined; }
  function turnText(text) {
    const clock = timeModes.get(currentId());
    const line = clock?.runtime.resolveLine(1);
    return line ? `[time] ${line}\n${text}` : text;
  }
  // Separate namespace and custody from /pick. Preserve other answers when consuming one
  // footer, but never replay siblings, exceed Ferry's 64-menu bound or cross a selection.
  function finalMenu(result, origin) {
    if (!result.inline_keyboard || origin !== currentId()) return { text: result.text, ...(result.error && { error: true }) };
    const group = new Map(), token = key(), at = now();
    for (const [id, menu] of prompts) if (menu.expires <= at) prompts.delete(id);
    if (prompts.size >= 64) prompts.delete(prompts.keys().next().value);
    const inline_keyboard = result.inline_keyboard.map(row => row.map(({ text, prompt }) => {
      if (typeof prompt !== 'string' || Buffer.byteLength(prompt) > 4096 || group.size >= 16) cannot();
      const ref = 'ferry:follow:' + token + ':' + key(); group.set(ref, prompt);
      return { text, prompt: ref };
    }));
    prompts.set(token, { origin, group, expires: at + 86400000 });
    return { text: result.text, inline_keyboard };
  }
  function followUp(text) {
    source(); const token = /^ferry:follow:([a-f0-9]{32}):[a-f0-9]{32}$/.exec(text)?.[1], menu = prompts.get(token);
    if (!menu || menu.origin !== currentId() || menu.expires <= now() || !menu.group.has(text)) return;
    prompts.delete(token); return menu.group.get(text);
  }
  const directory = async group => {
    const rows = await pi.listSessions();
    if (!Array.isArray(rows) || rows.length > 1024 || new Set(rows.map(x => x.id)).size !== rows.length) cannot();
    return rows.filter(row => {
      if (typeof row.id !== 'string' || !SESSION_ID.test(row.id) || credentialLike(row.id) || typeof row.archived !== 'boolean') cannot();
      return row.archived === (group === 'archived');
    }).map(row => ({ id: row.id, name: cleanName(row.name) && row.name || 'Untitled' }));
  };
  // Reuse the service's actual category, page, revalidation and deferred navigation flow.
  // Only confirmed Ferry command jobs enter here. Plain numbers in model prompts never do.
  function navigator() { return ownerControls({ ownerId: 1, now, selected: source, live: noop,
    runtime: () => ({ assertOwner: nav.check, afterRemoval(_execution, act) { nav.pending = () => act(nav.check); }, catalogue: () => catalogue }),
    list: async group => { const rows = await directory(group); nav.check(); nav.rows = rows; nav.group = group; return rows; },
    navigate: async target => {
      nav.guard();
      // The native typed picker accepts a unique prefix. An opaque button is stricter:
      // even if the vanished ID became a prefix of a different row, never retarget it.
      if (nav.expectId && target?.id !== nav.expectId) cannot();
      if (target && target.id !== currentId()) await pi.selectSession(target.id);
      else if (!target && currentId()) await pi.disconnect();
      if ((currentId() ?? null) !== (target?.id ?? null)) cannot();
      nav.done = true;
      nav.text = target ? `Connected to ${target.name}.` : 'Disconnected. Conversation preserved in the Ferry directory. Use /sessions or /new.';
    }, enqueue: work => { nav.effect = work(); },
    reply: async text => { nav.texts.push(text); }, report: () => { nav.error = true; },
  }); }

  async function command(text, ctx) {
    source(); const origin = currentId();
    const check = () => { ctx.signal.throwIfAborted(); if (currentId() !== origin) cannot(); };
    const guard = () => { check(); if (!['idle', 'detached'].includes(pi.state()) || ctx.busy || ctx.queued !== 0) throw Error('Idle session and empty queue required.'); };
    const attached = () => { if (!origin) throw Error(detached); };
    const scope = () => { const i = info(); return [i.id, i.model, i.thinking, i.name].map(v => v ?? null).join('\u0000'); };
    const picks = new Map();
    const ticket = op => { if (picks.size >= 16) cannot(); const cmd = `/pick ${key()}`; picks.set(cmd, { op, scope: scope(), expires: now() + ttl }); return cmd; };
    const project = op => data => fixed.get(data) ?? op?.(data);
    const render = (payload, cb) => nativeView(payload.text, payload.replyMarkup, project(cb));
    const levels = () => pi.thinkingLevels?.() ?? [];
    const model = id => { if (!modelId(id)) cannot(); return { id, provider: 'ferry-local', reasoning: id === info().model && levels().some(x => x !== 'off') }; };
    const activeModel = () => info().model ? model(info().model) : undefined;
    function status() {
      if (pi.state() === 'detached') return { text: detached, inline_keyboard: [[{ text: 'Sessions', command: '/sessions' }], [{ text: 'New session', command: '/new' }]] };
      const result = render(statusPayload(info(), pi.state(), ctx.busy, ctx.queued, activeModel()));
      if (pi.state() !== 'idle' || ctx.busy) result.text += `\nLocal session: ${pi.state()}${ctx.busy ? ' (busy or settling)' : ''}.`;
      return result;
    }
    function models(state) {
      attached();
      if (!state) {
        const ids = pi.listModels();
        if (!Array.isArray(ids) || ids.length > 128 || !ids.every(modelId)) cannot();
        state = buildTelegramModelMenuState({ chatId: 1, activeModel: activeModel(), availableModels: ids.map(model),
          configuredScopedModelPatterns: [], cliScopedModelPatterns: [] }); // CLI pins, not writable/global SDK patterns.
      }
      return render(buildTelegramModelMenuRenderPayload(state, activeModel()), data =>
        !['model:scope-enable', 'model:scope-disable'].includes(data) && ticket({ kind: 'model', data, state }));
    }
    function thinking() {
      attached(); if (!activeModel()?.reasoning) return { text: 'This model has no reasoning controls.' };
      return render(buildTelegramThinkingMenuRenderPayload(activeModel(), info().thinking), data => {
        const level = data.slice('thinking:set:'.length);
        return data.startsWith('thinking:set:') && levels().includes(level) && ticket({ kind: 'thinking', level });
      });
    }
    function timeMode() { return timeModes.get(origin)?.mode ?? 'hidden'; }
    async function settings(data) {
      attached();
      const draw = (text, markup) => nativeView(text, markup, project(value => /^settings:(open|set):time-injection(?::(?:always|interval|hidden))?$/.test(value) && ticket({ kind: 'settings', data: value })));
      if (!data) return draw(buildTelegramSettingsMenuText(), buildTelegramSettingsMenuReplyMarkup(false, 'html', 'manual', timeMode()));
      let view;
      await handleTelegramSettingsMenuCallbackAction('claim', data, {
        getTimeInjectionMode: timeMode, setTimeInjectionMode: async mode => {
          guard(); if (mode === 'hidden') timeModes.delete(origin);
          else {
            if (!timeModes.has(origin) && timeModes.size >= 1024) cannot();
            timeModes.set(origin, { mode, runtime: createTimeInjectionRuntime({ getConfig: () => ({ injectionMode: mode, timezone: 'UTC', interval: 3600000 }) }) });
          }
        }, updateSettingsMessage: async (text, rows) => { view = draw(text, rows); }, answerCallbackQuery: noop,
      });
      return view;
    }
    async function hostCommand(name, args, choose) {
      const group = sessionGroup(args);
      const page = /^page ([1-9]\d{0,3})$/.exec(args);
      if (name === 'sessions' && args.startsWith('page') && (!page || !snapshot || snapshot.expires <= now())) return failure('Open /sessions active or /sessions archived for a current page.');
      if (choose && (!snapshot || snapshot.expires <= now() || snapshot.group !== choose.group)) return failure(stale);
      const changing = name === 'disconnect' || (name === 'sessions' && args && !group && !page);
      if (changing) guard();
      const call = nav = { check, guard, texts: [], expectId: choose?.id };
      navigation ??= navigator();
      try {
        await navigation({ message: { ...message, text: `/${name}${args ? ' ' + args : ''}` } }, { assertCurrent: check });
        if (call.error) cannot();
        call.pending?.(); await call.effect;
        if (call.done) { clearSelection(); return { text: call.text }; }
        if (name === 'help') return { text: call.texts[0] + '\n\n/sessions active or /sessions archived · /sessions page 2 · /sessions 1 or /sessions <ID>\n/name <name> · /queue clear' };
        const text = call.texts.join('\n\n');
        if (name !== 'sessions' || changing) return failure(text || 'Session choice unavailable.');
        if (!args) {
          snapshot = undefined;
          const rows = [['Active', '/sessions active'], ['Archived', '/sessions archived']].map(([text, command]) => [{ text, command }]);
          if (origin && pi.setArchived) {
            const isArchived = (await directory('archived')).some(x => x.id === origin); check();
            rows.push([{ text: isArchived ? 'Restore selected session' : 'Archive selected session', command: ticket({ kind: 'archive', before: isArchived }) }]);
          }
          return { text: text.split('\n\nReply')[0], inline_keyboard: rows };
        }
        if (group) snapshot = { group, rows: call.rows, expires: now() + ttl };
        if (!snapshot || !text.startsWith(group === 'archived' || snapshot.group === 'archived' ? 'Archived sessions' : 'Active sessions')) return failure(text);
        snapshot.expires = now() + ttl; // Same displayed-page TTL as the native numbered snapshot.
        const index = page ? Number(page[1]) - 1 : 0, offset = index * 12;
        const rows = [], current = new Set(call.rows.map(x => x.id));
        snapshot.rows.slice(offset, offset + 12).forEach((row, i) => {
          if (!current.has(row.id)) return;
          if (!rows.length || rows.at(-1).length === 4) rows.push([]);
          rows.at(-1).push({ text: String(offset + i + 1), command: ticket({ kind: 'select', id: row.id, group: snapshot.group }) });
        });
        const pager = [];
        if (index) pager.push({ text: 'Previous', command: `/sessions page ${index}` });
        if (offset + 12 < snapshot.rows.length) pager.push({ text: 'Next', command: `/sessions page ${index + 2}` });
        if (pager.length) rows.push(pager);
        return { text: text.replace('Reply with a number or ID', 'Use /sessions <number or ID>'), ...(rows.length && { inline_keyboard: rows }) };
      } finally { nav = undefined; }
    }
    // The fork schedules confirmation rendering separately. Join its actual effect receipt;
    // translating the owned question doesn't grant confirmation until the scoped ticket returns.
    async function confirm(kind) {
      guard(); if (kind === 'compact') attached();
      let view; const settled = Promise.withResolvers();
      const handler = createTelegramCommandHandler({ beginCommandEffectWork: () => ({ settle: settled.resolve }), assertExecutionCurrent: check,
        sendInteractiveMessage: cannot, confirmations: { async openConfirmation(req, owned) {
          check(); view = { text: req.question, inline_keyboard: [[{ text: req.confirmLabel, command: ticket({ kind, data: owned.confirmedData }) },
            { text: req.cancelLabel, command: ticket({ kind, data: owned.cancelledData }) }]] }; return { ok: true };
        } } });
      await handler(kind, message, {});
      if (await settled.promise !== 'settled' || !view) cannot(); return view;
    }
    async function pick(op) {
      guard();
      if (op.kind === 'select') return hostCommand('sessions', op.id, op);
      if (op.kind === 'archive') {
        attached(); const archived = (await directory('archived')).some(x => x.id === origin);
        if (archived !== op.before) return failure(stale); guard(); await pi.setArchived(origin, !archived); check();
        clearSelection(); return { text: archived ? 'Selected session restored.' : 'Selected session archived.' };
      }
      if (op.kind === 'thinking') {
        attached(); if (!levels().includes(op.level)) return failure(stale);
        let pending, view;
        await handleTelegramThinkingMenuCallbackAction('claim', `thinking:set:${op.level}`, activeModel(), {
          setThinkingLevel: level => { guard(); pending = pi.setThinking(level); }, getCurrentThinkingLevel: () => info().thinking,
          updateThinkingMenuMessage: async () => { await pending; check(); view = thinking(); }, answerCallbackQuery: noop,
        });
        return view ?? failure('Thinking unavailable.');
      }
      if (op.kind === 'settings') return settings(op.data);
      if (op.kind === 'model') {
        const plan = buildTelegramModelCallbackPlan({ data: op.data, state: op.state, activeModel: activeModel(), currentThinkingLevel: info().thinking, isIdle: true, canRestartBusyRun: false, hasActiveToolExecutions: false });
        if (plan.kind === 'switch-model' && plan.mode === 'idle') {
          if (!pi.listModels().includes(plan.selection.model.id)) return failure(stale);
          await pi.setModel(plan.selection.model.id); check(); return models();
        }
        if (plan.kind === 'update-menu' || plan.kind === 'refresh-status') return models(op.state);
        return { text: plan.text ?? 'No change.' };
      }
      if (!['new', 'compact'].includes(op.kind)) cannot();
      let result;
      const callback = op.kind === 'new' ? handleTelegramNewConfirmationCallback : handleTelegramCompactConfirmationCallback;
      // Ferry's exact one-use ticket substitutes for Delivery's accepted native dialog.
      await callback({ id: 'claim', data: op.data, message }, { assertCurrent: () => ctx.signal.throwIfAborted(), answerCallbackQuery: noop, deleteMessage: noop,
        editInteractiveMessage: async (_c, _m, html) => { result = { text: plainNative(html) }; },
        runNew: async () => { guard(); await pi.createSession(); if (!currentId() || currentId() === origin) cannot(); clearSelection(); result = { text: 'New session started.' }; },
        runCompact: async () => { guard(); attached(); const stats = await pi.compact(ctx.signal); check(); result = { text: `Compaction completed.${Number.isSafeInteger(stats?.tokensBefore) ? ` Tokens before: ${stats.tokensBefore}.` : ''}` }; },
      }, { accepted: true, callbackData: op.data });
      return result;
    }
    async function queue(args) {
      if (args === 'clear') return { text: `${clearCount(ctx.cleared)} Waiting at claim: ${ctx.queued}.` };
      if (args) return failure('Use /queue or /queue clear.');
      if (ctx.queued) return { text: `Waiting turns: ${ctx.queued}. /queue clear cancels only waiting work.`, inline_keyboard: [[{ text: '⬆️ Main menu', command: '/start' }], [{ text: '🔄 Refresh', command: '/queue' }], [{ text: 'Next waiting turn', command: '/next' }], [{ text: 'Clear waiting turns', command: '/queue clear' }]] }; // Ferry retires all prior command keyboards at the session boundary.
      let view;
      // A zero-count claim positively proves this native empty queue snapshot. Never make
      // up per-item identities/lanes from a non-zero count; Ferry owns those receipts.
      const menu = createTelegramQueueMenuRuntime({ telegramQueueStore: { getQueuedItems: () => [] }, getModelMenuState: async () => ({}), storeModelMenuState: noop,
        sendInteractiveMessage: async (_c, html, _mode, markup) => { view = nativeView(html + '\nWaiting turns: 0.', markup, project(data => data.startsWith('queue:refresh') && '/queue')); return 1; },
      });
      await menu.openQueueMenu(1, 1, {}); return view;
    }
    async function interruptCommand(stop) {
      let interruption, text;
      const handle = stop ? handleTelegramStopCommand : handleTelegramAbortCommand;
      await handle({ hasAbortHandler: () => ctx.busy, hasActiveTelegramTurn: () => ctx.busy,
        clearPendingModelSwitch: noop, setFoldQueuedPromptsIntoHistory: noop, updateStatus: noop,
        // Ferry already cleared waiting receipts in the /stop claim transaction. Never clear Pi's queue.
        clearQueuedTelegramItems: () => ctx.cleared ?? 0, abortCurrentTurn: () => { interruption = ctx.interrupt(); },
        sendTextReply: async () => {
          // Native abort is fire-and-forget. Ferry must not publish its success wording until
          // the exact SDK turn confirms interruption and its own publication has settled.
          text = interruption ? await interruption : 'No active local turn to interrupt.';
        },
      });
      return { text: `${text} ${stop ? clearCount(ctx.cleared) : 'Waiting turns kept.'} Waiting at claim: ${ctx.queued}.` };
    }
    async function dispatch({ name, args }) {
      if (name === 'sessions' || name === 'disconnect' || name === 'help') return hostCommand(name, args);
      let result;
      const bind = fn => async () => { result = await fn(); };
      await executeTelegramCommandAction(buildTelegramCommandAction(name), message, {}, {
        handleHelp: bind(status), handleStatus: bind(status), handleQueue: bind(() => queue(args)), handleSettings: bind(() => settings()),
        handleNew: bind(() => confirm('new')), handleCompact: bind(() => confirm('compact')),
        handleModel: bind(async () => { if (args) { attached(); guard(); if (!modelId(args) || !pi.listModels().includes(args)) return failure('Not a configured local model.'); if (info().model !== args) await pi.setModel(args); check(); } return models(); }),
        handleThinking: bind(async () => { if (args) { attached(); guard(); if (!levels().includes(args)) return failure('Unsupported thinking level.'); if (info().thinking !== args) await pi.setThinking(args); check(); } return thinking(); }),
        handleName: bind(async () => { attached(); if (!cleanName(args) || !args) return failure('Usage: /name <name> (up to 80 UTF-8 bytes).'); guard(); if (info().name !== args) await pi.rename(args); check(); return { text: `Session name: ${args}` }; }),
        handleAbort: bind(() => interruptCommand(false)), handleStop: bind(() => interruptCommand(true)),
        handleNext: bind(async () => {
          let text, interrupt;
          await handleTelegramNextCommand({ hasQueuedItems: () => ctx.queued > 0, isIdle: () => pi.state() === 'idle' && !ctx.busy, hasAbortHandler: () => ctx.busy,
            clearPendingModelSwitch: noop, clearFoldForDispatch: noop, updateStatus: noop, abortCurrentTurn: () => { interrupt = ctx.interrupt(); },
            dispatchNextQueuedTurn: () => { text = 'Next waiting turn is ready for Ferry dispatch.'; }, sendTextReply: async html => { text = plainNative(html); } });
          if (interrupt) text = `${await interrupt} Next waiting turn remains queued for Ferry dispatch.`;
          return { text };
        }),
      }, args);
      return result;
    }
    try {
      let result;
      if (/^\/pick [0-9a-f]{32}$/.test(text)) {
        const entry = offered.get(text);
        if (!entry || entry.scope !== scope() || entry.expires <= now()) return failure(stale);
        offered.clear(); result = await pick(entry.op);
      } else {
        const parsed = controlCommand(text); if (!parsed) return failure('Unsupported command or argument.');
        result = await dispatch(parsed);
      }
      ctx.signal.throwIfAborted();
      // Only one native chooser is current; a superseding list/confirmation cannot remap old buttons.
      offered = picks;
      return result ?? failure('Control not available.');
    } catch (error) {
      offered.clear();
      if (ctx.signal.aborted) throw error;
      if ([detached, 'Session limit reached.', 'Nothing to compact.', 'Idle session and empty queue required.'].includes(error?.message)) return failure(error.message);
      return failure('Control unavailable or outcome not confirmed. Inspect status; no automatic retry.');
    }
  }
  return { command, beforeTurn, turnText, finalMenu, followUp, currentId };
}
function clearCount(count) { return Number.isSafeInteger(count) && count >= 0 ? `Cleared waiting turns: ${count}.` : 'Cleared count not reported by Ferry.'; }
