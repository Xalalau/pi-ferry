// Opt-in Pi Web connector only; never a model destination. Zones: Ferry transport.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIPv4 } from 'node:net';
import { Readable } from 'node:stream';
import { maxFile, mediaCheck as check, mediaId, multipart } from './media.mjs';
import { boundedResponse, credentialLike } from './local.mjs';

function privateAddress(host) {
  if (host === '::1') return true;
  if (!isIPv4(host)) return false; // Canonical dotted decimal only; no v4-mapped IPv6.
  const [a, b] = host.split('.').map(Number);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function dnsName(host) {
  const labels = host.split('.');
  return labels.length >= 2 && /^[a-z]/.test(labels.at(-1)) && labels.every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label) && !label.startsWith('xn--') &&
    label !== 'metadata' && label !== 'instance-data');
}

export function ferryOrigin(value) {
  // Validate the spelling BEFORE a URL parser can erase credentials, slashes,
  // alternate IP spellings, whitespace or an empty query/fragment.
  const m = typeof value === 'string' && value.length <= 267 &&
    /^(https?):\/\/(\[::1\]|[a-z0-9.-]{1,253})(?::([1-9][0-9]{0,4}))?$/.exec(value);
  if (!m || m[0] !== value || Number(m[3]) > 65535 || !(m[2] === '[::1]' || privateAddress(m[2]) ||
      (m[1] === 'https' && dnsName(m[2])))) throw Error('Invalid Ferry connector origin.');
  return new URL(value).origin; // Drop an explicit default port; no other normalization admitted.
}

// Resolve the absolute name exactly once per socket. Return a checked address
// directly to net.connect, keeping the DNS name for Host, SNI and TLS verification.
function privateLookup(host, _options, done) {
  dns.lookup(`${host}.`, { all: true }, (error, records) => {
    if (error || !records.length || records.some(r => !privateAddress(r.address))) {
      done(Error('Ferry destination refused.'));
    } else {
      done(null, records[0].address, records[0].family);
    }
  });
}

const limit = 512 * 1024;
const scoped = (data, fields) => data && Object.keys(data).length === fields.length && fields.every(k => Object.hasOwn(data,k) && mediaId(data[k]));
const leaseFields = ['client_id','generation','id','lease'];
// Transient progress snapshot: exactly the claim fence, a sequence and at most 64 blocks.
const progressFields = [...leaseFields, 'sequence', 'blocks'];
const progressBody = data => data && typeof data === 'object' && Object.keys(data).length === progressFields.length &&
  progressFields.every((k, i) => Object.keys(data)[i] === k) && leaseFields.every(k => typeof data[k] === 'string') &&
  Number.isSafeInteger(data.sequence) && data.sequence >= 1 && Array.isArray(data.blocks) && data.blocks.length <= 64;
export function liveBridgeTransport(origin, token) {
  const target = ferryOrigin(origin);
  if (typeof token !== 'string' || token.length !== 53 || !credentialLike(token)) throw Error('Invalid Ferry bridge credential.');
  const client = target.startsWith('https://') ? https : http;
  // Do not inherit the Web host's global agents, proxy policy or TLS session cache.
  const agent = new client.Agent({ keepAlive: false, maxCachedSessions: 0, proxyEnv: {} });
  const send = async (path, data, signal, { files, size, offer, admission, progress } = {}) => {
    let req, stream, answered = false;
    try {
      const binary = size !== undefined;
      const deadline = AbortSignal.timeout(binary || files ? 60000 : 5000);
      const live = signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
      live.throwIfAborted();
      if (binary) check(Number.isSafeInteger(size) && size >= 0 && size <= maxFile &&
        scoped(data,[...leaseFields,'file_id']));
      if (admission) check(scoped(data,leaseFields));
      if (progress) check(progressBody(data));
      const body = files ? multipart(data, files) : JSON.stringify(data);
      if (!files && Buffer.byteLength(body) > limit) throw Error();
      if (progress) check(!credentialLike(body)); // Ferry refuses it anyway; never put it on the wire.
      req = client.request(target + path, { agent, method: 'POST', signal: live,
        lookup: privateLookup, autoSelectFamily: false, rejectUnauthorized: true, maxHeaderSize: 16 * 1024,
        headers: { 'Content-Type': files ? body.type : 'application/json', Accept: binary ? 'application/octet-stream' : 'application/json',
          ...(path === '/api/v1/ai/claim' && data?.controls_version === 2 && { 'X-Ferry-AI-Views': '1' }),
          ...(offer && { 'X-Ferry-AI-Media': '1' }), ...(files && { 'Content-Length': body.size }), Authorization: `Bearer ${token}` } });
      const res = await new Promise((ok, fail) => {
        req.on('error', fail);
        req.once('response', res => { answered = true; ok(res); });
        req.once('close', () => fail(Error())); // Includes an unsolicited protocol upgrade (no response event).
        if (files) { stream = Readable.fromWeb(body.stream()); stream.once('error', e => req.destroy(e)); stream.pipe(req); }
        else req.end(body);
      });
      if (binary) {
        check(res.statusCode === 200 && res.headers['content-type']?.split(';')[0].trim() === 'application/octet-stream' && !res.headers['content-encoding'] &&
          (res.headers['content-length'] === undefined || res.headers['content-length'] === String(size)));
        const bytes = Buffer.alloc(size); let at = 0;
        for await (const chunk of res) { check(at + chunk.length <= size); chunk.copy(bytes,at); at += chunk.length; }
        check(at === size && res.complete); return bytes;
      }
      if (files || admission || progress) check(res.statusCode === 200);
      if (admission) check(!res.headers['content-encoding']);
      const bytes = await boundedResponse(res, 'application/json', admission ? 256 : limit);
      const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (admission) {
        // Only the exact positive envelope; also reject duplicate/conflicting keys.
        check(res.complete && /^[ \t\r\n]*\{[ \t\r\n]*"authorized"[ \t\r\n]*:[ \t\r\n]*true[ \t\r\n]*\}[ \t\r\n]*$/.test(json) && JSON.parse(json).authorized === true);
        return true;
      }
      const reply = JSON.parse(json);
      // A 200 {"sequence": n} for exactly this snapshot; 409 ai_stale and the rest fail.
      if (progress) check(res.complete && reply && typeof reply === 'object' && reply.sequence === data.sequence);
      return reply;
    } catch {
      // Parser, DNS, TLS, socket and abort errors can all carry operator/server data.
      // Only one bit leaves: whether Ferry answered (a refusal is never retried).
      throw Object.assign(Error('Ferry request failed.'), { refused: answered });
    } finally { stream?.destroy(); req?.destroy(); }
  };
  return { claim: (data, signal, offer) => send('/api/v1/ai/claim', data, signal, { offer: offer === true && data?.controls_version === 2 }),
    attachment: (data, size, signal) => send('/api/v1/ai/attachment', data, signal, { size: size ?? NaN }),
    attachmentCheck: (scope, signal) => send('/api/v1/ai/attachment/check', scope, signal, { admission:true }),
    result: (data, signal, files) => send('/api/v1/ai/result', data, signal, { files }),
    // Never renews the heartbeat; callers stop after the first failure.
    progress: (data, signal) => send('/api/v1/ai/progress', data, signal, { progress: true }) };
}
