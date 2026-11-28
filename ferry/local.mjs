// Fixed local HTTP boundaries and operator credential intake. Zones: Ferry transport.
import http from 'node:http';
import { constants as fs } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export const credentialLike = value => /ferry_int_[A-Za-z0-9_-]{43}/.test(value);

export function localOrigin(value) {
  // Match the input, not WHATWG-normalized aliases for addresses, paths or userinfo.
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(value);
  if (!match || Number(match[1]) > 65535 || match[0] !== value) throw new Error('Expected a literal loopback origin with port.');
  return value;
}

export function modelBinding(origin, id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(id) || /\s/.test(id) || credentialLike(id)) throw new Error('Invalid local model ID.');
  return Object.freeze({ origin: localOrigin(origin), id });
}

// Operator assertions, never model discovery. One origin for the entire ordered allowlist.
export function modelOptions(origin, ids, reasoningIds = []) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 16 || new Set(ids).size !== ids.length ||
      !Array.isArray(reasoningIds) || reasoningIds.length > ids.length || new Set(reasoningIds).size !== reasoningIds.length ||
      reasoningIds.some(id => !ids.includes(id))) throw new Error('Invalid local model allowlist.');
  for (const id of ids) modelBinding(origin, id);
  return Object.freeze({ origin, id: ids[0], ids: Object.freeze([...ids]), reasoningIds: Object.freeze([...reasoningIds]) });
}

export async function readBridgeToken(path) {
  let handle;
  try {
    const uid = process.geteuid();
    const refuse = () => { throw new Error('Invalid credential file.'); };
    if (resolve(path) !== path || credentialLike(path) || !fs.O_NOFOLLOW || !fs.O_NONBLOCK) refuse();
    for (let dir = dirname(path); ; dir = dirname(dir)) {
      const stat = await lstat(dir);
      if (!stat.isDirectory() || ![0, uid].includes(stat.uid)) refuse();
      if (dir === dirname(path) && (stat.uid !== uid || stat.mode & 0o077)) refuse();
      if ((stat.mode & 0o022) && !(stat.uid === 0 && (stat.mode & 0o1000))) refuse();
      if (dir === '/') break;
    }
    const check = stat => stat.isFile() && stat.uid === uid && stat.nlink === 1 && [0o400, 0o600].includes(stat.mode & 0o7777) && stat.size <= 64;
    const before = await lstat(path);
    if (!check(before)) refuse();
    handle = await open(path, fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK);
    const stat = await handle.stat();
    if (!check(stat) || before.dev !== stat.dev || before.ino !== stat.ino) refuse();
    const bytes = Buffer.alloc(65);
    const { bytesRead } = await handle.read(bytes);
    const token = bytes.toString('latin1', 0, bytesRead).replace(/\r?\n$/, '');
    if (bytesRead !== stat.size || token.length !== 53 || !credentialLike(token)) refuse();
    return token;
  } catch { throw new Error('Cannot read a private ai_bridge token file.'); }
  finally { await handle?.close(); }
}

// No fetch dispatcher, DNS, proxy, redirects, SDK retries or server-body diagnostics.
// Limit wire bytes even for chunked responses. Buffering model SSE is intentional: final text only.
export async function localPost(origin, path, body, { signal, token, limit, accept = 'application/json' }) {
  if (token ? !['/api/v1/ai/claim', '/api/v1/ai/result'].includes(path) : path !== '/v1/chat/completions') throw new Error('Endpoint path refused.');
  const req = http.request(localOrigin(origin) + path, { method: 'POST', agent: false, signal,
    headers: { 'Content-Type': 'application/json', Accept: accept, ...(token && { Authorization: `Bearer ${token}` }) } });
  try {
    const res = await new Promise((ok, fail) => { req.on('error', fail); req.once('response', ok); req.end(body); });
    return await boundedResponse(res, accept, limit);
  } finally { req.destroy(); }
}

// Shared response plumbing only: this helper cannot choose or open a destination.
export async function boundedResponse(res, accept, limit) {
  if (res.statusCode !== 200 && res.statusCode !== 201) throw new Error(`Local endpoint returned HTTP ${res.statusCode}.`);
  if (res.headers['content-type']?.split(';')[0].trim() !== accept) throw new Error('Unexpected local response type.');
  const chunks = [];
  let size = 0;
  for await (const chunk of res) {
    if ((size += chunk.length) > limit) throw new Error('Local response exceeds limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function bridgeTransport(origin, token) {
  localOrigin(origin);
  const send = async (route, data, signal) => {
    const response = await localPost(origin, `/api/v1/ai/${route}`, JSON.stringify(data), {
      token, signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), limit: 512 * 1024,
    });
    return JSON.parse(response.toString('utf8'));
  };
  return { claim: (data, signal) => send('claim', data, signal), result: (data, signal) => send('result', data, signal) };
}
