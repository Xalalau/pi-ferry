// Fresh process in a disposable Pi profile. Load settings/discovery exactly as Pi does; never open a session.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { Server, Socket } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [sdk, pkg] = process.argv.slice(2);
let attempts = 0;
Socket.prototype.connect = Server.prototype.listen = globalThis.fetch = () => { attempts++; throw Error('No network during discovery'); };
const { DefaultResourceLoader } = await import(pathToFileURL(sdk));
const base = pathToFileURL(join(pkg, 'runtime') + '/').href, loaded = new Set();
registerHooks({ resolve(specifier, ctx, next) {
  const r = next(specifier, ctx);
  if (ctx.parentURL?.startsWith(base)) assert.ok(r.url.startsWith(base) || r.url.startsWith('node:'), `Escaped package: ${specifier}`);
  if (r.url.startsWith(base)) loaded.add(r.url.slice(base.length));
  return r;
} });
const loader = new DefaultResourceLoader({ cwd: process.cwd(), agentDir: process.env.PI_CODING_AGENT_DIR });
await loader.reload();
const { errors, extensions } = loader.getExtensions();
const ferry = extensions.find(e => e.resolvedPath === join(pkg, 'index.ts'));
if (ferry) {
  assert.equal(ferry.sourceInfo.origin, 'package');
  assert.ok(loaded.has('ferry/pi-extension.mjs'));
  assert.ok(!loaded.has('ferry/worker.mjs') && ferry.handlers.has('session_start')); // auto-start of an enabled saved receiver only
  // Registration alone doesn't exercise the native, lazy helper dependency closure.
  for (const name of ['worker', 'queue-controls', 'live-pi-session', 'live-pi-turn', 'live-transport', 'live-pi-web']) {
    await import(new URL(`ferry/${name}.mjs`, base));
  }
  assert.ok(loaded.has('node_modules/@sinclair/typebox/build/esm/index.mjs'));
}
assert.equal(attempts, 0);
console.log(JSON.stringify({ errors, extensions: extensions.map(e => ({ path: e.resolvedPath,
  commands: [...e.commands.keys()].sort(), tools: [...e.tools.keys()].sort() })) }));
