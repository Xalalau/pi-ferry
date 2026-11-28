// Ferry adapter for lib/menu-queue's list and item presenters. Zones: Ferry controls, shared UI.
// Presenter-local numeric keys exist only for this render. Ferry owns all waiting
// items, CAS mutations, exact source/version grants, claims and one-use callbacks.
import { nativeView, failure } from './views.mjs';
import { credentialLike } from './local.mjs';

const pageSize = 4;
const id = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value) && value.length === 32;
const int = (value, lo, hi) => Number.isSafeInteger(value) && lo <= value && value <= hi;
const noop = () => {};
const refresh = { text: '🔄 Refresh', command: '/queue' };
const aggregateHelp = 'Type /queue clear to cancel all waiting Ferry turns without interrupting Pi.';
function current(view, count) {
  if (!view || view.total !== count || !int(count, 0, 16) || !Array.isArray(view.items) ||
      !int(view.page, 1, Math.max(1, Math.ceil(count / pageSize)))) return false;
  const offset = (view.page - 1) * pageSize;
  const selected = Object.hasOwn(view, 'selected');
  if (selected && !id(view.selected)) return false;
  if (view.items.length !== (selected ? 1 : Math.min(pageSize, count - offset))) return false;
  const seen = new Set();
  return view.items.every((item, i) => {
    if (!item || !id(item.source) || seen.has(item.source) || !int(item.version, 0, 999999999) ||
        typeof item.label !== 'string' || !item.label.trim() || !item.label.isWellFormed() || Buffer.byteLength(item.label) > 2052 ||
        /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(item.label) || credentialLike(item.label) ||
        ![item.priority, item.skipped, item.continuation].every(x => typeof x === 'boolean') || (item.continuation && item.priority)) return false;
    seen.add(item.source);
    return selected ? item.source === view.selected && int(item.position, offset + 1, Math.min(count, offset + pageSize)) : item.position === offset + i + 1;
  });
}
const itemCommand = (verb, item) => `/queue ${verb} ${item.source} ${item.version}`;
const pageCommand = n => `/queue page ${n}`;

export async function queueView(createMenu, snapshot, count, ready) {
  if (!int(count, 0, 16) || (ready !== undefined && !int(ready, 0, count))) return failure('Invalid waiting count. Open /queue again.');
  if (snapshot === undefined) {
    // Paired older v2 servers have counts, not item authority. Don't fabricate
    // identities or pretend that a missing snapshot was an empty item list.
    if (count !== 0) return { text: `Waiting turns: ${count}. Individual item review unavailable on this Ferry server.\n${aggregateHelp}`, inline_keyboard: [[refresh]] };
    snapshot = { page: 1, total: 0, items: [] };
  }
  if (snapshot?.stale === true) return failure('This queue choice is no longer current. Open /queue again.');
  if (!current(snapshot, count)) return failure('Waiting item snapshot unavailable. Open /queue again.');
  const { items, page, selected } = snapshot;
  const pageReady = items.filter(item => !item.skipped).length;
  if (ready !== undefined && (ready < pageReady || ready > count - items.length + pageReady)) return failure('Inconsistent queue snapshot. Open /queue again.');
  // The native store port is a read projection only. A model action's label
  // is its shared echo, never the private follow-up or its question value.
  const rows = items.map((item, i) => ({ kind: 'prompt', chatId: 1, replyToMessageId: i + 1,
    queueLane: item.priority ? 'priority' : 'default', reactionSuppressionEmoji: item.skipped ? '👎' : undefined,
    statusSummary: item.label, content: [{ type: 'text', text: item.label }], queuedAttachments: [] }));
  const project = data => {
    if (data === 'menu:back') return '/start';
    if (data === 'queue:refresh' || data === 'queue:refresh:1') return '/queue';
    if (!selected) {
      const m = /^queue:pick:1:([1-4])$/.exec(data), item = m && items[Number(m[1]) - 1];
      return item && itemCommand('show', item);
    }
    if (data === 'queue:list') return pageCommand(page);
    const m = /^queue:(?:lane-set:1:1:(normal|priority)|skip-set:1:1:(keep|skip))$/.exec(data);
    if (m && (!m[1] || !items[0].continuation)) return itemCommand(m[1] ?? m[2], items[0]);
    // In particular, no native Steer command against a global Pi session.
  };
  let view;
  const draw = async (_chat, html, _mode, markup) => {
    if (selected) {
      // The native item presenter numbers its input slice from one. Restore
      // the server's physical ordinal and unwrap only native presentation tags
      // BEFORE entity decoding, so markup-like source text stays literal.
      html = html.replace(/^(<b>|<s>)1/, (_, tag) => tag + items[0].position).replace(/<\/?(?:pre|s)>/g, '');
    } else {
      for (const row of markup.inline_keyboard) for (const cell of row) {
        const m = /^queue:pick:1:([1-4])$/.exec(cell.callback_data);
        if (!m) continue;
        const item = items[Number(m[1]) - 1];
        const pos = String(item.position).replace(/\d/g, ch => item.skipped ? ch + '\u0335' : ch);
        cell.text = cell.text.replace(/^\d\u0335?/, pos);
      }
    }
    view = nativeView(html, markup, project);
    if (selected) {
      if (items[0].continuation) view.text += '\nContinuation: FIFO; lane cannot be changed.';
      if (items[0].skipped) view.text += '\nSkipped: Keep is available until Ferry reaches this turn. Otherwise it is cancelled without running.';
      view.text += '\nSteer is unavailable. These controls affect only waiting Ferry turns.';
    } else {
      // A page is not a global ready count. Derive it only from a complete
      // list if this server did not report the independent ready count.
      const runnable = ready ?? (items.length === count ? pageReady : undefined);
      view.text += `\nWaiting turns: ${count}.`;
      if (runnable !== undefined && count) view.text += ` Runnable: ${runnable}.`;
      if (runnable === 0 && count) view.text += ' All waiting turns are marked Skip; use Keep on an item to make it runnable.';
      if (count > pageSize) {
        view.text += ` Page ${page} of ${Math.ceil(count / pageSize)}.`;
        const pager = [];
        if (page > 1) pager.push({ text: 'Previous', command: pageCommand(page - 1) });
        if (page * pageSize < count) pager.push({ text: 'Next page', command: pageCommand(page + 1) });
        view.inline_keyboard.push(pager);
      }
      if (count) view.text += '\n' + aggregateHelp;
    }
    return 1;
  };
  const menu = createMenu({ telegramQueueStore: { getQueuedItems: () => rows }, getModelMenuState: async () => ({}),
    storeModelMenuState: noop, sendInteractiveMessage: draw, editInteractiveMessage: (_chat, _message, ...args) => draw(_chat, ...args), answerCallbackQuery: noop });
  if (selected) await menu.handleCallbackQuery({ id: 'render', data: 'queue:pick:1:1', message: { chat: { id: 1 }, message_id: 1 } }, {});
  else await menu.openQueueMenu(1, 1, {});
  if (snapshot?.session_change_pending === true && view && !view.error) {
    view.text += '\nA session change or menu action is waiting for Pi to become idle. It is not a queued turn; clearing the queue will not unblock it.';
  }
  return view;
}
