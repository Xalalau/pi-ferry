// Opt-in Pi Web connector only; never a model destination. Zones: Ferry transport.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIPv4 } from 'node:net';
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
export function liveBridgeTransport(origin, token) {
  const target = ferryOrigin(origin);
  if (typeof token !== 'string' || token.length !== 53 || !credentialLike(token)) throw Error('Invalid Ferry bridge credential.');
  const client = target.startsWith('https://') ? https : http;
  // Do not inherit the Web host's global agents, proxy policy or TLS session cache.
  const agent = new client.Agent({ keepAlive: false, maxCachedSessions: 0, proxyEnv: {} });
  const send = async (path, data, signal) => {
    let req;
    try {
      const deadline = AbortSignal.timeout(5000);
      const live = signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
      live.throwIfAborted();
      const body = JSON.stringify(data);
      if (Buffer.byteLength(body) > limit) throw Error();
      req = client.request(target + path, { agent, method: 'POST', signal: live,
        lookup: privateLookup, autoSelectFamily: false, rejectUnauthorized: true, maxHeaderSize: 16 * 1024,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` } });
      const res = await new Promise((ok, fail) => {
        req.on('error', fail);
        req.once('response', ok);
        req.once('close', () => fail(Error())); // Includes an unsolicited protocol upgrade (no response event).
        req.end(body);
      });
      const bytes = await boundedResponse(res, 'application/json', limit);
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      // Parser, DNS, TLS, socket and abort errors can all carry operator/server data.
      throw Error('Ferry request failed.');
    } finally { req?.destroy(); }
  };
  return { claim: (data, signal) => send('/api/v1/ai/claim', data, signal),
    result: (data, signal) => send('/api/v1/ai/result', data, signal) };
}
