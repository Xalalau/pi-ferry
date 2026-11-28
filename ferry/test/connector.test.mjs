import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, chmod, symlink, link, unlink, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { bridgeTransport, localOrigin, modelBinding, readBridgeToken } from '../local.mjs';
import { commandName, finalReply } from '../views.mjs';
import { runWorker } from '../worker.mjs';
import { firstAnswer, startModel, textOf } from './model-fixture.mjs';

const id = () => randomBytes(16).toString('hex');
const token = () => 'ferry_int_' + randomBytes(32).toString('base64url');
const message = text => ({ role: 'assistant', stopReason: 'stop', content: [{ type: 'thinking', thinking: 'secret' }, { type: 'text', text }] });

test('explicit origins and operator-only regular credential', async t => {
  for (const bad of ['http://localhost:1111', 'http://example.test:1111', 'http://127.0.0.1:1/', 'http://user@127.0.0.1:1',
    'http://127.1:10', 'http://2130706433:8', 'http://127.0.0.1:8?secret', 'http://127.0.0.1:8#x', 'http://127.0.0.1:65536', undefined]) {
    assert.throws(() => modelBinding(bad, 'fixture'));
  }
  assert.throws(() => modelBinding('http://127.0.0.1:8', undefined));
  assert.equal(localOrigin('http://127.0.0.1:8'), 'http://127.0.0.1:8');
  const root = await mkdtemp('/tmp/ferry-auth-test-'); t.after(() => rm(root, { recursive: true, force: true }));
  const path = root + '/token', secret = token();
  await writeFile(path, secret + '\n', { mode: 0o600 }); assert.ok(await readBridgeToken(path) === secret);
  await chmod(path, 0o644); await assert.rejects(readBridgeToken(path)); await chmod(path, 0o400);
  await symlink(path, root + '/alias'); await assert.rejects(readBridgeToken(root + '/alias'));
  await link(path, root + '/copy'); await assert.rejects(readBridgeToken(path)); await unlink(root + '/copy');
  await chmod(root, 0o755); await assert.rejects(readBridgeToken(path));
});

test('fork command/markup and final-only text projection', () => {
  assert.equal(commandName(' /StAtUs '), 'status');
  assert.equal(commandName('/model'), 'model');
  for (const bad of ['/stop@bot', '/stop arg', '/', 'hello']) assert.equal(commandName(bad), undefined);
  const reply = finalReply(message(firstAnswer));
  assert.deepEqual(reply, { text: 'Done.', inline_keyboard: [[{ text: 'Details', prompt: 'Show details' }, { text: 'Shorter', prompt: 'Make it shorter' }]] });
  assert.deepEqual(finalReply(message('Answer.\n```telegram_button\n{More|Explain}\n```')), { text: 'Answer.', inline_keyboard: [[{ text: 'More', prompt: 'Explain' }]] });
  assert.equal(finalReply(message('é'.repeat(32769))).error, true);
  assert.equal(finalReply({ ...message('private'), role: 'user' }).error, true);
  assert.equal(finalReply({ ...message('partial'), stopReason: 'error' }).error, true);
  assert.equal(finalReply(message('Answer.<!-- internal -->')).text, 'Answer.');
  // Explicit reasoning markup is removed; a leaked closing tag keeps only what follows it.
  assert.deepEqual(finalReply(message('<think>internal</think>Public')), { text: 'Public' });
  assert.deepEqual(finalReply(message('Draft answer…\nQuer que eu veja mais?\n</think>\n\nFinal **answer**.')), { text: 'Final **answer**.' });
  assert.deepEqual(finalReply(message('<thinking a="1">x</thinking>One</think>Two')), { text: 'Two' });
  for (const leaked of ['<think>never closed', 'only reasoning</think>', '<think>x</think>', 'Answer <reasoning> left open'])
    assert.equal(finalReply(message(leaked)).error, true, leaked);
  assert.equal(finalReply(message('Not publishable: ' + token())).error, true);
  assert.equal(finalReply(message('<!-- telegram_confirm {"question":"Approve?"} -->')).inline_keyboard, undefined);
});

// A real standalone process uses the normal SDK and local-provider gate; the only model is an HTTP fixture.
test('SDK + mock Ferry: menu without inference, final, one follow-up, busy controls, local provider failures and lost ACK', { timeout: 45000 }, async t => {
  const model = await startModel(); t.after(() => model.close());
  const root = await mkdtemp('/tmp/ferry-sdk-test-'); t.after(() => rm(root, { recursive: true, force: true }));
  const secret = token(), path = root + '/grant'; await writeFile(path, secret + '\n', { mode: 0o600 });
  await writeFile(root + '/AGENTS.md', 'unrelated-context-fixture'); // Not discovered by this worker.
  const generation = id(), pending = [], claims = [], results = [], errors = [];
  let client, loseAck = false;
  const enqueue = (kind, text) => { const job = { kind, text, id: id(), lease: id() }; pending.push(job); return job; };
  const server = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST'); assert.ok(req.headers.authorization === 'Bearer ' + secret); assert.ok(!req.url.includes(secret));
      let raw = ''; for await (const chunk of req) raw += chunk;
      const data = JSON.parse(raw); assert.match(data.client_id, /^[0-9a-f]{32}$/); client ??= data.client_id; assert.equal(data.client_id, client);
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/v1/ai/claim') {
        claims.push(data); const index = pending.findIndex(job => !data.busy || job.kind === 'command');
        const job = index !== -1 ? pending.splice(index, 1)[0] : null;
        res.end(JSON.stringify({ job, generation, queue_count: pending.length, ...(job?.text === '/stop' && { cleared_count: 3 }) }));
      } else {
        assert.equal(req.url, '/api/v1/ai/result'); assert.equal(data.generation, generation); results.push(data);
        if (loseAck) res.destroy(); else res.end(JSON.stringify({ message_id: id() }));
      }
    } catch (e) { errors.push(e); res.writeHead(400).end(); }
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok)); t.after(() => new Promise(ok => server.close(ok)));
  const cli = fileURLToPath(new URL('../connect.mjs', import.meta.url));
  const child = spawn(process.execPath, [cli, '--ferry-origin', `http://127.0.0.1:${server.address().port}`,
    '--model-origin', model.origin, '--model-id', 'fixture', '--token-file', path], { cwd: root,
    env: { HOME: root, PI_CODING_AGENT_DIR: root, HTTP_PROXY: 'http://127.0.0.1:1', OPENAI_API_KEY: 'unused-fixture-key' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; child.stdout.on('data', x => { output += x; }); child.stderr.on('data', x => { output += x; });
  const exit = new Promise(ok => child.once('exit', ok)); t.after(() => { child.kill('SIGTERM'); return exit; });
  const until = async fn => {
    const end = Date.now() + 12000;
    while (!fn()) { if (errors.length) throw errors[0]; assert.equal(child.exitCode, null, 'worker stopped early'); assert.ok(Date.now() < end, 'checkpoint timed out'); await delay(20); }
  };
  const result = async job => { await until(() => results.some(r => r.id === job.id)); const r = results.find(r => r.id === job.id); assert.equal(r.lease, job.lease); return r; };
  const status = await result(enqueue('command', '/status')); assert.match(status.text, /idle/); assert.equal(model.calls.length, 0);
  const queueCell = status.inline_keyboard.flat().find(b => /Queue/.test(b.text));
  assert.equal(queueCell.command, '/queue'); assert.ok(!Object.hasOwn(queueCell,'prompt'));
  const menu = await result(enqueue('command', queueCell.command)); assert.match(menu.text, /Waiting turns/i);
  assert.match((await result(enqueue('command','/help'))).text, /\/sessions/); assert.equal(model.calls.length, 0);
  const answer = await result(enqueue('prompt', '/unknown-literal')); assert.equal(answer.text, 'Done.');
  assert.equal(answer.inline_keyboard[0][1].text, 'Shorter'); assert.equal(textOf(model.calls[0].messages.at(-1)), '/unknown-literal');
  const short = await result(enqueue('action', answer.inline_keyboard[0][1].prompt)); assert.equal(short.text, 'Short answer.');
  assert.ok(model.calls[1].messages.some(m => m.role === 'user' && textOf(m) === '/unknown-literal'));
  // Even command-looking resolved button text is just a normal user turn, never abort authority.
  assert.equal((await result(enqueue('action', '/stop'))).error, true, 'an unoffered action cannot run');
  const mimic = await result(enqueue('prompt', 'fixture:offer-stop-string'));
  const offered = mimic.inline_keyboard.flat()[0]; assert.ok(!Object.hasOwn(offered,'command'));
  assert.equal((await result(enqueue('action', offered.prompt))).text, 'Done.');
  assert.equal(textOf(model.calls.at(-1).messages.at(-1)), '/stop'); assert.equal(model.calls.length, 4);
  for (const name of ['abort', 'stop']) {
    const prev = model.calls.length, hold = enqueue('prompt', 'fixture:hold'); await until(() => model.calls.length === prev + 1);
    assert.match((await result(enqueue('command', '/status'))).text, /busy/);
    assert.match((await result(enqueue('command', '/queue'))).text, /Waiting turns/);
    const stop = await result(enqueue('command', '/' + name)); assert.match(stop.text, /Local turn interrupted/);
    if (name === 'stop') assert.match(stop.text, /Cleared waiting turns: 3/);
    assert.equal((await result(hold)).error, true); assert.equal(model.calls.length, prev + 1);
  }
  assert.ok(claims.some(c => c.busy));
  for (const text of ['fixture:redirect', 'fixture:unavailable']) {
    const count = model.calls.length; assert.equal((await result(enqueue('prompt', text))).error, true); assert.equal(model.calls.length, count + 1);
  }
  const count = model.calls.length; loseAck = true; enqueue('prompt', 'ambiguous'); assert.equal(await exit, 1);
  assert.equal(model.calls.length, count + 1); assert.ok(!JSON.stringify(results).includes('fixture-hidden-reasoning'));
  for (const privateText of [secret, path, 'fixture-hidden-reasoning', '/unknown-literal']) assert.ok(!output.includes(privateText));
  for (const input of model.calls) {
    assert.ok(!input.tools?.length && !JSON.stringify(input).includes('unrelated-context-fixture') && !JSON.stringify(input).includes(secret));
  }
  assert.deepEqual(errors, []);
});

test('a redirect cannot forward the bridge credential, even to another path on loopback', async t => {
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    if (req.url === '/api/v1/ai/claim') res.writeHead(307, { Location: '/forbidden' }).end();
    else res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok)); t.after(() => new Promise(ok => server.close(ok)));
  const bridge = bridgeTransport(`http://127.0.0.1:${server.address().port}`, token());
  await assert.rejects(bridge.claim({ client_id: id(), busy: false }, new AbortController().signal), /HTTP 307/);
  assert.equal(requests, 1);
});

test('generation change while busy cancels that run and fences a late final', async () => {
  let claims = 0, cancelled = 0, publications = 0;
  await assert.rejects(runWorker({ interval: 1, signal: new AbortController().signal, transport: {
    async claim({ busy }) { assert.equal(busy, claims === 1); return claims++ === 0 ?
      { job: { id: id(), lease: id(), kind: 'prompt', text: 'hold' }, queue_count: 0, generation: 'before' } :
      { job: null, queue_count: 0, generation: 'after' }; },
    async result() { publications++; },
  }, pi: {
    state: () => 'idle', async run(text, signal) { await new Promise(ok => signal.addEventListener('abort', ok, { once: true })); cancelled++; return { text: 'late' }; },
  } }), /changed binding/);
  assert.equal(cancelled, 1); assert.equal(publications, 0);
});

test('a control without a captured turn has no cancellation authority', async () => {
  const stop = new AbortController();
  let receipt;
  await runWorker({ interval: 1, signal: stop.signal, transport: {
    claim: async () => ({ job: { id: id(), lease: id(), kind: 'command', text: '/abort' }, generation: 'binding', queue_count: 2 }),
    async result(data) { receipt = data; stop.abort(); return { message_id: id() }; },
  }, pi: { state: () => 'busy', run: assert.fail, abort: assert.fail } });
  assert.match(receipt.text, /No active local turn/);
});

test('a duplicate claim or binding change is terminal; no replay and no publish into replacement generation', async () => {
  for (const fault of ['duplicate', 'generation']) {
    let count = 0, submits = 0;
    const job = { id: id(), lease: id(), kind: 'prompt', text: 'test' };
    const transport = { claim: async () => ({ generation: count++ && fault === 'generation' ? 'next' : 'first', queue_count: 0, job }), result: async () => ({ message_id: id() }) };
    await assert.rejects(runWorker({ interval: 1, signal: new AbortController().signal, transport, pi: {
      state: () => 'idle', run: async () => { submits++; return { text: 'one' }; },
    } })); assert.equal(submits, 1);
  }
});
