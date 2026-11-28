// Explicit, same-process Web startup. Importing this file does not load Web, an SDK or a receiver.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadPiWeb } from '../host/pi-web.mjs';
import { SESSION_ID } from '../host/core.mjs';
import { bridgeTransport, localOrigin, modelOptions, readBridgeToken } from './local.mjs';

const incompatible = () => { throw Error('Stock Pi Web has no safe Ferry factory. Supply reviewed in-process openControlled source ports (see docs/ferry-web-host.md), or use standalone Ferry.'); };
export function loadArchiveRoutes(load, server) {
  const extras = {
    'app/api/sessions/ui-state/route.js': 'a3410090e20ebc05e7c238835961b2b7de335c45d9264944fdce84a5862931f0',
    'chunks/2069.js': 'ae5c0628c355c903e0df7f69f971ee55063c62afc8df49fa67ea6e8c32267a46',
  };
  for (const [name, expected] of Object.entries(extras)) {
    if (createHash('sha256').update(readFileSync(join(server, name))).digest('hex') !== expected) throw Error('Unreviewed Web archive owner.');
  }
  load(join(server, 'app/api/sessions/route.js'));
  load(join(server, 'app/api/sessions/ui-state/route.js'));
}

// Passive binding only. The stock manager's OF is NOT a controlled SDK factory.
// A deployment may supply an independent source export of the same manager, or
// pass the complete named source ports instead when it is not this pinned image.
export async function pinnedFerryWeb({ pkg, scope, openControlled }) {
  if (typeof openControlled !== 'function') incompatible();
  const { workspace, agentDir, sessionDir } = scope;
  if (!workspace || realpathSync(workspace) !== workspace || !agentDir || realpathSync(agentDir) !== agentDir ||
      process.env.PI_CODING_AGENT_DIR !== agentDir || !sessionDir || resolve(sessionDir) !== sessionDir ||
      dirname(sessionDir) !== join(agentDir, 'sessions')) throw Error('Explicit canonical Web scope required.');
  const { sdk, ports, index, webpack } = await loadPiWeb({ pkg, loadRoutes: loadArchiveRoutes });
  const ui = await webpack(10879), schema = await webpack(12069);
  if (ports.openSession === openControlled || sdk.getAgentDir() !== agentDir || ![index.eP, index.O8, ui.$q, ui.ej, schema.KI].every(f => typeof f === 'function')) incompatible();
  // Never call dQ/Bp or os on a cache miss (it falls back to dQ). Authorize
  // filenames before header reads. Parent-linked histories are ineligible.
  const rows = allowed => {
    let files;
    try { if (realpathSync(sessionDir) !== sessionDir) throw Error('Indirect Web session directory.'); files = readdirSync(sessionDir, { withFileTypes: true }); }
    catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    const out = [];
    for (const file of files) {
      const id = /_([A-Za-z0-9-]+)\.jsonl$/.exec(file.name)?.[1];
      if (!file.isFile() || !id || !SESSION_ID.test(id) || !allowed(id)) continue;
      const path = join(sessionDir, file.name);
      if (lstatSync(path).nlink !== 1) continue;
      const header = index.eP(path);
      if (header?.id !== id || header.cwd !== workspace || header.parentSession != null) continue;
      out.push({ id, path, cwd: workspace }); // Never project firstMessage, summary, cwd or path.
    }
    return out;
  };
  const exactFile = key => { const matches = rows(id => id === key); return matches.length === 1 ? matches[0].path : null; };
  return { sdk, rows, ports: {
    findLive: ports.findLive, refreshIndex: ports.refreshIndex,
    resolveFile: async id => {
      const file = exactFile(id);
      if (!file) return null;
      index.O8(id, file); // Web's own bidirectional exact-path cache, before os().
      return ports.resolveFile(id);
    },
    openControlled(key, file, cwd, build) {
      if (file && exactFile(key) !== file) throw Error('Cannot reopen a missing session.');
      return openControlled(key, file, cwd, build);
    },
    archiveState: () => ui.ej(),
    setArchived(id, archived) {
      const parsed = schema.KI({ action: 'set', ids: [id], archived });
      if (!parsed.ok || !exactFile(id)) throw Error('Invalid Web archive selection.');
      return ui.$q(parsed.request);
    },
    keepAlive(session, isActive) {
      const registry = globalThis[Symbol.for('@agegr/pi-web/session-liveness/v1')];
      return registry?.version === 1 ? registry.register({ name: 'ferry-web', sessionId: session.sessionId, sessionFile: session.sessionFile, isActive }) : undefined;
    },
  } };
}

const hostKey = Symbol.for('pi-ferry/web-worker/v1');
export async function startFerryWeb({ pkg, openControlled, web, scope, ferryOrigin, tokenFile, modelOrigin, modelIds, reasoningModelIds = [], signal }) {
  const origin = localOrigin(ferryOrigin), models = modelOptions(modelOrigin, modelIds, reasoningModelIds);
  if (models.origin === origin || !scope || Boolean(web) === Boolean(pkg)) throw Error('Specify one Web integration, publication scope and separate local endpoints.');
  if (typeof (web ? web.ports?.openControlled : openControlled) !== 'function') incompatible();
  if (globalThis[hostKey]) throw Error('A Ferry Web activation already exists.');
  const controller = new AbortController(), live = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
  const activation = {}; globalThis[hostKey] = activation;
  const release = () => { if (globalThis[hostKey] === activation) delete globalThis[hostKey]; };
  let pi;
  try {
    live.throwIfAborted();
    const token = await readBridgeToken(tokenFile);
    const { createWebSession } = await import('./web-session.mjs');
    pi = createWebSession({ web: web ?? await pinnedFerryWeb({ pkg, scope, openControlled }), scope, models });
    const { runWorker } = await import('./worker.mjs');
    live.throwIfAborted();
    const done = runWorker({ transport: bridgeTransport(origin, token), pi, signal: live })
      .catch(() => { throw Error('Ferry Web worker stopped; verify the bridge binding before restarting.'); })
      .finally(async () => { try { await pi.close(); } finally { release(); } });
    void done.catch(() => {}); // Caller observes failures through done (also via stop).
    return { done, stop() { controller.abort(); return done; } };
  } catch (error) { try { await pi?.close(); } finally { release(); } throw error; }
}
