// An external launcher need not be able to resolve Web's package. Only a resident runtime is evidence.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { webPackage } from '../live-pi-web.mjs';

test('external launcher finds only one loaded Web owner; installations on disk are not owners', t => {
  const root = mkdtempSync(join(tmpdir(), 'ferry-launcher-'));
  const previous = process.argv[1]; process.argv[1] = join(root, 'profile', 'startup.cjs');
  const load = createRequire(process.argv[1]), cached = [];
  t.after(() => { process.argv[1] = previous; for (const file of cached) delete load.cache[file]; rmSync(root, {recursive:true, force:true}); });
  function installed(instance) {
    const pkg = join(root, instance, 'node_modules', '@agegr', 'pi-web');
    const file = join(pkg, '.next', 'server', 'webpack-runtime.js');
    mkdirSync(dirname(file), {recursive:true}); writeFileSync(file, 'module.exports = function webpack() {};');
    writeFileSync(join(pkg, 'package.json'), '{"name":"@agegr/pi-web"}');
    cached.push(file); return {pkg, file};
  }
  const a = installed('server-a'), b = installed('server-b');
  assert.throws(() => webPackage(), /One running/);
  load(a.file); assert.equal(webPackage(), a.pkg);
  load(b.file); assert.throws(() => webPackage(), /One running/);
});
