import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const cli = 'integrations/pi-ferry/install.mjs';
const suite = process.platform === 'win32' ? test.skip : test;
function fixture(t) {
  const dir = mkdtempSync(join(root, '.test-ferry-install-'));
  t.after(() => rmSync(dir, { recursive: true, force: true })); // exclusively created test sandbox, never an agent-dir argument
  const agent = join(dir, 'agent'), project = join(dir, 'project');
  mkdirSync(agent, { mode: 0o700 }); mkdirSync(project, { mode: 0o700 });
  const env = { HOME: dir, TMPDIR: dir, XDG_CACHE_HOME: dir, PI_CODING_AGENT_DIR: agent,
    PI_OFFLINE: '1', PI_TELEMETRY: '0', OTEL_SDK_DISABLED: 'true', AWS_EC2_METADATA_DISABLED: 'true' };
  const run = (...args) => {
    const p = spawnSync(process.execPath, args, { cwd: project, env, encoding: 'utf8', timeout: 45000 });
    assert.ifError(p.error); assert.equal(p.signal, null); return p;
  };
  let source = root;
  const call = (action, ...tail) => run(join(source, cli), action, '--agent-dir', agent, ...tail);
  function ok(action, ...tail) { const p = call(action, ...tail); assert.equal(p.status, 0, p.stderr); return JSON.parse(p.stdout); }
  function no(action, ...tail) { const p = call(action, ...tail); assert.notEqual(p.status, 0); assert.equal(p.stdout, ''); return p.stderr; }
  const ext = join(agent, 'extensions'), dest = join(ext, 'pi-ferry');
  return { dir, agent, ext, dest, project, run, ok, no, source: s => { source = s; } };
}
function file(path, bytes) { mkdirSync(dirname(path), { recursive: true, mode: 0o700 }); writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 }); }
function mirrorSource(dir) {
  const base = join(dir, 'source');
  function copy(rel) { const dest = join(base, rel); mkdirSync(dirname(dest), { recursive: true }); copyFileSync(join(root, rel), dest); }
  for (const rel of ['LICENSE', 'ferry/NOTICE', 'integrations/pi-ferry/index.ts', cli, 'node_modules/@sinclair/typebox/license']) copy(rel);
  for (const [dir, ext] of [['ferry', '.mjs'], ['host', '.mjs'], ['dist/lib', '.js']]) {
    for (const name of readdirSync(join(root, dir)).filter(n => n.endsWith(ext))) copy(`${dir}/${name}`);
  }
  const box = 'node_modules/@sinclair/typebox/build/esm';
  cpSync(join(root, box), join(base, box), { recursive: true });
  file(join(base, 'ferry/not-a-runtime-module.mjs'), 'throw Error("should not be installed")');
  file(join(base, 'dist/pi-telegram/index.js'), 'throw Error("should not be installed")');
  return base;
}

suite('offline sibling install, source disappears, stock Pi discovers the matching factory and every live lazy module resolves within snapshot', t => {
  const f = fixture(t), src = mirrorSource(f.dir); f.source(src);
  const sentinels = new Map(Object.entries({
    'extensions/pi-telegram/index.ts': 'export default function (pi) { pi.registerCommand("fixture-telegram", { handler() {} }); }',
    'extensions/pi-telegram/patch.json': Buffer.from([0, 255, 1, 2]), 'extensions/pi-telegram/config.json': 'unrelated Telegram config',
    'tmp/pi-telegram/state.json': 'unrelated Telegram state', 'settings.json': '{"extensions":[]}',
  }));
  for (const [path, bytes] of sentinels) file(join(f.agent, path), bytes);
  const intact = () => { for (const [path, bytes] of sentinels) assert.deepEqual(readFileSync(join(f.agent, path)), Buffer.from(bytes)); };
  mkdirSync(join(f.ext, 'mjs-only')); file(join(f.ext, 'mjs-only/index.mjs'), 'throw Error("bare .mjs was auto-discovered")');
  const p = f.ok('inspect'); assert.equal(p.occupied, false); assert.ok(!existsSync(f.dest));
  const pin = ['--expect', p.sha256];
  f.no('install', '--expect', '0'.repeat(64)); assert.ok(!existsSync(f.dest));
  f.ok('install', ...pin); intact(); f.no('install', ...pin); f.ok('check', ...pin);
  const snapshot = join(f.dest, 'runtime');
  assert.deepEqual(readFileSync(join(snapshot, 'ferry/pi-extension.mjs')), readFileSync(join(src, 'ferry/pi-extension.mjs')));
  assert.deepEqual(readdirSync(join(snapshot, 'node_modules')), ['@sinclair']);
  for (const name of ['host/service.mjs', 'ferry/connect.mjs', 'dist/pi-telegram', 'ferry/not-a-runtime-module.mjs', 'ferry/bridge.token']) assert.ok(!existsSync(join(snapshot, name)));
  renameSync(src, join(f.dir, 'offline')); f.source(root); // checkout is gone at the original path
  const load = f.run(join(root, 'ferry/test/pi-install-load.mjs')); assert.equal(load.status, 0, load.stderr);
  intact(); f.ok('remove', ...pin); intact(); assert.ok(!existsSync(f.dest));
  assert.deepEqual(readdirSync(f.ext).sort(), ['mjs-only', 'pi-telegram']);
});

suite('refuses unknown occupants, symlinks, hardlinks, edits and extra directories without partial removal', t => {
  const f = fixture(t); const pin = ['--expect', f.ok('inspect').sha256]; assert.ok(!existsSync(f.ext));
  symlinkSync(f.project, f.ext); f.no('install', ...pin); assert.deepEqual(readdirSync(f.project), []); unlinkSync(f.ext);
  mkdirSync(f.ext, { mode: 0o700 }); mkdirSync(f.dest, { mode: 0o700 }); f.no('install', ...pin); f.no('remove', ...pin); rmdirSync(f.dest);
  symlinkSync(f.project, f.dest); f.no('install', ...pin); f.no('remove', ...pin); unlinkSync(f.dest);
  f.ok('install', ...pin); const path = join(f.dest, 'runtime/ferry/pi-extension.mjs'), bytes = readFileSync(path);
  function refused() { f.no('check', ...pin); f.no('remove', ...pin); assert.ok(existsSync(join(f.dest, 'index.ts'))); }
  writeFileSync(path, 'changed'); refused(); writeFileSync(path, bytes);
  const extra = join(f.dest, 'unknown'); mkdirSync(extra); refused(); rmdirSync(extra);
  const external = join(f.project, 'not-ours'); file(external, bytes); unlinkSync(path);
  symlinkSync(external, path); refused(); unlinkSync(path);
  linkSync(external, path); refused(); unlinkSync(path); file(path, bytes);
  const receipt = join(f.dest, 'ferry-install.json'), original = readFileSync(receipt);
  writeFileSync(receipt, JSON.stringify({ format: 'pi-ferry-offline-snapshot-v1', files: [['../pi-telegram/index.ts', '0'.repeat(64)]] }));
  refused(); writeFileSync(receipt, original); f.ok('remove', ...pin); assert.deepEqual(readFileSync(external), bytes);
});

suite('shared Docker parents require explicit primary-group trust; neither world write nor weakened leaf is accepted', t => {
  const f = fixture(t), trust = '--trust-profile-group'; mkdirSync(f.ext, { mode: 0o700 });
  const pin = ['--expect', f.ok('inspect').sha256];
  for (const parent of [f.agent, f.ext]) {
    assert.equal(lstatSync(parent).gid, process.getegid());
    chmodSync(parent, 0o775); f.no('inspect'); f.no('install', ...pin); f.ok('inspect', trust);
    chmodSync(parent, 0o777); f.no('inspect', trust); f.no('install', ...pin, trust); chmodSync(parent, 0o700);
  }
  chmodSync(f.agent, 0o775); chmodSync(f.ext, 0o775);
  f.ok('install', ...pin, trust); f.no('check', ...pin); f.no('remove', ...pin); f.ok('check', ...pin, trust);
  const path = join(f.dest, 'index.ts');
  for (const [p, restored] of [[path, 0o600], [f.dest, 0o700]]) {
    assert.equal(lstatSync(p).mode & 0o777, restored);
    chmodSync(p, 0o775); f.no('remove', ...pin, trust); chmodSync(p, restored);
  }
  f.ok('remove', ...pin, trust); for (const p of [f.agent, f.ext]) assert.equal(lstatSync(p).mode & 0o777, 0o775);
  const err = f.no('install', '--token', 'never-echo-me'); assert.ok(!err.includes('never-echo-me'));
});
