// The live connector's saved Ferry origin, AI token file path and a copy of the AI
// token in the Pi profile, so a recreated container or a later activation needs no
// second token entry. Read and written only by explicit /ferry-connect and
// /ferry-forget. Zones: Ferry credentials.
import { randomBytes } from 'node:crypto';
import { constants as fs } from 'node:fs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { SESSION_ID } from '../host/core.mjs';
import { credentialLike, readBridgeToken } from './local.mjs';
import { ferryOrigin } from './live-transport.mjs';

export const savedConnectionFormat = 'pi-ferry-connection-v1';
export const savedConnectionName = 'pi-ferry-connection.json';
const maxBytes = 8192;

// Pi's own default: PI_CODING_AGENT_DIR (with a leading ~), else ~/.pi/agent.
export function profileDir(env = process.env) {
  const value = env.PI_CODING_AGENT_DIR, home = homedir();
  if (!value) return resolve(home, '.pi', 'agent');
  return resolve(value === '~' ? home : value.startsWith('~/') ? join(home, value.slice(2)) : value);
}

// Full layout: the connection plus the always-on receiver's workspace, last selected
// session and on/off switch. The older four-key layout is still read (never auto-started).
const keys = ['format', 'origin', 'tokenFile', 'token', 'workspace', 'session', 'sessionFile', 'enabled'];
const legacyKeys = keys.slice(0, 4);
const serialize = c => JSON.stringify({ format: savedConnectionFormat, origin: c.origin, tokenFile: c.tokenFile, token: c.token,
  workspace: c.workspace, session: c.session, sessionFile: c.sessionFile, enabled: c.enabled }) + '\n';
const legacy = (origin, tokenFile, token) => JSON.stringify({ format: savedConnectionFormat, origin, tokenFile, token }) + '\n';
// The token file path is a hint for a later read (a rotated token written to the same
// file wins over the saved copy); readBridgeToken still checks that file itself.
const tokenPath = p => typeof p === 'string' && p.length <= 4096 && resolve(p) === p && !/\p{Cc}/u.test(p) && !credentialLike(p);
function usable(origin, tokenFile, token) {
  try {
    // Exactly what /ferry-connect would have produced; no normalization on read.
    return typeof origin === 'string' && ferryOrigin(origin) === origin && tokenPath(tokenFile) &&
      typeof token === 'string' && token.length === 53 && credentialLike(token);
  } catch { return false; }
}
const sessionId = id => typeof id === 'string' && SESSION_ID.test(id) && !/\s/.test(id) && !credentialLike(id);
function complete(c) {
  return !!c && usable(c.origin, c.tokenFile, c.token) && tokenPath(c.workspace) && typeof c.enabled === 'boolean' &&
    (c.session === null ? c.sessionFile === null : sessionId(c.session) && tokenPath(c.sessionFile));
}
// A real directory owned by this account or root. Group-writable profiles (shared
// Docker volumes) are accepted: whoever can write the profile can already replace
// this extension. World-writable ones are not.
async function trustedProfile(dir) {
  const s = await lstat(dir);
  if (!s.isDirectory() || ![process.geteuid(), 0].includes(s.uid) || (s.mode & 0o002)) throw Error('Untrusted Pi profile directory.');
}
const privateFile = s => s.isFile() && s.uid === process.geteuid() && s.nlink === 1 && (s.mode & 0o7777) === 0o600 && s.size <= maxBytes;

export function savedConnection(dir = profileDir()) {
  if (typeof dir !== 'string' || resolve(dir) !== dir) throw Error('Expected an absolute Pi profile directory.');
  const path = join(dir, savedConnectionName);
  // {status:'none'} only when nothing is saved; anything else unusable is 'invalid'.
  async function read() {
    let handle;
    try {
      let before;
      try { before = await lstat(path); } catch (e) { if (e?.code === 'ENOENT') return { status: 'none' }; throw e; }
      await trustedProfile(dir);
      if (!privateFile(before) || !fs.O_NOFOLLOW || !fs.O_NONBLOCK) throw Error();
      handle = await open(path, fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK);
      const st = await handle.stat();
      if (!privateFile(st) || st.dev !== before.dev || st.ino !== before.ino) throw Error();
      const bytes = Buffer.alloc(maxBytes + 1), { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== st.size) throw Error();
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead));
      const data = JSON.parse(text);
      // Strict: exactly the keys of one layout, in the exact bytes this module writes.
      if (!data || typeof data !== 'object' || Array.isArray(data) || data.format !== savedConnectionFormat) throw Error();
      const names = Object.keys(data).join();
      if (names === legacyKeys.join()) {
        if (!usable(data.origin, data.tokenFile, data.token) || text !== legacy(data.origin, data.tokenFile, data.token)) throw Error();
        return { status: 'saved', origin: data.origin, tokenFile: data.tokenFile, token: data.token, workspace: null, session: null, sessionFile: null, enabled: false };
      }
      if (names !== keys.join() || !complete(data) || text !== serialize(data)) throw Error();
      const { format: _, ...connection } = data;
      return { status: 'saved', ...connection };
    } catch { return { status: 'invalid' }; } // Never echo paths, contents or errno details.
    finally { await handle?.close().catch(() => {}); }
  }
  // Atomic replacement: an exclusive 0600 temp file in the same directory, fsync, rename.
  async function save(connection) {
    if (!complete(connection)) throw Error('Invalid Ferry connection.');
    let handle, temp, created = false;
    try {
      await trustedProfile(dir);
      temp = join(dir, `.${savedConnectionName}.${randomBytes(8).toString('hex')}.tmp`);
      handle = await open(temp, fs.O_WRONLY | fs.O_CREAT | fs.O_EXCL | fs.O_NOFOLLOW, 0o600);
      created = true; // Only a file this call created may be removed on failure.
      // The reader requires exactly 0600; only a umask that masks owner bits needs a change.
      if (((await handle.stat()).mode & 0o7777) !== 0o600) await handle.chmod(0o600);
      await handle.writeFile(serialize(connection));
      // Node's permission model (not Pi Web's default runtime) disables fsync outright;
      // any other sync failure aborts the save.
      await handle.sync().catch(e => { if (e?.code !== 'ERR_ACCESS_DENIED') throw e; });
      await handle.close(); handle = undefined;
      await rename(temp, path); created = false;
    } catch { throw Error('Cannot save the Ferry connection.'); }
    finally {
      await handle?.close().catch(() => {});
      if (created) await unlink(temp).catch(() => {});
    }
  }
  // Unlink this one directory entry (never a directory, never through a symlinked profile).
  async function forget() {
    try {
      await trustedProfile(dir);
      let s;
      try { s = await lstat(path); } catch (e) { if (e?.code === 'ENOENT') return false; throw e; }
      if (s.isDirectory()) throw Error();
      await unlink(path);
      return true;
    } catch { throw Error('Cannot remove the saved Ferry connection.'); }
  }
  return Object.freeze({ path, read, save, forget });
}

// The default private token file: written when the operator types the token into
// /ferry-connect or /ferry-token, read back through the usual private-file checks.
export const defaultTokenFile = (home = homedir()) => join(home, '.ferry-pi-private', 'bridge.token');
export const validToken = t => typeof t === 'string' && t.length === 53 && /^ferry_int_[A-Za-z0-9_-]{43}$/.test(t);
export async function writeBridgeToken(path, token) {
  if (!validToken(token) || typeof path !== 'string' || resolve(path) !== path) throw Error('Invalid AI token.');
  let handle, temp, created = false;
  try {
    const dir = dirname(path);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const d = await lstat(dir);
    if (!d.isDirectory() || d.uid !== process.geteuid() || (d.mode & 0o077)) throw Error();
    temp = join(dir, `.bridge.token.${randomBytes(8).toString('hex')}.tmp`);
    handle = await open(temp, fs.O_WRONLY | fs.O_CREAT | fs.O_EXCL | fs.O_NOFOLLOW, 0o600);
    created = true;
    if (((await handle.stat()).mode & 0o7777) !== 0o600) await handle.chmod(0o600);
    await handle.writeFile(token + '\n');
    await handle.sync().catch(e => { if (e?.code !== 'ERR_ACCESS_DENIED') throw e; });
    await handle.close(); handle = undefined;
    await rename(temp, path); created = false;
    if (await readBridgeToken(path) !== token) throw Error();
  } catch { throw Error('Cannot save the AI token file.'); }
  finally {
    await handle?.close().catch(() => {});
    if (created) await unlink(temp).catch(() => {});
  }
}
