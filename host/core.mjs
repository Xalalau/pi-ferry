// Cross-session alert receipts. The native bridge, not this module, owns chat UI/media/queues.
import { createHash } from 'node:crypto';
export const GATEWAY_KEY = Symbol.for('pi-ferry/telegram-service/v1');
export const SESSION_ID = /^[a-zA-Z0-9-]{8,80}$/;

export function uniqueSessionPrefix(id, ids) {
  let length = 8;
  while (length < id.length && ids.some(other => other !== id && other.startsWith(id.slice(0, length)))) length += 1;
  return id.slice(0, length);
}

export function createAlertLedger({ getSelection, send, loadAlerts, saveAlerts, sourceLabel = id => id.slice(0, 8) }) {
  let stopped = false;
  const jobs = new Map();
  const receipts = new Map(loadAlerts() ?? []);
  const persist = () => {
    while (receipts.size > 256) {
      const key = [...receipts.keys()].find(key => receipts.get(key).status !== 'pending');
      if (!key) throw Error('Too many pending alerts.');
      receipts.delete(key);
    }
    saveAlerts([...receipts]);
  };
  return {
    async alert(request) {
      const selection = getSelection();
      if (stopped || !selection) throw Error('Telegram is not attached to a session. Use /sessions or /new first.');
      if (!request || typeof request.id !== 'string' || request.id.length > 200 || !request.id.length || typeof request.text !== 'string' || !request.text.trim() || request.text.length > 4000 || typeof request.sourceId !== 'string' || !SESSION_ID.test(request.sourceId) || (request.title !== undefined && (typeof request.title !== 'string' || request.title.length > 120))) throw Error('Invalid alert request.');
      const hash = createHash('sha256').update(JSON.stringify([request.text, request.title || '', request.sourceId])).digest('hex');
      const prior = receipts.get(request.id);
      if (prior) {
        if (prior.hash !== hash) throw Error('Alert ID reused with different content.');
        if (jobs.has(request.id)) return jobs.get(request.id);
        if (prior.status === 'delivered') return { delivered: true, duplicate: true };
        throw Error('Previous alert outcome is unknown or failed; do not resend blindly.');
      }
      const job = (async () => {
        receipts.set(request.id, { hash, status: 'pending' });
        persist();
        try {
          const label = sourceLabel(request.sourceId);
          const resolvedLabel = label && typeof label.then === 'function' ? await label : label;
          if (stopped || selection !== getSelection()) throw Error('Selection lost before delivery.');
          const result = await send(`🔔 ${request.title || 'Session alert'}\nSource session: ${resolvedLabel}\n\n${request.text}`);
          if (!result?.ok) throw Error(`Telegram delivery failed: ${result?.reason || 'unknown'}. Do not retry blindly.`);
          receipts.set(request.id, { hash, status: 'delivered' });
          persist();
          return { delivered: true, duplicate: false };
        } catch (error) {
          receipts.set(request.id, { hash, status: 'unknown' });
          persist();
          throw error;
        }
      })();
      jobs.set(request.id, job);
      try { return await job; } finally { jobs.delete(request.id); }
    },
    stop() { stopped = true; },
  };
}
