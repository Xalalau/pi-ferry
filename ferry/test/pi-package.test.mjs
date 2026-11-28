import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { snapshot } from '../../integrations/pi-ferry/install.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const integration = 'integrations/pi-ferry';
const sdk = process.env.FERRY_TEST_PI_SDK_DIR || dirname(dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent'))));
const cli = join(sdk, JSON.parse(readFileSync(join(sdk, 'package.json'))).bin.pi);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function write(path, bytes) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 }); writeFileSync(path, bytes, { flag: 'wx' });
}
function census(dir) {
  return readdirSync(dir, { recursive: true }).sort().flatMap(name => {
    const path = join(dir, name), st = lstatSync(path);
    if (st.isDirectory()) return [];
    assert.ok(st.isFile() && st.nlink === 1, `Not a standalone regular file: ${name}`);
    return [[name, hash(readFileSync(path))]];
  });
}

test('offline stock package install: unpacked npm payload survives source removal beside the actual Telegram entry', { skip: process.platform === 'win32' }, t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'ferry-package-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const src = join(dir, 'build-source'), out = join(dir, 'output'), pkg = join(dir, 'keep', `pi-ferry-${JSON.parse(readFileSync(join(root, integration, 'standalone.package.json'), 'utf8')).version}`);
  const project = join(dir, 'project'), agent = join(dir, 'agent'), tg = join(agent, 'extensions/telegram');
  for (const path of [project, out, pkg, tg]) mkdirSync(path, { recursive: true, mode: 0o700 });
  const env = { HOME: dir, TMPDIR: dir, PATH: process.env.PATH, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', PI_TELEMETRY: '0',
    npm_config_offline: 'true', npm_config_ignore_scripts: 'true', npm_config_update_notifier: 'false', npm_config_userconfig: '/dev/null' };
  function run(cmd, args, cwd = project, ok = true) {
    const p = spawnSync(cmd, args, { cwd, env, timeout: 60000, encoding: 'utf8' });
    assert.ifError(p.error); assert.equal(p.signal, null);
    if (ok) assert.equal(p.status, 0, p.stderr + p.stdout); else assert.notEqual(p.status, 0);
    return p.stdout;
  }
  const pi = (...args) => run(process.execPath, [cli, ...args]);
  const load = () => JSON.parse(run(process.execPath, [join(root, 'ferry/test/pi-package-load.mjs'), join(sdk, 'dist/index.js'), pkg]));
  const build = ok => run(process.execPath, [join(src, integration, 'package.mjs'), '--output-dir', out], project, ok);

  // Synthetic prepared checkout: actual snapshot input bytes and a few forbidden neighbors, no dependency on a live profile.
  const { files } = snapshot();
  for (const [path, bytes] of files) {
    if (path === 'runtime/package.json' || path === 'runtime/node_modules/@sinclair/typebox/package.json') continue; // synthesized
    write(join(src, path === 'index.ts' ? `${integration}/index.ts` : path.slice('runtime/'.length)), bytes);
  }
  for (const name of ['install.mjs', 'package.mjs', 'standalone.package.json', 'PACKAGE.md']) copyFileSync(join(root, integration, name), join(src, integration, name));
  for (const name of ['ferry/bridge.token', 'dist/pi-telegram/index.js', 'node_modules/unrelated/index.js']) write(join(src, name), 'never package this');

  const art = JSON.parse(build(true)), archive = `${art.target}.tgz`;
  assert.equal(art.target, join(out, basename(pkg))); build(false); // no clobber
  const corrupt = join(src, 'node_modules/@sinclair/typebox/license');
  writeFileSync(corrupt, 'unreviewed bytes');
  const other = join(dir, 'other'); mkdirSync(other);
  run(process.execPath, [join(src, integration, 'package.mjs'), '--output-dir', other], project, false);
  assert.deepEqual(readdirSync(other), []);
  const meta = readFileSync(join(src, integration, 'standalone.package.json')), readme = readFileSync(join(src, integration, 'PACKAGE.md'));
  assert.equal(JSON.parse(meta).name, 'pi-ferry'); assert.deepEqual(JSON.parse(meta).pi, { extensions: ['./index.ts'] }); assert.ok(!JSON.parse(meta).scripts);
  const expected = [...files, ['package.json', meta], ['README.md', readme]].map(([n, bytes]) => [n, hash(bytes)]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  assert.deepEqual(census(art.target), expected);
  run('npm', ['pack', '--offline', '--ignore-scripts', '--pack-destination', out], art.target);
  assert.deepEqual(run('tar', ['-tzf', archive]).trimEnd().split('\n').sort(), expected.map(([name]) => `package/${name}`));
  run('tar', ['-xzf', archive, '-C', pkg, '--strip-components=1']);
  assert.deepEqual(census(pkg), expected); // every byte, including README, notices and TypeBox's complete pinned ESM distribution

  // An installed Telegram sibling from the unchanged root manifest and compiled distribution (not a command stub).
  copyFileSync(join(root, 'package.json'), join(tg, 'package.json')); cpSync(join(root, 'dist'), join(tg, 'dist'), { recursive: true });
  write(join(tg, 'patch.json'), 'disposable Telegram patch sentinel');
  const state = join(agent, 'tmp/pi-telegram'); write(join(state, 'sentinel.json'), 'disposable Telegram state');
  const ts = census(tg), ss = census(state);
  const baseline = load(); assert.deepEqual(baseline.errors, []); assert.equal(baseline.extensions.length, 1);
  const [telegram] = baseline.extensions;
  assert.equal(telegram.path, join(tg, 'dist/pi-telegram/index.js'));
  assert.ok(telegram.commands.includes('telegram-connect') && telegram.tools.includes('telegram_message'));

  pi('install', archive); // Local FILE: stock Pi may say Installed, but does not unpack.
  const bad = load(); assert.ok(bad.errors.some(e => e.path === archive)); assert.deepEqual(bad.extensions, baseline.extensions);
  pi('remove', archive);
  pi('install', pkg); assert.ok(pi('list').includes(pkg));
  rmSync(src, { recursive: true }); rmSync(out, { recursive: true }); // new loader has neither source nor original artifact
  const fresh = load(); assert.deepEqual(fresh.errors, []);
  assert.deepEqual(fresh.extensions.filter(e => e.path === telegram.path), [telegram]);
  assert.deepEqual(fresh.extensions.filter(e => e.path !== telegram.path), [{ path: join(pkg, 'index.ts'),
    commands: ['ferry-connect', 'ferry-disconnect', 'ferry-forget', 'ferry-share', 'ferry-status', 'ferry-token', 'ferry-unshare'], tools: ['ferry_attach'] }]);
  pi('remove', pkg); assert.ok(!pi('list').includes(pkg)); assert.deepEqual(load(), baseline);
  assert.ok(existsSync(pkg)); assert.deepEqual(census(pkg), expected); assert.deepEqual(census(tg), ts); assert.deepEqual(census(state), ss);
});
