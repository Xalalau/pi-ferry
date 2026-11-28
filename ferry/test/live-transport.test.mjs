import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { ferryOrigin, liveBridgeTransport } from '../live-transport.mjs';
import { localOrigin } from '../local.mjs';

const token = () => 'ferry_int_' + randomBytes(32).toString('base64url');
const failed = { name: 'Error', message: 'Ferry request failed.' };
async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(done => { server.close(done); server.closeAllConnections(); }));
  return server.address().port;
}

test('canonical private connector origins do not expand local/model authority', () => {
  for (const scheme of ['http', 'https']) {
    for (const host of ['127.0.0.1', '127.1.2.3', '[::1]', '10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.9.1']) {
      for (const suffix of ['', ':1', ':65535']) {
        const origin = `${scheme}://${host}${suffix}`;
        assert.equal(ferryOrigin(origin), origin);
      }
    }
  }
  assert.equal(ferryOrigin('http://127.0.0.1:80'), 'http://127.0.0.1');
  assert.equal(ferryOrigin('https://ferry-2.lan:443'), 'https://ferry-2.lan');
  assert.equal(localOrigin('http://127.0.0.1:80'), 'http://127.0.0.1:80');
  for (const s of ['http://127.0.0.1', 'http://[::1]:1', 'http://172.16.1.1:8', 'https://127.0.0.1:8']) {
    assert.throws(() => localOrigin(s));
  }
});

test('reject aliases, non-private literals, plaintext DNS and URL decorations before parsing', () => {
  const bad = [null, undefined, new URL('http://127.0.0.1'), 'https://', 'ftp://127.0.0.1', 'HTTP://127.0.0.1',
    'http://localhost', 'http://ferry.test', 'https://ferry', 'https://metadata.google.internal', 'https://instance-data.ec2.internal',
    'https://ferry.2', 'https://ferry..test', 'https://Ferry.test', 'https://ferry-.test', 'https://-ferry.test',
    'https://ferry.test.', 'https://ferry_t.test', 'https://é.example', 'https://xn--9ca.example', 'https://' + 'a'.repeat(64) + '.test'];
  for (const scheme of ['http', 'https']) {
    for (const host of ['0.0.0.0', '1.1.1.1', '172.15.255.255', '172.32.0.1', '192.169.0.1', '169.254.169.254',
      '100.100.100.200', '[::]', '[fe80::1]', '[fd00:ec2::254]', '[::ffff:127.0.0.1]', '[0:0:0:0:0:0:0:1]',
      '2130706433', '0177.0.0.1', '127.1', '127.0.0.256', '127.0.0.1.', '0x7f.0.0.1', '0x7f000001', '127.0.0.%31',
      'ferry.test@127.0.0.1', 'a:b@127.0.0.1', '@127.0.0.1', '127.0.0.1\\@example.test']) bad.push(`${scheme}://${host}`);
    for (const suffix of ['/', '/api/v1/ai/claim', '/..', '?', '#', ':80?x', ':', ':0', ':65536', ':080', ':01', '\r\n', '\t']) {
      bad.push(`${scheme}://127.0.0.1${suffix}`);
    }
  }
  for (const s of bad) assert.throws(() => liveBridgeTransport(s, token()), { message: 'Invalid Ferry connector origin.' });
});

test('existing fixed JSON claim/result POSTs with the operator token; reject bad input without a request', async t => {
  const seen = [], secret = token();
  const port = await listen(t, http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    seen.push([req.method, req.url, req.headers, JSON.parse(Buffer.concat(chunks))]);
    res.writeHead(req.url.endsWith('/result') ? 201 : 200, { 'Content-Type': 'application/json; charset=utf-8' }).end('{"ok":true}');
  }));
  const origin = `http://127.0.0.1:${port}`;
  for (const invalid of [null, '', 'not-a-token', secret + '\r\n']) {
    assert.throws(() => liveBridgeTransport(origin, invalid), { message: 'Invalid Ferry bridge credential.' });
  }
  t.mock.method(http.globalAgent, 'addRequest', () => { throw Error('unexpected global agent'); });
  const bridge = liveBridgeTransport(origin, secret), signal = new AbortController().signal;
  assert.deepEqual(Object.keys(bridge).sort(), ['attachment', 'attachmentCheck', 'claim', 'progress', 'result']);
  await assert.rejects(bridge.result('é'.repeat(256 * 1024), signal), failed);
  await assert.rejects(bridge.claim({}, AbortSignal.abort(secret)), failed);
  await assert.rejects(bridge.claim({ toJSON() { throw Error(secret); } }, signal), failed);
  for (const route of ['claim', 'result']) {
    const data = { path: '/ignored', text: route };
    assert.deepEqual(await bridge[route](data, signal), { ok: true });
    const [method, path, headers, body] = seen.at(-1);
    assert.equal(method, 'POST'); assert.equal(path, `/api/v1/ai/${route}`); assert.deepEqual(body, data);
    assert.ok(headers.authorization === `Bearer ${secret}`);
    assert.equal(headers.host, `127.0.0.1:${port}`);
    assert.equal(headers['content-type'], 'application/json'); assert.equal(headers.accept, 'application/json');
    assert.equal(headers.cookie, undefined); assert.equal(headers['proxy-authorization'], undefined);
  }
  assert.equal(seen.length, 2);
});

test('never redirect or retry; redact rejected status, type, truncated/invalid JSON and chunked overflow', async t => {
  const routes = [], secret = token();
  const replies = [
    res => res.writeHead(307, { Location: '/elsewhere?' + secret }).end(),
    res => res.writeHead(401, secret).end(secret),
    res => res.writeHead(200, { 'Content-Type': secret }).end('{}'),
    res => res.end('not JSON: ' + secret),
    res => res.end(Buffer.from([34, 0xff, 34])),
    res => { res.write('"'); res.end('a'.repeat(512 * 1024) + '"'); },
    res => { res.writeHead(200, { 'Content-Length': 1000 }); res.end('{}'); },
    res => res.writeHead(101, { Connection: 'Upgrade', Upgrade: 'other' }).end(),
  ];
  const port = await listen(t, http.createServer((req, res) => {
    const reply = replies[routes.length]; routes.push(req.url);
    res.setHeader('Content-Type', 'application/json');
    if (reply) reply(res); else res.end('{}');
  }));
  const bridge = liveBridgeTransport(`http://127.0.0.1:${port}`, secret);
  for (const _ of replies) await assert.rejects(bridge.result({}), err => {
    assert.equal(err.message, failed.message); assert.ok(!err.stack.includes(secret)); assert.equal(err.cause, undefined);
    return true;
  });
  assert.deepEqual(routes, replies.map(() => '/api/v1/ai/result'));
});

test('caller cancellation and total deadline cover a stalled response body', { timeout: 10000 }, async t => {
  const stop = new AbortController();
  let count = 0;
  const port = await listen(t, http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('{');
    if (++count === 1) stop.abort(Error('private reason'));
  }));
  const bridge = liveBridgeTransport(`http://127.0.0.1:${port}`, token());
  await assert.rejects(bridge.claim({}, stop.signal), failed);
  await assert.rejects(bridge.claim({}), failed);
  assert.equal(count, 2);
});

// Public fixture identity only, never deployed. SANs: ferry.test and 127.0.0.1.
const key = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgUeLmQocBCa39imWH
1a7Ok8VtHDlL6liR0bDQ1LfotO+hRANCAAR9foc8Ef7kJghzoW8UlfBnwZ4yQqef
tuVAT4tt0jI2zQFV+TW5PiqOxFNUHpULb2zSrYDNteoc4tWyiUUzXZrT
-----END PRIVATE KEY-----`;
const cert = `-----BEGIN CERTIFICATE-----
MIIBOTCB4KADAgECAgEBMAoGCCqGSM49BAMCMBUxEzARBgNVBAMMCmZlcnJ5LnRl
c3QwIBcNMjAwMTAxMDAwMDAwWhgPMjExOTAxMDEwMDAwMDBaMBUxEzARBgNVBAMM
CmZlcnJ5LnRlc3QwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAR9foc8Ef7kJghz
oW8UlfBnwZ4yQqeftuVAT4tt0jI2zQFV+TW5PiqOxFNUHpULb2zSrYDNteoc4tWy
iUUzXZrTox8wHTAbBgNVHREEFDASggpmZXJyeS50ZXN0hwR/AAABMAoGCCqGSM49
BAMCA0gAMEUCIQC55vMPWL/KtATqlKqI2O9DQOeRzWVuMPzCoEmgLbDbuAIgePyF
fg4tBliufKgFmUIbtaItYOQqYpAcWn3C74LYo4k=
-----END CERTIFICATE-----`;

test('HTTPS requires native chain and name checks and pins each connection to a checked DNS answer', async t => {
  const secret = token(), seen = [];
  const port = await listen(t, https.createServer({ key, cert }, (req, res) => {
    seen.push({ sni: req.socket.servername, bearer: req.headers.authorization === `Bearer ${secret}` });
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
  }));
  const names = [], loopback = { address: '127.0.0.1', family: 4 };
  let records = [loopback];
  t.mock.method(dns, 'lookup', (name, { all }, cb) => {
    assert.equal(all, true); names.push(name); process.nextTick(cb, null, records);
  });
  const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  t.after(() => { if (previous === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous; });
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  const ip = liveBridgeTransport(`https://127.0.0.1:${port}`, secret);
  await assert.rejects(ip.claim({}), failed); // Self-signed; no token crosses the socket.
  const roots = tls.getCACertificates('default'); t.after(() => tls.setDefaultCACertificates(roots));
  tls.setDefaultCACertificates([cert]);
  await assert.rejects(liveBridgeTransport(`https://wrong.test:${port}`, secret).claim({}), failed);
  assert.deepEqual(seen, []);
  assert.deepEqual(await ip.claim({}), {});
  const named = liveBridgeTransport(`https://ferry.test:${port}`, secret);
  assert.deepEqual(await named.claim({}), {});
  // No cached address: refuse even a mixed private/link-local or global DNS answer on the next POST.
  for (const other of ['169.254.169.254', '8.8.8.8', 'fe80::1', '::ffff:127.0.0.1']) {
    records = [loopback, { address: other, family: other.includes(':') ? 6 : 4 }];
    await assert.rejects(named.result({}), failed);
  }
  assert.deepEqual(names, ['wrong.test.', ...Array(5).fill('ferry.test.')]);
  assert.equal(seen.length, 2); assert.deepEqual(seen[1], { sni: 'ferry.test', bearer: true });
});

test('progress: one fenced JSON snapshot per POST; only 200 {"sequence": n} succeeds; no request for a malformed or credential-bearing body', async t => {
  const seen = [], secret = token();
  let reply = (body, res) => res.end(JSON.stringify({ sequence: body.sequence }));
  const port = await listen(t, http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks)); seen.push([req.url, req.headers, body]);
    res.setHeader('Content-Type', 'application/json'); reply(body, res);
  }));
  const bridge = liveBridgeTransport(`http://127.0.0.1:${port}`, secret), signal = new AbortController().signal;
  const fence = { client_id: 'a'.repeat(32), generation: 'b'.repeat(32), id: 'c'.repeat(32), lease: 'opaque-lease' };
  const body = { ...fence, sequence: 1, blocks: [{ type: 'thinking', text: 'plan' }, { type: 'tool', name: 'bash', input: 'ls', status: 'running' }] };
  assert.deepEqual(await bridge.progress(body, signal), { sequence: 1 });
  const [path, headers, sent] = seen[0];
  assert.equal(path, '/api/v1/ai/progress'); assert.deepEqual(sent, body);
  assert.ok(headers.authorization === `Bearer ${secret}`); assert.equal(headers['content-type'], 'application/json');
  assert.equal(headers.accept, 'application/json'); assert.equal(headers['x-ferry-ai-media'], undefined); assert.equal(headers['x-ferry-ai-views'], undefined);
  for (reply of [(_b, res) => res.writeHead(409).end('{"error":"ai_stale"}'), (_b, res) => res.writeHead(201).end('{"sequence":1}'),
    (b, res) => res.end(JSON.stringify({ sequence: b.sequence + 1 })), (_b, res) => res.end('{}'), (_b, res) => res.end('not json'),
    (_b, res) => res.writeHead(400).end('{"error":"credential"}')]) {
    const n = seen.length; await assert.rejects(bridge.progress(body, signal), failed); assert.equal(seen.length, n + 1);
  }
  const n = seen.length;
  for (const bad of [{ ...body, extra: 1 }, { ...fence, blocks: [], sequence: 1 }, { ...fence, sequence: 0, blocks: [] }, { ...fence, sequence: 1.5, blocks: [] },
    { ...fence, sequence: 1, blocks: {} }, { ...fence, sequence: 1, blocks: Array(65).fill({ type: 'text', text: '' }) }, { ...fence, lease: 7, sequence: 1, blocks: [] },
    { ...fence, sequence: 1, blocks: [{ type: 'text', text: 'leak ' + secret }] }, { ...fence, sequence: 1, blocks: [{ type: 'text', text: 'x'.repeat(512 * 1024) }] }, null]) {
    await assert.rejects(bridge.progress(bad, signal), failed);
  }
  await assert.rejects(bridge.progress(body, AbortSignal.abort()), failed);
  assert.equal(seen.length, n, 'refused before any request');
});
