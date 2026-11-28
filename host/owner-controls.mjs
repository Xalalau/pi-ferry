// The raw-update port runs before ordinary admission. Only consume owner DM controls;
// leave callbacks, albums, edits, business, guest and non-command traffic to native owners.
import { createSessionPicker, sessionGroup, SERVICE_HELP, SESSION_GROUP_MENU, sessionLabel } from './navigation.mjs';
import { uniqueSessionPrefix } from './core.mjs';

export function ownerControls({ ownerId, runtime, list, selected, live, enqueue, navigate, reply, report, now = Date.now }) {
  const picker = createSessionPicker({ now });
  let categoryUntil = -1, group = 'active';
  const reset = () => { picker.invalidate(); categoryUntil = -1; };
  return async (update, execution) => {
    const m = update.message;
    if (!m || m.from?.id !== ownerId || m.from.is_bot !== false || m.chat?.type !== 'private' || m.chat.id !== ownerId ||
        m.business_connection_id || m.sender_chat || m.guest_query_id) return 'pass';
    const text = m.text?.trim() || '';
    const match = /^\/sessions(?:@[\w]+)?(?:\s+(.*))?$/is.exec(text);
    try {
      runtime().assertOwner(); execution.assertCurrent();
      const schedule = (choice, category) => {
        execution.assertCurrent();
        const source = selected();
        const from = sessionLabel(source, source && live(source.id));
        const to = choice ? sessionLabel(choice, live(choice.id)) : 'detached';
        runtime().afterRemoval(execution, assertCurrent => enqueue(async () => {
          assertCurrent();
          if (selected() !== source) throw Error('Selection changed.');
          const info = choice && (await list(category)).find(row => row.id === choice.id);
          if (choice && !info) throw Error('Session is no longer available in this category.');
          assertCurrent(); await navigate(info ?? null);
        }, `${from} → ${to}`));
      };
      if (/^\/disconnect(?:@\w+)?$/i.test(text)) {
        reset(); await reply(`Preparing to disconnect ${sessionLabel(selected(), selected() && live(selected().id))}; waiting for the idle and queue checks.`);
        schedule(null); return 'consume';
      }
      if (text === '/' || /^\/help(?:@\w+)?(?:\s.*)?$/is.test(text)) {
        reset(); await reply(runtime().catalogue(), 'html');
        await reply(SERVICE_HELP);
        return 'consume';
      }
      if (/^\/quit(?:@\w+)?(?:\s|$)/i.test(text)) {
        reset(); await reply('Telegram cannot shut down the service. Use /disconnect to detach.'); return 'consume';
      }
      if (match && !match[1]) {
        reset(); await reply(SESSION_GROUP_MENU); categoryUntil = now() + 300000; return 'consume';
      }
      let args = match ? match[1].trim() : text;
      const category = !match && now() <= categoryUntil;
      if (category && /^\d+$/.test(text) && !/^[12]$/.test(text)) {
        await reply('Choose 1 (active) or 2 (archived).'); return 'consume';
      }
      const request = sessionGroup(match ? args : category ? (text === '1' ? 'active' : text === '2' ? 'archived' : text) : '');
      if (request) { reset(); group = request; args = ''; }
      const rows = match || picker.active || request ? await list(group) : [];
      if (!match && !request && !picker.isBareChoice(text, rows)) {
        categoryUntil = -1; picker.cancel();
        if (!selected() && (!text.startsWith('/') || /^\/(?:continue|next)\b/.test(text))) {
          await reply('Choose a session with /sessions or create one with /new first.'); return 'consume';
        }
        return 'pass';
      }
      execution.assertCurrent(); categoryUntil = -1;
      if (args && !args.startsWith('page ')) {
        const choice = picker.resolve(args, rows);
        if (choice.error) await reply(choice.error);
        else { await reply(`Preparing to connect to ${sessionLabel(choice.info, live(choice.info.id))}.`); schedule(choice.info, group); }
      } else {
        const shown = picker.preview(rows, { refresh: !args });
        const pages = Math.max(1, Math.ceil(shown.length / 12));
        const page = args ? Number(args.slice(5)) : 1;
        if (!Number.isInteger(page) || page < 1 || page > pages) await reply('Invalid page. Use /sessions.');
        else {
          const offset = (page - 1) * 12;
          const lines = shown.slice(offset, offset + 12).map((info, i) => {
            const current = rows.find(row => row.id === info.id);
            const name = String(info.name || info.firstMessage || 'Untitled').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 90);
            return `${offset+i+1}. ${info.id === selected()?.id ? '→ ' : ''}${name}${!current ? ' [unavailable]' : current.running ? ' [running]' : ''}\nID: ${uniqueSessionPrefix(info.id, shown.map(row => row.id))}`;
          });
          await reply(`${group === 'active' ? 'Active' : 'Archived'} sessions — page ${page}/${pages}\n\n${lines.join('\n\n') || 'No sessions.'}\n\nReply with a number or ID within five minutes.${page < pages ? `\n/sessions page ${page+1}` : ''}`);
          execution.assertCurrent(); picker.show(shown, { refresh: true });
        }
      }
    } catch { reset(); report(); }
    return 'consume';
  };
}
