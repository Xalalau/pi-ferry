// Ferry claim/delivery ports for the fork's native controls. Zones: Ferry admission, Pi agent.
// Donor trace: host/owner-controls + navigation (directory/numbering); commands (routing,
// confirmations, next); menu-{status,model,thinking,settings,queue} (presenters/callbacks).
// The singleton numeric target is a local presenter key, NOT operator or transport authority.
import { randomBytes } from 'node:crypto';
import { templateView } from './live-templates.mjs';
import { voiceSettingsView } from './voice-settings.mjs';
import { ownerControls } from '../host/owner-controls.mjs';
import { COMMANDS, sessionGroup } from '../host/navigation.mjs';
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

// Project the native command list for Ferry without changing Telegram's descriptions or templates.
const liveDescriptions = {
  sessions: 'Select from the Pi Web sessions shared in this activation',
  new: 'Confirm to create and select a regular Pi Web session in this workspace',
  disconnect: 'Detach the selected session when idle with an empty Ferry queue; the receiver stays online',
  model: 'Choose an available model from this Pi session’s current provider',
  queue: 'Manage only Ferry’s waiting turns, not the Pi Web or Telegram queue',
  compact: 'Run /compact manually in Pi Web when idle; Ferry does not start compaction',
  next: 'Advance to the next runnable Ferry turn; may interrupt an active Ferry turn only',
  continue: 'Queue a literal continuation in Ferry’s normal turn order',
  name: 'Rename the selected Pi conversation, not the shared timeline',
  settings: 'Configure this session’s Ferry input clock and answer buttons for this activation',
  abort: 'Interrupt only the active Ferry turn; cannot cancel Pi Web or Telegram turns',
  stop: 'Interrupt the active Ferry turn and clear Ferry’s waiting turns',
};
const liveCatalogue = COMMANDS.map(({ command, description }) => `/${command} — ${liveDescriptions[command] ?? description}`).join('\n');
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
  const live = pi.mode === 'live-pi';
  let selected, snapshot, navigation, nav, templateReview, offered = new Map();
  const prompts = new Map(), timeModes = new Map(), hiddenButtons = new Set();
  const info = () => pi.info?.() ?? {};
  const currentId = () => info().id;
  function clearSelection() { templateReview = undefined; snapshot = undefined; navigation = undefined; offered.clear(); prompts.clear(); selected = undefined; }
  function source() {
    const i = info();
    if ((selected?.id ?? null) !== (i.id ?? null)) { clearSelection(); if (i.id) selected = { id: i.id, name: cleanName(i.name) && i.name || 'Untitled' }; }
    return selected ?? null;
  }
  function beforeTurn() { source(); templateReview = undefined; offered.clear(); navigation = undefined; snapshot = undefined; }
  function turnText(text) {
    const clock = timeModes.get(currentId());
    const line = clock?.runtime.resolveLine(1);
    return line ? `[time] ${line}\n${text}` : text;
  }
  // Separate namespace and custody from /pick. Preserve other answers when consuming one
  // footer, but never replay siblings, exceed Ferry's 64-menu bound or cross a selection.
  function finalMenu(result, origin) {
    if (origin !== currentId()) return failure('Session changed; answer withheld.');
    if (result.error) return failure(result.text);
    if (!result.inline_keyboard || hiddenButtons.has(origin)) return { text: result.text };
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
    source();
    if (templateReview && templateReview.ref === text) {
      const review = templateReview; templateReview = undefined;
      return review.current() ? review : undefined;
    }
    const token = /^ferry:follow:([a-f0-9]{32}):[a-f0-9]{32}$/.exec(text)?.[1], menu = prompts.get(token);
    if (!menu || menu.origin !== currentId() || menu.expires <= now() || !menu.group.has(text)) return;
    prompts.delete(token); return menu.group.get(text);
  }
  const directory = async group => {
    const rows = await pi.listSessions();
    if (!Array.isArray(rows) || rows.length > 1024 || new Set(rows.map(x => x.id)).size !== rows.length) cannot();
    return rows.filter(row => {
      if (typeof row.id !== 'string' || !SESSION_ID.test(row.id) || credentialLike(row.id) || typeof row.archived !== 'boolean' ||
          (row.busy !== undefined && typeof row.busy !== 'boolean')) cannot();
      return row.archived === (group === 'archived');
    }).map(row => ({ id: row.id, name: cleanName(row.name) && row.name || 'Untitled', running: row.busy === true }));
  };
  // Reuse the service's actual category, page, revalidation and deferred navigation flow.
  // Only confirmed Ferry command jobs enter here. Plain numbers in model prompts never do.
  function navigator() { return ownerControls({ ownerId: 1, now, selected: source, live: noop,
    runtime: () => ({ assertOwner: nav.check, afterRemoval(_execution, act) { nav.pending = () => act(nav.check); }, catalogue: () => live ? liveCatalogue : catalogue }),
    list: async group => { const rows = await directory(group); nav.check(); nav.rows = rows; nav.group = group; return rows; },
    navigate: async target => {
      nav.guard();
      // The native typed picker accepts a unique prefix. An opaque button is stricter:
      // even if the vanished ID became a prefix of a different row, never retarget it.
      if (nav.expectId && target?.id !== nav.expectId) cannot();
      if (target?.running) throw Error('Target session is busy. Wait and refresh /sessions.');
      if (target && target.id !== currentId()) await pi.selectSession(target.id);
      else if (!target && currentId()) await pi.disconnect();
      if ((currentId() ?? null) !== (target?.id ?? null)) cannot();
      nav.done = true;
      nav.text = target ? `Connected to ${target.name}.` : 'Disconnected. Conversation preserved in the Ferry directory. Use /sessions or /new.';
    }, enqueue: work => { nav.effect = work(); },
    reply: async text => { nav.texts.push(text); }, report: () => { nav.error = true; },
  }); }

  async function command(text, ctx) {
    source(); templateReview = undefined; const origin = currentId();
    let templateCurrent;
    const liveDelivery = ctx.mediaVersion === 1
      ? 'Live Pi Web: send files together with an optional instruction. A prompt turn can return files, final text and optional follow-up buttons. Voice requires a registered local speech provider and separate /settings consent. Tool approvals stay in Pi.'
      : 'Live Pi Web: Ferry delivers final text and optional follow-up buttons, not attachments, voice or tool approvals.';
    const check = () => { ctx.signal.throwIfAborted(); if (currentId() !== origin) cannot(); };
    const changeable = () => pi.state() === (origin ? 'idle' : 'detached') && !ctx.busy && ctx.queued === 0;
    const guard = () => { check(); if (!changeable()) throw Error('Idle session and empty queue required.'); };
    const attached = () => { if (!origin) throw Error(detached); };
    const scope = () => { const i = info(); return [i.id, i.provider, i.model, i.thinking, i.name].map(v => v ?? null).join('\u0000'); };
    const picks = new Map();
    const ticket = op => { if (picks.size >= 16) cannot(); const cmd = `/pick ${key()}`; picks.set(cmd, { op, scope: scope(), expires: now() + ttl }); return cmd; };
    const project = op => data => fixed.get(data) ?? op?.(data);
    const render = (payload, cb) => nativeView(payload.text, payload.replyMarkup, project(cb));
    const levels = () => pi.thinkingLevels?.() ?? [];
    const model = id => {
      if (!modelId(id)) cannot();
      if (pi.modelDescriptor) {
        const m = pi.modelDescriptor(id);
        if (!m || m.id !== id || !modelId(m.provider)) cannot();
        return { id, provider: m.provider, reasoning: m.reasoning === true };
      }
      return { id, provider: 'ferry-local', reasoning: id === info().model && levels().some(x => x !== 'off') };
    };
    const activeModel = () => info().model ? model(info().model) : undefined;
    function status() {
      if (pi.state() === 'detached') {
        const rows = [[{ text: '📋 Sessions', command: '/sessions' }]];
        if (ctx.queued > 0) {
          rows.push([{ text: '⏳ Queue', command: '/queue' }]);
          return { text: `No selected session. Waiting Ferry turns: ${ctx.queued}. Review /queue; a new selection requires an empty queue.`, inline_keyboard: rows };
        }
        rows.push([{ text: '➕ New session', command: '/new' }]); return { text: detached, inline_keyboard: rows };
      }
      if (!origin) return failure('The selected session is unavailable. Check its publication in Pi before sending more work.');
      const i = info(), active = activeModel();
      // A reasoning model without any reported choices has no actionable picker.
      const shown = active?.reasoning && !levels().length ? { ...active, reasoning: false } : active;
      const result = render(statusPayload(i, pi.state(), ctx.busy, ctx.queued, shown));
      if (cleanName(i.name) && i.name) result.text += `\nSelected session: ${i.name}`;
      if (ctx.queued > 0) {
        const ready = Number.isSafeInteger(ctx.ready) && ctx.ready >= 0 && ctx.ready <= ctx.queued ? ` Runnable: ${ctx.ready}.` : '';
        result.text += `\nWaiting Ferry turns: ${ctx.queued}.${ready} Use /queue to review.`;
      }
      return result;
    }
    function models(state, pageGroup) {
      attached();
      if (!state) {
        const ids = pi.listModels();
        if (!Array.isArray(ids) || ids.length > 128 || !ids.every(modelId) || new Set(ids).size !== ids.length) cannot();
        if (!ids.length) return { text: 'No eligible models are available to this session.', inline_keyboard: [[{ text: '⬆️ Main menu', command: '/start' }]] };
        state = buildTelegramModelMenuState({ chatId: 1, activeModel: activeModel(), availableModels: ids.map(model),
          configuredScopedModelPatterns: [], cliScopedModelPatterns: [] }); // CLI pins, not writable/global SDK patterns.
      }
      const payload = buildTelegramModelMenuRenderPayload(state, activeModel());
      // Keep the native page choices and their indices. With >15 pages,
      // partition the chooser *before* creating any of the bounded tickets.
      if (payload.nextMode === 'model-pages' && payload.replyMarkup.inline_keyboard.flat().length > 16) {
        const [back, ...pageRows] = payload.replyMarkup.inline_keyboard;
        const group = pageGroup ?? Math.floor(state.page / 12), first = group * 3, nav = [];
        if (first > 0) nav.push({ text: '⬅️ Previous pages', callback_data: `group:${group - 1}` });
        if (first + 3 < pageRows.length) nav.push({ text: '➡️ Next pages', callback_data: `group:${group + 1}` });
        payload.replyMarkup = { inline_keyboard: [back, ...pageRows.slice(first, first + 3), nav] };
      }
      const writable = changeable();
      if (!writable) payload.text += '\nBrowsing only. Changing model requires an idle session and empty Ferry queue.';
      return render(payload, data => {
        if (data.startsWith('group:')) return ticket({ kind: 'model-pages', state, group: Number(data.slice(6)) });
        if (['model:scope-enable', 'model:scope-disable'].includes(data) || (!writable && data === 'model:pick-selected')) return;
        return ticket({ kind: 'model', data, state });
      });
    }
    function thinking() {
      attached(); const active = activeModel(), choices = levels();
      if (!active?.reasoning || !choices.length) return { text: 'This model has no reasoning controls.', inline_keyboard: [[{ text: '⬆️ Main menu', command: '/start' }]] };
      const current = info().thinking, payload = buildTelegramThinkingMenuRenderPayload(active, current);
      if (!changeable()) return render({ ...payload, text: `Thinking level: ${choices.includes(current) ? current : 'unknown'}. Changes require an idle session and empty Ferry queue.` });
      return render(payload, data => {
        const level = data.slice('thinking:set:'.length);
        return data.startsWith('thinking:set:') && choices.includes(level) && ticket({ kind: 'thinking', level });
      });
    }
    const speech = () => live && ctx.mediaVersion === 1 && typeof pi.setVoice === 'function' && pi.voiceSettings?.();
    function timeMode() { return timeModes.get(origin)?.mode ?? 'hidden'; }
    async function settings(data) {
      attached();
      const draw = (text, markup) => nativeView(text, markup, project(value => /^settings:(open|set):time-injection(?::(?:always|interval|hidden))?$/.test(value) &&
        (!value.startsWith('settings:set:') || changeable()) && ticket({ kind: 'settings', data: value })));
      if (!data) {
        const view = draw(buildTelegramSettingsMenuText(), buildTelegramSettingsMenuReplyMarkup(false, 'html', 'manual', timeMode()));
        view.text += '\nApplies only to the selected session during this Ferry activation.';
        const append = (text, op) => {
          const rows = view.inline_keyboard;
          if (rows.length < 8 && rows.flat().length < 16) rows.push([{ text, command: ticket(op) }]);
        };
        append(`🔘 Follow-up buttons: ${hiddenButtons.has(origin) ? 'off' : 'on'}`, { kind: 'buttons' });
        const snapshot = speech();
        if (snapshot) append('🔊 Local speech', { kind: 'voice', snapshot });
        return view;
      }
      let view;
      await handleTelegramSettingsMenuCallbackAction('claim', data, {
        getTimeInjectionMode: timeMode, setTimeInjectionMode: async mode => {
          guard(); if (mode === 'hidden') timeModes.delete(origin);
          else {
            if (!timeModes.has(origin) && timeModes.size >= 1024) cannot();
            timeModes.set(origin, { mode, runtime: createTimeInjectionRuntime({ getConfig: () => ({ injectionMode: mode, timezone: 'UTC', interval: 3600000 }) }) });
          }
        }, updateSettingsMessage: async (_text, rows) => {
          view = draw(`🕒 Time injection: ${timeMode()}\nInclude a UTC time line in Ferry prompts: hidden (default), always, or interval (at most once per hour).`, rows);
          if (!changeable()) view.text += '\nChanges require an idle session and empty Ferry queue.';
        }, answerCallbackQuery: noop,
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
        if (name === 'help') {
          snapshot = undefined; // Native help also resets its numbered directory.
          return { text: [call.texts[0],
            '/sessions active or /sessions archived · /sessions page 2 · /sessions 1 or /sessions <ID>\nSelect by button or /sessions argument. Bare numbers are prompts, not a session switch.',
            '/model <ID> · /thinking <level> · /name <name>\nUse the pickers for supported values. Changes require an idle session and empty Ferry queue.',
            '/queue clear cancels waiting Ferry turns. /abort keeps them. /stop clears them even if there is no active Ferry turn.',
            ...(live ? [liveDelivery, 'In Pi Web only: /ferry-unshare withdraws this unselected session; /ferry-disconnect stops the whole Ferry receiver.'] : [])].join('\n\n'),
            inline_keyboard: [[{ text: '⬆️ Main menu', command: '/start' }], [{ text: '📋 Sessions', command: '/sessions' }]] };
        }
        const text = call.texts.join('\n\n');
        if (name !== 'sessions' || changing) return failure(text || 'Session choice unavailable.');
        if (!args) {
          snapshot = undefined;
          const rows = [['Active', '/sessions active'], ['Archived', '/sessions archived']].map(([text, command]) => [{ text, command }]);
          if (origin && pi.setArchived && changeable()) {
            const isArchived = (await directory('archived')).some(x => x.id === origin); check();
            rows.push([{ text: isArchived ? 'Restore selected session' : 'Archive selected session', command: ticket({ kind: 'archive', before: isArchived }) }]);
          }
          return { text: text.split('\n\nReply')[0], inline_keyboard: rows };
        }
        if (group) snapshot = { group, rows: call.rows, expires: now() + ttl };
        if (!snapshot || !text.startsWith(group === 'archived' || snapshot.group === 'archived' ? 'Archived sessions' : 'Active sessions')) return failure(text);
        snapshot.expires = now() + ttl; // Same displayed-page TTL as the native numbered snapshot.
        const index = page ? Number(page[1]) - 1 : 0, offset = index * 12;
        const rows = [], writable = changeable(), available = new Set(call.rows.filter(row => !row.running).map(row => row.id));
        snapshot.rows.slice(offset, offset + 12).forEach((row, i) => {
          if (!writable || !available.has(row.id)) return;
          if (!rows.length || rows.at(-1).length === 4) rows.push([]);
          rows.at(-1).push({ text: String(offset + i + 1), command: ticket({ kind: 'select', id: row.id, group: snapshot.group }) });
        });
        const pager = [];
        if (index) pager.push({ text: 'Previous', command: `/sessions page ${index}` });
        if (offset + 12 < snapshot.rows.length) pager.push({ text: 'Next', command: `/sessions page ${index + 2}` });
        if (pager.length) rows.push(pager);
        rows.push([{ text: '⬆️ Categories', command: '/sessions' }]);
        return { text: text.replace('Reply with a number or ID', 'Use /sessions <number or ID>') +
          (writable ? '' : '\nBrowsing only. Switching requires an idle session and empty Ferry queue.'), inline_keyboard: rows };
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
      // Only these browsers have separately guarded writes below. New action
      // kinds, directory operations and confirmations keep the default idle fence.
      if (['buttons', 'settings', 'voice', 'model', 'model-pages'].includes(op.kind)) check(); else guard();
      if (op.kind === 'voice') {
        attached(); const snapshot = speech();
        if (!snapshot || op.snapshot !== snapshot) return failure(stale);
        if (op.change) {
          guard(); await pi.setVoice(snapshot, op.change); check();
        }
        return voiceSettingsView(speech(), changeable(), ticket);
      }
      if (op.kind === 'buttons') {
        attached();
        if (typeof op.show === 'boolean') {
          guard();
          if (op.show) hiddenButtons.delete(origin);
          else {
            if (!hiddenButtons.has(origin) && hiddenButtons.size >= 1024) cannot();
            hiddenButtons.add(origin); prompts.clear(); // Turning on later cannot revive earlier choices.
          }
        }
        const show = !hiddenButtons.has(origin), rows = [[{ text: '⬆️ Settings', command: '/settings' }]];
        if (changeable()) rows.push([{ text: show ? '➖ Hide answer buttons' : '➕ Show answer buttons', command: ticket({ kind: 'buttons', show: !show }) }]);
        return { text: `Follow-up buttons: ${show ? 'on' : 'off'}. Hiding them disables earlier answer choices and delivers future answers without buttons. Native controls are unchanged.` +
          (changeable() ? '' : '\nChanges require an idle session and empty Ferry queue.'), inline_keyboard: rows };
      }
      if (op.kind === 'model-pages') return models(op.state, op.group);
      if (op.kind === 'template') {
        guard();
        templateCurrent = op.snapshot.current;
        return templateView(op, ticket, (text, current) => {
          const expires = now() + ttl, ref = 'ferry:template:' + key();
          templateReview = { ref, text, current: () => now() < expires && current() };
          return ref;
        });
      }
      if (op.kind === 'select') return hostCommand('sessions', op.id, op);
      if (op.kind === 'archive') {
        attached(); const archived = (await directory('archived')).some(x => x.id === origin);
        if (archived !== op.before) return failure(stale); guard(); await pi.setArchived(origin, !archived); check();
        clearSelection(); return { text: archived ? 'Selected session restored.' : 'Selected session archived.' };
      }
      if (op.kind === 'thinking') {
        attached(); guard(); if (!levels().includes(op.level)) return failure(stale);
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
          guard();
          if (!pi.listModels().includes(plan.selection.model.id) || model(plan.selection.model.id).provider !== plan.selection.model.provider) return failure(stale);
          await pi.setModel(plan.selection.model.id); check(); return models();
        }
        if (plan.kind === 'update-menu' || plan.kind === 'refresh-status') return models(op.state);
        return { text: plan.text ?? 'No change.' };
      }
      if (!['new', 'compact'].includes(op.kind)) cannot();
      guard(); let result;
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
      const { queueView } = await import('./queue-controls.mjs');
      return queueView(createTelegramQueueMenuRuntime, ctx.queueSnapshot, ctx.queued, ctx.ready);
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
          text = interruption ? await interruption : live && pi.state() === 'busy' ? 'Pi is busy, but no Ferry turn is active. No interruption requested.' : 'No active local turn to interrupt.';
        },
      });
      return { text: `${text} ${stop ? clearCount(ctx.cleared) : 'Waiting turns kept.'} Waiting at claim: ${ctx.queued}.` };
    }
    async function dispatch({ name, args }) {
      if (name === 'sessions' || name === 'disconnect' || name === 'help') return hostCommand(name, args);
      let result;
      const bind = fn => async () => { result = await fn(); };
      await executeTelegramCommandAction(buildTelegramCommandAction(name), message, {}, {
        handleHelp: bind(() => { // /start opens the panel; /help uses the catalogue above.
          const panel = status();
          if (live) panel.text += `\n\n${liveDelivery} See /help for controls.`;
          const templates = live && origin && !ctx.busy && !ctx.queued && pi.templateSnapshot?.();
          if (templates && panel.inline_keyboard?.length < 8 && panel.inline_keyboard.flat().length < 16) {
            templateCurrent = templates.current;
            panel.inline_keyboard.push([{ text: 'Prompt templates', command: ticket({ kind: 'template', snapshot: templates, page: 0 }) }]);
          }
          return panel;
        }), handleStatus: bind(status), handleQueue: bind(() => queue(args)), handleSettings: bind(() => settings()),
        handleNew: bind(() => confirm('new')), handleCompact: bind(() => {
          if (pi.compactLocalNotice) { attached(); return { text: pi.compactLocalNotice }; }
          return confirm('compact');
        }),
        handleModel: bind(async () => { if (args) { attached(); guard(); if (!modelId(args) || !pi.listModels().includes(args)) return failure('Model not available to this session.'); if (info().model !== args) await pi.setModel(args); check(); } return models(); }),
        handleThinking: bind(async () => { if (args) { attached(); guard(); if (!levels().includes(args)) return failure('Unsupported thinking level.'); if (info().thinking !== args) await pi.setThinking(args); check(); } return thinking(); }),
        handleName: bind(async () => {
          attached(); const name = info().name;
          if (!args) return { text: `Session name: ${cleanName(name) && name || 'Untitled'}\nUse /name <name> to rename this Pi conversation (up to 80 UTF-8 bytes).` };
          if (!cleanName(args)) return failure('Usage: /name <name> (up to 80 UTF-8 bytes).');
          guard(); if (name !== args) await pi.rename(args); check(); return { text: `Session name: ${args}` };
        }),
        handleAbort: bind(() => interruptCommand(false)), handleStop: bind(() => interruptCommand(true)),
        handleNext: bind(async () => {
          const ready = ctx.ready === undefined ? ctx.queued : ctx.ready, state = pi.state();
          if (!Number.isSafeInteger(ready) || ready < 0 || ready > ctx.queued) return failure('Invalid ready count. Inspect /queue.');
          if (!ready && ctx.queued > 0) return { text: `No runnable Ferry turns. The ready queue is empty; ${ctx.queued} waiting turns are marked Skip. Review /queue to Keep a turn.` };
          // Some worker/server pairs collapse waiting into ready for /next.
          // With no separate counts, report only what this command knows.
          if (!ready && ctx.ready === undefined) return { text: 'The runnable queue is empty. Open /queue to inspect waiting turns.' };
          if (ready && state !== 'idle' && !ctx.busy) {
            if (state === 'busy') return { text: 'Waiting for Pi. No active Ferry turn to interrupt; waiting Ferry turns are kept.' };
            return failure(state === 'detached' ? detached : 'The selected session is unavailable. No turn was dispatched.');
          }
          let text, interrupt;
          await handleTelegramNextCommand({ hasQueuedItems: () => ready > 0, isIdle: () => state === 'idle' && !ctx.busy, hasAbortHandler: () => ctx.busy,
            clearPendingModelSwitch: noop, clearFoldForDispatch: noop, updateStatus: noop, abortCurrentTurn: () => { interrupt = ctx.interrupt(); },
            dispatchNextQueuedTurn: () => { text = 'Next waiting turn is ready for Ferry dispatch.'; }, sendTextReply: async html => { text = plainNative(html); } });
          if (interrupt) text = `${await interrupt} Next waiting turn remains queued for Ferry dispatch.`;
          return { text };
        }),
      }, args);
      return result;
    }
    try {
      check(); let result;
      if (/^\/pick [0-9a-f]{32}$/.test(text)) {
        const entry = offered.get(text);
        if (!entry || entry.scope !== scope() || entry.expires <= now()) return failure(stale);
        offered.clear(); result = await pick(entry.op);
      } else {
        const parsed = controlCommand(text); if (!parsed) return failure('Unsupported command or argument.');
        result = await dispatch(parsed);
      }
      ctx.signal.throwIfAborted();
      if (templateCurrent && !templateCurrent()) { templateReview = undefined; return failure(stale); }
      // Only one native chooser is current; a superseding list/confirmation cannot remap old buttons.
      offered = picks;
      return result ?? failure('Control not available.');
    } catch (error) {
      offered.clear();
      if (ctx.signal.aborted) throw error;
      if ([detached, 'Target session is busy. Wait and refresh /sessions.', 'Session limit reached.', 'Nothing to compact.', 'Idle session and empty queue required.'].includes(error?.message)) return failure(error.message);
      return failure('Control unavailable or outcome not confirmed. Inspect status; no automatic retry.');
    }
  }
  return { command, beforeTurn, turnText, finalMenu, followUp, currentId };
}
function clearCount(count) { return Number.isSafeInteger(count) && count >= 0 ? `Cleared waiting turns: ${count}.` : 'Cleared count not reported by Ferry.'; }
