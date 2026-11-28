// Pi Web owns trust, archive metadata, persistence and its live-session registry.
// The exact-ID ports do not require access to a profile-wide list.
import { randomUUID } from 'node:crypto';

export function webSessionPorts({ findLive, resolveFile, openSession, refreshIndex, archiveState, keepAlive }) {
  for (const port of [findLive,resolveFile,openSession,refreshIndex,archiveState]) {
    if (typeof port !== 'function') throw Error('Incomplete Web session directory.');
  }
  return {
    archiveState, get: findLive, pathFor: resolveFile, keepAlive, refreshIndex,
    async open(id, file, ...factoryOptions) {
      if (!file || await resolveFile(id) !== file) throw Error('Cannot reopen a missing session.');
      return (await openSession(id, file, ...factoryOptions)).session;
    },
    async createRegular(source, cwd, ...factoryOptions) {
      return (await openSession(`${source}-${randomUUID()}`, '', cwd, ...factoryOptions)).session;
    },
  };
}

export function webDirectory({ listSaved, listLive, ...ports }) {
  if (![listSaved,listLive].every(f => typeof f === 'function')) throw Error('Incomplete Web session directory.');
  const exact = webSessionPorts(ports);
  return {
    ...exact, list: async () => [...await listSaved(), ...listLive({ includeTransient: true })],
    async create(cwd) {
      // No caller-supplied trust option, path, or session identity. Use Web's own factory.
      const session = await exact.createRegular('telegram', cwd);
      await session.waitUntilReady();
      if (!session.isAlive() || session.isChatOnly() || session.hasSuppressedCompletionNotifications()) throw Error('Web refused a regular session.');
      session.inner.sessionManager.appendMessage({ role:'user', content:[{ type:'text', text:'[telegram] /new — session requested by the user.' }], timestamp:Date.now() });
      session.inner.refreshContext();
      session.inner.setSessionName(`Telegram ${new Date().toISOString().slice(0,16).replace('T',' ')}`);
      exact.refreshIndex(); return session;
    },
  };
}
