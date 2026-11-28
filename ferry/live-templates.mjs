// Per-publication Pi prompt-template consent and Ferry's native ticket views.
// Read only AgentSession.promptTemplates (already loaded); never paths, descriptions,
// command providers, profile resources or typed slash input.
import { credentialLike } from './local.mjs';

const publicName = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const needsArgs = /\$(?:\d|@|ARGUMENTS|\{(?:\d|@|ARGUMENTS))/;
const pageSize = 6;
const stale = () => { throw Error('Template selection changed.'); };

function matches(rows, names) {
  if (!Array.isArray(rows) || rows.length > 1024) return;
  const byName = new Map();
  for (const row of rows) {
    const name = row?.name;
    if (names.has(name)) byName.set(name, byName.has(name) ? null : row);
  }
  return byName;
}
function capture(inner, names) {
  const rows = inner.promptTemplates, byName = matches(rows, names);
  if (!byName) return;
  const items = []; let total = 0;
  for (const name of names) {
    const row = byName.get(name), text = row?.content;
    if (!row || row.argumentHint || typeof text !== 'string' || text.length > 4096 || !text.trim() ||
        Buffer.byteLength(text) > 4096 || !text.isWellFormed() || credentialLike(text) || needsArgs.test(text) ||
        /[\p{Cf}\p{Zl}\p{Zp}]/u.test(text) || /\p{Cc}/u.test(text.replace(/[\t\r\n]/g, ''))) return;
    if ((total += Buffer.byteLength(text)) > 16384) return;
    items.push({ name, text, row });
  }
  // A reload (even same name/body), ambiguity, in-place edit or hint change needs
  // fresh consent. Never re-read a file to try to recover a vanished enrollment.
  let valid = true;
  return { items: Object.freeze(items.map(({ name, text }) => Object.freeze({ name, text }))), current() {
    if (valid) {
      try {
        const live = inner.promptTemplates === rows && matches(rows, names);
        valid = !!live && items.every(({ name, row, text }) => live.get(name) === row && row.content === text && !row.argumentHint);
      } catch { valid = false; }
    }
    return valid;
  } };
}

export async function configureTemplateSharing(inner, ui, current, commit) {
  const input = await ui.input('Public prompt templates for THIS session: enter exact names separated by spaces to preview their full loaded contents locally. Empty disables sharing; Cancel keeps the current list.');
  if (!current() || input === undefined) return;
  if (input === '') { commit(undefined); return 'Prompt template sharing disabled. Earlier timeline messages are not erased.'; }
  const fields = typeof input === 'string' && input.length <= 1600 && input.split(' ');
  const names = new Set(fields || []);
  const policy = fields && fields.length <= 32 && fields.length === names.size && fields.every(s => publicName.test(s) && !credentialLike(s)) && capture(inner, names);
  if (!policy) return 'No change. Use unique loaded names (lowercase letters, numbers, hyphen or underscore). Argument templates, unsafe text and oversized selections cannot be shared.';
  const summary = policy.items.map(({name, text}) => `${name}:\n${text}`).join('\n\n');
  const yes = await ui.confirm('Share these template names AND their full contents?',
    `Anyone who can read the shared Ferry Agent timeline can see these names and template contents when opened. Operators can Run the literal text with this Pi session’s tools and permissions. No arguments. This replaces the previous list for this session only.\n\n${summary}`);
  if (!current() || !yes) return;
  if (!policy.current()) return 'Templates changed during review. Nothing new was shared.';
  commit(policy); return 'Template list approved for this session. Open Prompt templates from /start in Ferry when idle.';
}

// No names or input from the wire are resolved through the SDK. The native
// /pick registry holds this snapshot and the exact local page/row operation.
export function templateView({ snapshot, page, index }, ticket, review) {
  if (!snapshot.current()) stale();
  const { items } = snapshot;
  if (index !== undefined) {
    const { name, text } = items[index];
    return { text: `Review template: ${name}\nRun sends the following literal prompt to this shared Pi session (no arguments).\n\n${text}`,
      inline_keyboard: [[{ text: 'Run', prompt: review(text, snapshot.current) }]] };
  }
  const op = fields => ticket({ kind: 'template', snapshot, ...fields });
  const rows = items.slice(page * pageSize, (page + 1) * pageSize).map(({ name }, i) =>
    [{ text: name, command: op({ index: page * pageSize + i }) }]);
  const pager = [];
  if (page > 0) pager.push({ text: 'Previous', command: op({ page: page - 1 }) });
  if ((page + 1) * pageSize < items.length) pager.push({ text: 'Next', command: op({ page: page + 1 }) });
  if (pager.length) rows.push(pager);
  return { text: `Prompt templates · page ${page + 1}/${Math.ceil(items.length / pageSize)}\nChoose a name to review its literal prompt. Arguments are not supported.`, inline_keyboard: rows };
}
