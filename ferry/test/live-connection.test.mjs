// Saved Ferry connection storage in a disposable profile directory. No Pi, network or real token.
import assert from 'node:assert/strict';
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { profileDir, savedConnection, writeBridgeToken } from '../live-connection.mjs';
import { readBridgeToken } from '../local.mjs';

const token = 'ferry_int_' + 'A1-_'.repeat(10) + 'xyz', origin = 'https://ferry.lan', tokenFile = '/home/me/.ferry-pi-private/bridge.token';
const conn = (extra = {}) => ({ origin, tokenFile, token, workspace: '/workspace', session: 'session-0001', sessionFile: '/sessions/s.jsonl', enabled: true, ...extra });
const bytes = (o = origin, t = token, format = 'pi-ferry-connection-v1', f = tokenFile, rest = {}) => JSON.stringify({ format, ...conn({ origin: o, token: t, tokenFile: f, ...rest }) }) + '\n';
const legacyBytes = () => JSON.stringify({ format: 'pi-ferry-connection-v1', origin, tokenFile, token }) + '\n';
async function profile(t) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'ferry-connection-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, store: savedConnection(dir), file: join(dir, 'pi-ferry-connection.json') };
}
const put = (file, content, mode = 0o600) => writeFile(file, content, { mode }).then(() => chmod(file, mode));

test('profile directory follows Pi: PI_CODING_AGENT_DIR (with ~) or ~/.pi/agent, always absolute', () => {
  assert.equal(token.length, 53);
  assert.equal(profileDir({}), join(homedir(), '.pi', 'agent'));
  assert.equal(profileDir({ PI_CODING_AGENT_DIR: '/srv/pi/agent/' }), '/srv/pi/agent');
  assert.equal(profileDir({ PI_CODING_AGENT_DIR: '~/profile' }), join(homedir(), 'profile'));
  assert.equal(profileDir({ PI_CODING_AGENT_DIR: 'relative' }), join(process.cwd(), 'relative'));
  assert.throws(() => savedConnection('relative/dir'));
});

test('nothing saved, then an atomic 0600 save with exact bytes, whatever the umask; replacing leaves no temp file', async t => {
  const { dir, store, file } = await profile(t);
  assert.deepEqual(await store.read(), { status: 'none' }); assert.equal(store.path, file);
  const old = process.umask();
  try {
    for (const mask of [0o022, 0o077, 0o277]) {
      process.umask(mask);
      const next = mask === 0o277 ? 'http://10.0.0.7:8080' : origin;
      await store.save(conn({ origin: next }));
      const s = await stat(file);
      assert.equal(s.mode & 0o7777, 0o600); assert.equal(s.uid, process.geteuid()); assert.equal(s.nlink, 1);
      assert.equal(await readFile(file, 'utf8'), bytes(next));
      assert.deepEqual(await store.read(), { status: 'saved', ...conn({ origin: next }) });
    }
  } finally { process.umask(old); }
  assert.deepEqual(await readdir(dir), ['pi-ferry-connection.json']);
});

test('save refuses values a connect could not have used, and never writes them', async t => {
  const { dir, store } = await profile(t);
  for (const [o, k] of [['http://127.0.0.1:80', token], ['http://example.com', token], [origin + '/', token], [origin, token.slice(1)],
    [origin, token + 'x'], [origin, 'ferry_ext_' + token.slice(10)], [origin, null], [undefined, token]]) {
    await assert.rejects(store.save(conn({ origin: o, token: k })));
  }
  for (const f of ['relative/bridge.token', '/a/../b', '/a/\nb', '/' + token, '', null, '/' + 'x'.repeat(4096)]) {
    await assert.rejects(store.save(conn({ tokenFile: f })));
  }
  for (const extra of [{ workspace: 'relative' }, { workspace: null }, { enabled: 'yes' }, { session: null }, { sessionFile: null },
    { session: 'bad id!', sessionFile: '/s' }, { session: 'session-0001', sessionFile: 'relative.jsonl' }]) {
    await assert.rejects(store.save(conn(extra)), JSON.stringify(extra));
  }
  await store.save(conn({ session: null, sessionFile: null, enabled: false })); await store.forget();
  assert.deepEqual(await readdir(dir), []);
});

test('unusable files read as invalid, never partially: mode, type, links, owner, size, encoding, keys, values, layout', async t => {
  const { dir, store, file } = await profile(t);
  const cases = [
    () => put(file, bytes(), 0o644), () => put(file, bytes(), 0o400), () => put(file, bytes(), 0o640), () => put(file, bytes(), 0o700),
    async () => { const real = join(dir, 'real'); await put(real, bytes()); await symlink(real, file); },
    async () => { await put(file, bytes()); await link(file, join(dir, 'second-link')); },
    () => mkdir(file),
    () => put(file, JSON.stringify({ format: 'pi-ferry-connection-v1', origin, tokenFile, token, extra: true }) + '\n'),
    () => put(file, JSON.stringify({ format: 'pi-ferry-connection-v1', origin, token }) + '\n'),
    () => put(file, JSON.stringify({ format: 'pi-ferry-connection-v1', origin, tokenFile, token, workspace: '/workspace' }) + '\n'),
    () => put(file, bytes(origin, token, 'pi-ferry-connection-v1', tokenFile, { enabled: 1 })),
    () => put(file, bytes(origin, token, 'pi-ferry-connection-v1', 'relative/bridge.token')),
    () => put(file, JSON.stringify({ format: 'pi-ferry-connection-v1', origin }) + '\n'),
    () => put(file, JSON.stringify({ origin, format: 'pi-ferry-connection-v1', tokenFile, token }) + '\n'),
    () => put(file, JSON.stringify({ format: 'pi-ferry-connection-v1', origin, tokenFile, token }, null, 2) + '\n'),
    () => put(file, bytes().trimEnd()),
    () => put(file, `{"format":"pi-ferry-connection-v1","origin":"http://10.0.0.1","origin":"${origin}","tokenFile":"${tokenFile}","token":"${token}"}\n`),
    () => put(file, bytes(origin, token, 'pi-ferry-connection-v2')),
    () => put(file, bytes('http://127.0.0.1:80')), () => put(file, bytes('http://example.com')), () => put(file, bytes('HTTPS://ferry.lan')),
    () => put(file, bytes(origin, token.slice(0, 52))), () => put(file, bytes(origin, 'x'.repeat(53))),
    () => put(file, Buffer.concat([Buffer.from(bytes().slice(0, -2)), Buffer.from([0xff]), Buffer.from('"}\n')])),
    () => put(file, bytes() + ' '.repeat(8192)), () => put(file, '[]\n'), () => put(file, ''),
  ];
  for (const make of cases) {
    await rm(file, { recursive: true, force: true });
    await make(); assert.deepEqual(await store.read(), { status: 'invalid' }, String(make));
  }
  await rm(file, { recursive: true, force: true });
  await put(file, bytes()); assert.equal((await store.read()).status, 'saved');
  // The earlier four-key layout is still read, as a receiver that is off.
  await rm(file); await put(file, legacyBytes());
  assert.deepEqual(await store.read(), { status: 'saved', origin, tokenFile, token, workspace: null, session: null, sessionFile: null, enabled: false });
  // Another effective user: the file (and a profile that is neither theirs nor root's) is not trusted.
  const uid = process.geteuid(); t.mock.method(process, 'geteuid', () => uid + 1);
  assert.deepEqual(await store.read(), { status: 'invalid' }); await assert.rejects(store.save(conn()));
});

test('profile directory trust: real directory owned by this account; group-writable accepted, world-writable and symlinked refused', async t => {
  const { dir, store, file } = await profile(t);
  await store.save(conn());
  await chmod(dir, 0o775); assert.equal((await store.read()).status, 'saved'); await store.save(conn({ origin: 'http://10.0.0.7' }));
  await chmod(dir, 0o777); assert.deepEqual(await store.read(), { status: 'invalid' });
  await assert.rejects(store.save(conn())); await assert.rejects(store.forget());
  await chmod(dir, 0o700);
  const alias = join(await realpath(tmpdir()), `ferry-connection-alias-${process.pid}`);
  await symlink(dir, alias); t.after(() => rm(alias, { force: true }));
  const viaLink = savedConnection(alias);
  assert.deepEqual(await viaLink.read(), { status: 'invalid' });
  await assert.rejects(viaLink.save(conn())); await assert.rejects(viaLink.forget());
  assert.equal(await readFile(file, 'utf8'), bytes('http://10.0.0.7'), 'nothing written or removed through the symlink');
});

test('save replaces a planted symlink or bad file atomically without following it; a directory there fails cleanly', async t => {
  const { dir, store, file } = await profile(t);
  const victim = join(dir, 'victim'); await put(victim, 'untouched');
  await symlink(victim, file); await store.save(conn());
  assert.equal(await readFile(victim, 'utf8'), 'untouched'); assert.ok((await lstat(file)).isFile());
  assert.equal((await store.read()).status, 'saved');
  await rm(file); await mkdir(file);
  await assert.rejects(store.save(conn()));
  assert.deepEqual((await readdir(dir)).sort(), ['pi-ferry-connection.json', 'victim'], 'temp file removed after a failed rename');
  await assert.rejects(store.forget()); assert.ok((await stat(file)).isDirectory(), 'forget never removes a directory');
});

test('forget unlinks exactly the saved entry and reports whether one existed', async t => {
  const { dir, store, file } = await profile(t);
  assert.equal(await store.forget(), false);
  const other = join(dir, 'settings.json'); await put(other, '{}');
  await store.save(conn()); assert.equal(await store.forget(), true);
  await assert.rejects(stat(file), { code: 'ENOENT' }); assert.equal(await readFile(other, 'utf8'), '{}');
  // An unusable entry (here a symlink) can be forgotten too; its target survives.
  await symlink(other, file); assert.equal(await store.forget(), true);
  assert.equal(await readFile(other, 'utf8'), '{}'); assert.deepEqual(await store.read(), { status: 'none' });
});

test('a typed token is written atomically to an owner-only private file the token reader accepts', async t => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'ferry-token-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, '.ferry-pi-private', 'bridge.token');
  await writeBridgeToken(file, token);
  assert.equal((await stat(join(dir, '.ferry-pi-private'))).mode & 0o777, 0o700); assert.equal((await stat(file)).mode & 0o7777, 0o600);
  assert.equal(await readFile(file, 'utf8'), token + '\n'); assert.equal(await readBridgeToken(file), token);
  const next = 'ferry_int_' + 'Z'.repeat(43); await writeBridgeToken(file, next);
  assert.equal(await readBridgeToken(file), next); assert.deepEqual(await readdir(join(dir, '.ferry-pi-private')), ['bridge.token']);
  for (const bad of ['', 'ferry_int_x', token + 'x', ' ' + token]) await assert.rejects(writeBridgeToken(file, bad));
  await assert.rejects(writeBridgeToken('relative/bridge.token', token));
  await chmod(join(dir, '.ferry-pi-private'), 0o750); await assert.rejects(writeBridgeToken(file, token), 'group-readable directory refused');
  assert.equal(await readFile(file, 'utf8'), next + '\n');
});
