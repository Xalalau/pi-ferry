// Invoked only in the disposable profile by pi-install.test.mjs, never by the installer.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { Server, Socket } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let attempts = 0;
const blocked = () => { attempts++; throw Error('No network in discovery test.'); };
Socket.prototype.connect = Server.prototype.listen = globalThis.fetch = blocked;
const { discoverAndLoadExtensions } = await import('@earendil-works/pi-coding-agent');
const agent = process.env.PI_CODING_AGENT_DIR, target = join(agent, 'extensions/pi-ferry');
const base = pathToFileURL(join(target, 'runtime') + '/').href;
const loaded = new Set();
// Even when the temp fixture is under this repo, no module in the snapshot may
// resolve through the repo/host's node_modules or another extension.
registerHooks({ resolve(specifier, ctx, next) {
  const r = next(specifier, ctx);
  if (ctx.parentURL?.startsWith(base)) assert.ok(r.url.startsWith(base) || r.url.startsWith('node:'), `Escaped snapshot: ${specifier}`);
  if (r.url.startsWith(base)) loaded.add(r.url.slice(base.length));
  return r;
} });
const { extensions, errors } = await discoverAndLoadExtensions([], process.cwd(), agent);
assert.deepEqual(errors, []);
assert.deepEqual(extensions.map(e => e.resolvedPath).sort(), ['pi-ferry', 'pi-telegram'].map(n => join(agent, 'extensions', n, 'index.ts')));
const ferry = extensions.find(e => e.resolvedPath === join(target, 'index.ts'));
assert.deepEqual([...ferry.commands.keys()].sort(), ['ferry-connect', 'ferry-disconnect', 'ferry-forget', 'ferry-share', 'ferry-status', 'ferry-token', 'ferry-unshare']);
assert.deepEqual([...ferry.tools.keys()], ['ferry_attach']);
// session_start only restarts a receiver that an earlier /ferry-connect turned on (none in this profile).
assert.ok(ferry.handlers.has('session_start'));
assert.ok(loaded.has('ferry/pi-extension.mjs'));
assert.ok(!loaded.has('ferry/worker.mjs'));
// Qualify the production lazy branches' module resolution, NOT a live Web
// activation, token read, SDK operation, or transport. No /ferry-connect here.
for (const name of ['worker', 'queue-controls', 'live-connection', 'live-pi-session', 'live-pi-turn', 'live-progress', 'live-transport', 'live-pi-web']) {
  await import(new URL(`ferry/${name}.mjs`, base));
}
assert.ok(loaded.has('node_modules/@sinclair/typebox/build/esm/index.mjs'));
assert.equal(attempts, 0);
