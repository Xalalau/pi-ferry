// Pi Web owns trust, archive metadata, persistence and its live-session registry.
// These named ports can also be supplied directly by a source-level Web integration.
import { randomUUID } from 'node:crypto';

export function webDirectory({ listSaved, listLive, findLive, resolveFile, openSession, refreshIndex, archiveState, keepAlive }) {
  for (const port of [listSaved,listLive,findLive,resolveFile,openSession,refreshIndex,archiveState]) {
    if (typeof port !== 'function') throw Error('Incomplete Web session directory.');
  }
  return {
    list: async () => [...await listSaved(), ...listLive({ includeTransient: true })],
    archiveState, get: findLive, pathFor: resolveFile, keepAlive,
    async open(id, file) {
      if (!file || await resolveFile(id) !== file) throw Error('Cannot reopen a missing session.');
      return (await openSession(id, file)).session;
    },
    async create(cwd) {
      // No caller-supplied trust option, path, or session identity. Use Web's own factory.
      const { session } = await openSession(`telegram-${randomUUID()}`, '', cwd);
      await session.waitUntilReady();
      if (!session.isAlive() || session.isChatOnly() || session.hasSuppressedCompletionNotifications()) throw Error('Web refused a regular session.');
      session.inner.sessionManager.appendMessage({ role:'user', content:[{ type:'text', text:'[telegram] /new — session requested by the user.' }], timestamp:Date.now() });
      session.inner.refreshContext();
      session.inner.setSessionName(`Telegram ${new Date().toISOString().slice(0,16).replace('T',' ')}`);
      refreshIndex(); return session;
    },
  };
}
