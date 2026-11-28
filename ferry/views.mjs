// Only pure helpers from the fork build; never load the extension composition root.
// Zones: Ferry controls, assistant output. See ../LICENSE (llblab, MIT).
import { parseTelegramCommand } from '../dist/lib/commands.js';
import { planTelegramButtonReply } from '../dist/lib/outbound-buttons.js';
import { getAgentMessageText } from '../dist/lib/replies.js';
import { stripTelegramCommentMarkupForDelivery } from '../dist/lib/outbound-markup.js';

import { credentialLike } from './local.mjs';

const commands = new Set(['help', 'status', 'queue', 'abort', 'stop']);
export function commandName(text) {
  const parsed = parseTelegramCommand(text);
  return parsed && !parsed.args && text.trim().toLowerCase() === `/${parsed.name}` && commands.has(parsed.name) ? parsed.name : undefined;
}
const helpText = '/status — show local Pi state\n/queue — count waiting turns\n/abort — interrupt this turn; keep waiting turns\n/stop — interrupt this turn and clear waiting turns\n/help — show commands';
export const failure = text => ({ text, error: true });
export const maxTextBytes = 64 * 1024;
export const menuPrefix = 'ferry:read-only:';

export function readOnlyView(name, menu, state, settling, queued) {
  const labels = { queue: 'Queue', help: 'Help', status: 'Status' };
  if (!Object.hasOwn(labels, name)) return undefined;
  const text = name === 'help' ? helpText : name === 'queue' ? `Waiting turns: ${queued}.` :
    `Dedicated local Pi session: ${state}.${state === 'idle' && settling ? ' Settling previous turn.' : ''} Waiting turns: ${queued}.`;
  const cells = [...menu].filter(([, item]) => item !== name).map(([prompt, item]) => ({ text: labels[item], prompt }));
  return { text, inline_keyboard: [cells] };
}

export function finalReply(message) {
  if (message?.role !== 'assistant' || message.stopReason !== 'stop') return failure('No completed local model answer.');
  const source = getAgentMessageText(message);
  if (!source.isWellFormed() || credentialLike(source) || /<\/?(?:think|thinking|reasoning)\b/i.test(source)) return failure('Local answer withheld: invalid text, credential-like data or unseparated reasoning.');
  if (Buffer.byteLength(source) > maxTextBytes) return failure('Local model answer exceeded the 64 KiB limit.');
  const actions = new Map();
  const plan = planTelegramButtonReply(source, { rendering: 'html', registerAction(action) {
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
    /\p{Cc}/u.test(a.text) || a.prompt.startsWith(menuPrefix) || Buffer.byteLength(a.text) > 128 || Buffer.byteLength(a.prompt) > 4096)) return { text }; // No partial/oversized menu.
  return { text, ...(rows.length && { inline_keyboard: rows }) };
}
