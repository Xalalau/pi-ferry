// Optional legacy Web packaging adapter. No auto-discovery, server edits or bundled Web code.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveAgentDir } from '../dist/lib/paths.js';
import { webDirectory } from './web-directory.mjs';

// Only these previously reviewed Web module compositions have known export semantics.
// The second manager image changes metrics only. Do not infer exports on upgrades.
const images = {
  'app/api/sessions/route.js': ['ca06ca0b9f16e3322f1f170514a7f558d5fe4664a28a093dc441497a85c4b39c'],
  'chunks/5582.js': ['5e37388c42e5753350a424f270a519db6da956ff9f1ca3bfd45054ef9059b48a'],
  'chunks/6429.js': ['d5d20a32730910719fd680fe7658fb5b015d405e0d6f331e725b9eab28f1e815','513561d94dea1e49b582f9c4b4689cfafde71a9eae9cd4cf3e94408dc7553b4a'],
};
// Passive packaging seam: only an explicit caller loads the reviewed Web exports.
export async function loadPiWeb({ pkg, loadRoutes = (load, server) => load(join(server, 'app/api/sessions/route.js')) }) {
  if (!isAbsolute(pkg)) throw Error('An absolute Pi Web package root is required.');
  const read = file => JSON.parse(readFileSync(file,'utf8'));
  const manifest = join(pkg, 'package.json');
  const web = read(manifest);
  const sdkRoot = join(dirname(dirname(pkg)), '@earendil-works/pi-coding-agent');
  const peer = read(join(sdkRoot, 'package.json'));
  if (web.name !== '@agegr/pi-web' || web.version !== '0.18.0' || peer.name !== '@earendil-works/pi-coding-agent' || peer.version !== '1.6.0') throw Error('Unreviewed Web or SDK package.');
  const server = join(pkg, '.next/server');
  for (const [name, allowed] of Object.entries(images)) {
    if (!allowed.includes(createHash('sha256').update(readFileSync(join(server,name))).digest('hex'))) throw Error(`Unreviewed Web adapter: ${name}`);
  }
  const load = createRequire(manifest);
  loadRoutes(load, server);
  const webpack = load(join(server,'webpack-runtime.js'));
  const manager = await webpack(56429), index = await webpack(40402);
  const ports = { listSaved:index.dQ, listLive:manager.Bp, findLive:manager.hH, resolveFile:index.os,
    openSession:manager.OF, refreshIndex:index.mD };
  if (!Object.values(ports).every(fn => typeof fn === 'function')) throw Error('Incomplete Web manager.');
  const sdk = await import(pathToFileURL(join(sdkRoot,peer.exports['.'].import)));
  return { sdk, ports, index, manager, webpack };
}

export async function startPiWeb({ pkg, workspace, alerts = false }) {
  const { sdk, ports } = await loadPiWeb({ pkg });
  const { startService } = await import('./service.mjs');
  const sessions = webDirectory({ ...ports,
    archiveState() {
      try { return JSON.parse(readFileSync(join(resolveAgentDir(), 'pi-web-session-state.json'), 'utf8')); }
      catch (e) { if (e.code === 'ENOENT') return {}; throw Error('Archive index unavailable.'); }
    },
    keepAlive(session, isActive) {
      const registry = globalThis[Symbol.for('@agegr/pi-web/session-liveness/v1')];
      return registry?.version === 1 ? registry.register({ name:'telegram-native-host', sessionId:session.sessionId, sessionFile:session.sessionFile, isActive }) : () => {};
    },
  });
  const stat = readFileSync('/proc/self/stat', 'utf8');
  const processIdentity = { pid: process.pid, startTicks: stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19], kernelBoot: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() };
  return startService({ sdk, sessions, workspace, alerts, processIdentity });
}
