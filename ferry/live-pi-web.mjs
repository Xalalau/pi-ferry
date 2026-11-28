// Bind the same regular Web session factory as the Telegram host, not its service or bot.
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { loadPiWeb } from '../host/pi-web.mjs';
import { webSessionPorts } from '../host/web-directory.mjs';
import { loadArchiveRoutes } from './web-host.mjs';

export function webPackage() {
  // A launcher outside Web's dependency tree can already be serving this session.
  // Identify its resident CJS runtime, not a package guessed from argv, cwd or NODE_PATH.
  const suffix = sep + join('node_modules','@agegr','pi-web','.next','server','webpack-runtime.js');
  const cache = createRequire(import.meta.url).cache;
  const owners = Object.keys(cache).filter(file => isAbsolute(file) && file.endsWith(suffix) &&
    cache[file]?.loaded && cache[file].filename === file && typeof cache[file].exports === 'function');
  if (owners.length !== 1) throw Error('One running Pi Web runtime is required.');
  return dirname(dirname(dirname(owners[0])));
}

export async function pinnedLivePiWeb(pkg = webPackage()) {
  const { ports, webpack } = await loadPiWeb({ pkg, loadRoutes: loadArchiveRoutes });
  const ui = await webpack(10879), schema = await webpack(12069);
  if (![ui.ej, ui.$q, schema.KI].every(fn => typeof fn === 'function')) throw Error('Unsupported Web archive port.');
  const archiveState = () => ui.ej();
  const directory = webSessionPorts({ ...ports, archiveState });
  return {
    findLive: ports.findLive, refreshIndex: ports.refreshIndex, archiveState,
    // Reopen a saved Web session by exact ID and file (Web's own resolver and factory).
    open: (id, file) => directory.open(id, file),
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
