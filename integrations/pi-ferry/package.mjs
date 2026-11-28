// Build a relocatable local Pi package; never inspect a Pi profile or invoke a package manager.
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { snapshot, sourceBytes } from './install.mjs';

function main([flag, out, ...extra]) {
  if (flag !== '--output-dir' || !out || extra.length) throw Error('Usage: node integrations/pi-ferry/package.mjs --output-dir /absolute/output-directory');
  const parent = lstatSync(out);
  if (out === '/' || out !== realpathSync(out) || out.split('/').includes('extensions') || !parent.isDirectory() ||
      parent.uid !== process.geteuid() || (parent.mode & 0o022)) throw Error('Use a canonical owner-controlled output directory outside Pi extension trees.');

  const bytes = sourceBytes('integrations/pi-ferry/standalone.package.json');
  const { name, version } = JSON.parse(bytes);
  if (name !== 'pi-ferry' || !/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid standalone package identity.');
  const target = join(out, `${name}-${version}`);
  const { files } = snapshot(); // Same vetted input bytes as the sibling installer, NOT a copy of an installed extension.
  files.set('README.md', sourceBytes('integrations/pi-ferry/PACKAGE.md'));
  mkdirSync(target, { mode: 0o700 }); // Reserve exclusively, including on repeat builds. Do not replace a registered path.
  for (const [path, content] of files) {
    const dest = join(target, path); // Keep the private runtime's native ESM resolution and notices intact.
    mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
    writeFileSync(dest, content, { flag: 'wx', mode: 0o600 });
  }
  writeFileSync(join(target, 'package.json'), bytes, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ name, version, target, files: files.size + 1 }));
}

try { main(process.argv.slice(2)); }
catch (e) {
  console.error('Ferry package build refused:', e.code || (e.constructor === Error ? e.message : 'Invalid package.'));
  process.exitCode = 1;
}
