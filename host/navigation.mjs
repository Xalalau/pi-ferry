// Native Telegram command metadata and snapshot-based, owner-scoped session choices.
import { SESSION_ID } from './core.mjs';
export const COMMANDS = [
  ['start', 'Open the native panel'], ['help', 'Show all commands'],
  ['sessions', 'Choose an active or archived session'], ['new', 'Create a session with confirmation'],
  ['disconnect', 'Detach without deleting the conversation'],
  ['status', 'Show session status'], ['model', 'Choose a model'],
  ['thinking', 'Set thinking level'], ['settings', 'Open settings'],
  ['queue', 'Manage queued work'], ['name', 'Rename the session'],
  ['compact', 'Compact context'], ['continue', 'Queue a continuation'],
  ['next', 'Advance to next turn'], ['abort', 'Interrupt the turn'],
  ['stop', 'Interrupt and clear waiting work'],
].map(([command, description]) => ({ command, description }));
export function completeBotCommands(native) {
  const merged = new Map(COMMANDS.map(command => [command.command, command]));
  for (const command of native) if (!merged.has(command.command)) merged.set(command.command, command);
  return [...merged.values()];
}
// The native catalogue owns built-ins, registered companion commands and templates.
export const SERVICE_HELP = '/help — show all commands\n/sessions active or /sessions archived — list sessions\n/sessions 1 or /sessions <ID> — select from the list\n/sessions page 2 — next page\n/disconnect — detach when idle with an empty queue\nBare numbers and IDs select for five minutes after listing. Ordinary input exits the picker. Ready queued prompts stay with the source as a steer packet.';
// Match Web's archivedAt semantics; zero is a valid archived timestamp.
export function filterSessionGroup(sessions, state, group) {
  if (!['active', 'archived'].includes(group)) throw Error('Invalid session group.');
  return sessions.filter(info => {
    const value = state?.sessions?.[info.id]?.archivedAt;
    const archived = typeof value === 'number' && Number.isFinite(value) && value >= 0;
    return group === 'archived' ? archived : !archived;
  });
}
export function sessionGroup(value) {
  const key = value.toLowerCase();
  if (key === 'active' || key === 'ativas') return 'active';
  if (key === 'archived' || key === 'arquivadas') return 'archived';
  return null;
}
export const SESSION_GROUP_MENU = 'Choose a session category:\n\n1. Active (not archived) — /sessions active\n2. Archived — /sessions archived\n\nReply 1 or 2 within five minutes. Selection does not change archive status.';
export function sessionLabel(info, session) {
  const id = session?.sessionId || info?.id;
  const first = session?.inner?.messages?.find(message => message.role === 'user')?.content;
  const firstText = typeof first === 'string' ? first : first?.find?.(part => part.type === 'text')?.text;
  const name = session?.inner?.sessionManager?.getSessionName?.() || info?.name || info?.firstMessage || firstText || 'Untitled';
  const title = String(name).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 90);
  return `${id ? String(id).slice(0, 13) : 'no session'} — ${title}`;
}
export function createSessionPicker({ now = Date.now, ttl = 300000 } = {}) {
  let snapshot = [], expires = 0, choosing = false;
  return {
    get active() { return choosing && now() <= expires; },
    preview(sessions, { refresh = false } = {}) {
      return refresh || !snapshot.length || now() > expires ? sessions : snapshot;
    },
    invalidate() { snapshot = []; expires = 0; choosing = false; },
    show(sessions, { refresh = false } = {}) {
      if (refresh || !snapshot.length || now() > expires) snapshot = sessions.map(info => ({ ...info }));
      expires = now() + ttl; choosing = true;
      return snapshot;
    },
    cancel() { choosing = false; },
    isBareChoice(text, sessions) {
      if (!choosing || now() > expires) return false;
      return /^\d+$/.test(text) || (/^[0-9a-f-]{8,80}$/i.test(text) && text.includes('-')) ||
        (SESSION_ID.test(text) && sessions.some(info => info.id.startsWith(text)));
    },
    resolve(value, sessions) {
      const numericId = value.length >= 8 && sessions.some(info => info.id.startsWith(value));
      if (/^\d+$/.test(value) && !numericId) {
        if (!snapshot.length || now() > expires) return { error: 'Open /sessions for a current numbered list.' };
        const number = Number(value);
        if (!Number.isSafeInteger(number) || number < 1 || number > snapshot.length) return { error: 'Number outside the list. Use /sessions to view choices.' };
        const info = sessions.find(info => info.id === snapshot[number - 1].id);
        if (!info) return { error: 'Session no longer available. Refresh with /sessions; numbering was not remapped.' };
        choosing = false;
        return { info };
      }
      const exact = sessions.find(info => info.id === value);
      const matches = SESSION_ID.test(value) ? exact ? [exact] : sessions.filter(info => info.id.startsWith(value)) : [];
      if (matches.length !== 1) return { error: 'Missing or ambiguous ID. Use a list number or a longer prefix.' };
      choosing = false;
      return { info: matches[0] };
    },
  };
}
