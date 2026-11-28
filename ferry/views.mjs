// Only pure helpers from the fork build; never load the extension composition root.
// Zones: Ferry controls, assistant output. See ../LICENSE (llblab, MIT).
import { parseTelegramCommand } from '../dist/lib/commands.js';
import { planTelegramButtonReply } from '../dist/lib/outbound-buttons.js';
import { getAgentMessageText } from '../dist/lib/replies.js';
import { replaceTelegramHtmlComments, stripTelegramCommentMarkupForDelivery } from '../dist/lib/outbound-markup.js';

import { COMMANDS } from '../host/navigation.mjs';
import { buildTelegramStatusMenuRenderPayload } from '../dist/lib/menu-status.js';
import { credentialLike } from './local.mjs';

const commands = new Set(COMMANDS.map(item => item.command));
const argumentsFor = {
  sessions: /^(?:active|archived|(?:page )?[1-9]\d{0,2}|[A-Za-z0-9-]{8,80})$/,
  model: /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/, thinking: /^(?:off|minimal|low|medium|high|xhigh|max)$/,
  name: /^[^\p{Cf}]+$/u, queue: /^clear$/,
};
export function controlCommand(text) {
  if (typeof text !== 'string' || !text.isWellFormed() || /[\p{Cc}\p{Zl}\p{Zp}]|[^\S ]/u.test(text) || text.trim() !== text || Buffer.byteLength(text) > 256 || credentialLike(text)) return;
  const parsed = parseTelegramCommand(text);
  if (!parsed || !commands.has(parsed.name)) return;
  const stem = `/${parsed.name}`;
  if (text === stem) return { name: parsed.name, args: '' };
  if (!text.startsWith(stem + ' ') || text.startsWith(stem + '  ')) return;
  const args = text.slice(stem.length + 1);
  if (argumentsFor[parsed.name]?.test(args) && (parsed.name !== 'name' || Buffer.byteLength(args) <= 80)) return { name: parsed.name, args };
}
// Compatibility discovery helper only; claimed commands are parsed strictly above.
export const commandName = text => typeof text === 'string' ? controlCommand(text.trim().replace(/^\/[A-Z]+/i, s => s.toLowerCase()))?.name : undefined;
export const catalogue = COMMANDS.map(({ command, description }) => `/${command} — ${description}`).join('\n');
export const failure = text => ({ text, error: true });
export const maxTextBytes = 64 * 1024;
// Only the native presenter's known formatting is unwrapped. Ferry receives text, never HTML.
export const plainNative = text => text.replace(/<\/?(?:b|i|code|strong|em)>/g, '').replace(/&(?:lt|gt|amp|quot|#39);/g, e => ({ '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'" })[e]);
export function nativeView(text, markup, project) {
  const rows = (markup?.inline_keyboard ?? []).map(row => row.flatMap(cell => {
    const command = project(cell.callback_data);
    if (!command) return [];
    // A long UTF-8 model name is a label, never callback identity.
    let label = cell.text;
    if (Buffer.byteLength(label) > 128) { label = ''; for (const ch of cell.text) { if (Buffer.byteLength(label + ch) > 125) break; label += ch; } label += '…'; }
    return [{ text: label, command }];
  })).filter(row => row.length);
  if (rows.length > 8 || rows.some(row => row.length > 4) || rows.flat().length > 16) throw Error('Control keyboard exceeds limit.');
  return { text: plainNative(text), ...(rows.length > 0 && { inline_keyboard: rows }) };
}
export function statusPayload(info, state, busy, queued, activeModel) {
  // The Telegram HTML builder calls process-wide DM status providers. Reuse its
  // native keyboard, not its data sources. Only the adapter's aggregate fields
  // for the selected session belong here; no entries, cost estimates or tools.
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const window = info.contextWindow, tokens = info.tokens;
  const context = count(window) && window > 0 ? (count(tokens) ? `${(100 * tokens / window).toFixed(1)}%` : '?') + `/${window}` : 'unknown';
  const lines = [`Status: ${busy ? 'Ferry turn busy or settling' : state === 'idle' ? 'idle' : state === 'busy' ? 'Pi busy; no active Ferry turn' : 'unavailable'}`, `Context: ${context}`];
  if (count(info.totalTokens)) lines.push(`Session tokens: ${info.totalTokens}`);
  if (count(info.userMessages) && count(info.assistantMessages)) lines.push(`Session messages: ${info.userMessages} user, ${info.assistantMessages} assistant`);
  const thinking = typeof info.thinking === 'string' && argumentsFor.thinking.test(info.thinking) ? info.thinking : 'unknown';
  return buildTelegramStatusMenuRenderPayload(lines.join('\n'), activeModel, thinking, queued);
}

// Explicit reasoning markup is a boundary the model drew itself, not a guess about
// prose: drop complete <think>…</think> blocks and, when a model leaks only the
// closing tag (a local template that did not split reasoning), keep what follows
// the last one. Any tag left over still withholds the answer.
const reasoningBlock = /<(think|thinking|reasoning)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const reasoningClose = /<\/(?:think|thinking|reasoning)\s*>/gi;
export function separateReasoning(text) {
  let out = text.replace(reasoningBlock, '');
  const closes = [...out.matchAll(reasoningClose)];
  if (closes.length) { const last = closes.at(-1); out = out.slice(last.index + last[0].length); }
  return out.trim();
}
export function finalReply(message) {
  if (message?.role !== 'assistant' || message.stopReason !== 'stop') return failure('No completed local model answer.');
  const raw = getAgentMessageText(message);
  const source = /<\/?(?:think|thinking|reasoning)\b/i.test(raw) ? separateReasoning(raw) : raw;
  if (!source) return failure('Local answer withheld: only reasoning, no final text.');
  if (!source.isWellFormed() || credentialLike(source) || /<\/?(?:think|thinking|reasoning)\b/i.test(source)) return failure('Local answer withheld: invalid text, credential-like data or unseparated reasoning.');
  if (Buffer.byteLength(source) > maxTextBytes) return failure('Local model answer exceeded the 64 KiB limit.');
  const actions = new Map();
  // Alias only the element name of a complete action comment. The native
  // parser handles CML, JSON, attributes, and multiple declarations; ordinary
  // prose and prompt payloads containing the word ferry_button stay literal.
  const markup = replaceTelegramHtmlComments(source, ({ raw }) => raw.replace(/^(<!--\s*!?)ferry_button(?=[\s{\[])/, '$1telegram_button'));
  const plan = planTelegramButtonReply(markup, { rendering: 'html', registerAction(action) {
    const key = String(actions.size);
    // Exclude selections, app bindings, approvals, disabled cells and SDK controls.
    actions.set(key, action.promptKind || action.selection || action.binding || action.completionGroup || action.disabled
      ? null : { text: action.text, prompt: action.prompt });
    return key;
  } });
  const text = stripTelegramCommentMarkupForDelivery(plan.markdown);
  if (!text || !text.isWellFormed() || credentialLike(text) || Buffer.byteLength(text) > maxTextBytes) return failure('No publishable final text within the Ferry limit.');
  const rows = (plan.replyMarkup?.inline_keyboard ?? []).map(row => row.map(cell => actions.get(cell.callback_data)).filter(Boolean)).filter(row => row.length);
  if (rows.length > 8 || rows.some(row => row.length > 4) || rows.flat().length > 16 || rows.flat().some(a =>
    !a.text.isWellFormed() || !a.prompt.isWellFormed() || credentialLike(a.text) || credentialLike(a.prompt) ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(a.text) || /<\/?(?:think|thinking|reasoning)\b/i.test(a.prompt + ' ' + a.text) ||
    !a.prompt.trim() || Buffer.byteLength(a.text) > 128 || Buffer.byteLength(a.prompt) > 4096)) return { text }; // No partial/oversized menu.
  return { text, ...(rows.length && { inline_keyboard: rows }) };
}
