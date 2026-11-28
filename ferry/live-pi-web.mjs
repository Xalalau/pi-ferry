// Bind the same regular Web session factory as the Telegram host, not its service or bot.
import { createRequire } from 'node:module';
import { dirname, isAbsolute } from 'node:path';
import { loadPiWeb } from '../host/pi-web.mjs';
import { webSessionPorts } from '../host/web-directory.mjs';
import { loadArchiveRoutes } from './web-host.mjs';

export function webPackage() {
  const entry = process.argv[1];
  if (!entry || !isAbsolute(entry)) throw Error('Pi Web process required.');
  return dirname(createRequire(entry).resolve('@agegr/pi-web/package.json'));
}

export async function pinnedLivePiWeb(pkg = webPackage()) {
  const { ports, webpack } = await loadPiWeb({ pkg, loadRoutes: loadArchiveRoutes });
  const ui = await webpack(10879), schema = await webpack(12069);
  if (![ui.ej, ui.$q, schema.KI].every(fn => typeof fn === 'function')) throw Error('Unsupported Web archive port.');
  const archiveState = () => ui.ej();
  const directory = webSessionPorts({ ...ports, archiveState });
  return {
    findLive: ports.findLive, refreshIndex: ports.refreshIndex, archiveState,
    // The caller authorizes the cwd/creation and confirms /new. No incoming path, trust flag or SDK replacement.
    createRegular: cwd => directory.createRegular('ferry', cwd),
    setArchived(id, archived) {
      const parsed = schema.KI({ action: 'set', ids: [id], archived });
      if (!parsed.ok || !ports.findLive(id)) throw Error('Unavailable Web archive target.');
      return ui.$q(parsed.request);
    },
    keepAlive(session, isActive) {
      const registry = globalThis[Symbol.for('@agegr/pi-web/session-liveness/v1')];
      return registry?.version === 1 ? registry.register({ name: 'pi-ferry', sessionId: session.sessionId, sessionFile: session.sessionFile, isActive }) : undefined;
    },
  };
}
