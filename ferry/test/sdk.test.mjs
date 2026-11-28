// Real public SDK under the same isolated bootstrap as connect; no personal state or live providers.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { modelOptions } from '../local.mjs';

const textOf = m => typeof m.content === 'string' ? m.content : m.content.map(b => b.text).join('');
const freshSignal = () => new AbortController().signal;

test('local allowlist is bounded, ordered, and reasoning is an explicit subset', () => {
  const origin = 'http://127.0.0.1:1';
  assert.equal(modelOptions(origin, ['first', 'second'], ['second']).id, 'first');
  for (const args of [[[]], [['a', 'a']], [['a'], ['b']], [['a'], ['a', 'a']], [['bad\n']],
    [Array.from({ length: 17 }, (_, i) => 'm' + i)], [['ferry_int_' + 'x'.repeat(43)]]]) assert.throws(() => modelOptions(origin, ...args));
  assert.throws(() => modelOptions('http://localhost:1', ['a']));
});

test('exclusive AgentSessions, real model selection/usage/thinking, fenced manual checkpoint', { timeout: 30000 }, async t => {
  const scratch = await mkdtemp('/tmp/ferry-sdk-'), priorCwd = process.cwd(), env = { ...process.env };
  const fetch = globalThis.fetch, connect = net.Socket.prototype.connect;
  const restoreEnv = values => { for (const key of Object.keys(process.env)) delete process.env[key]; Object.assign(process.env, values); };
  const calls = [], networkViolations = [], serverErrors = [];
  let summaryMode = 'ok';
  const server = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST'); assert.equal(req.url, '/v1/chat/completions'); assert.equal(req.headers.authorization, undefined);
      let raw = ''; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw); assert.ok(['plain', 'reason'].includes(body.model)); assert.ok(!body.tools?.length);
      const last = textOf(body.messages.at(-1)), summary = /^(<conversation>\n|# Conversation\n)/.test(last);
      calls.push({ body, last, summary });
      if (summary && summaryMode === 'refuse') { res.writeHead(503).end(); return; }
      if (summary && summaryMode === 'redirect') { res.writeHead(307, { Location: '/unexpected' }).end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const chunk = (delta, finish_reason, extra = {}) => 'data: ' + JSON.stringify({ model: summary && summaryMode === 'wrong-model' ? 'not-pinned' : body.model,
        object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }], ...extra }) + '\n\n';
      res.write(chunk({ role: 'assistant', reasoning_content: 'fixture-internal' }, null));
      if ((summary && summaryMode === 'hold') || last === 'hold') return;
      const answer = summary ? (summaryMode === 'empty' ? '' : 'retained-checkpoint') : last === 'split this long answer' ? 'long '.repeat(1850) : 'OK';
      res.end(chunk({ content: answer }, null) + chunk({}, summary && summaryMode === 'partial' ? 'length' : 'stop', last === 'usage not supplied' ? {} : {
        usage: { prompt_tokens: 120, completion_tokens: 8, total_tokens: 128 } }) + 'data: [DONE]\n\n');
    } catch (e) { serverErrors.push(e); res.destroy(); }
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const port = server.address().port, deny = () => { networkViolations.push(1); throw new Error('Forbidden network access.'); };
  globalThis.fetch = async () => deny();
  net.Socket.prototype.connect = function(...args) {
    const opts = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (opts?.host !== '127.0.0.1' || Number(opts.port) !== port) deny();
    return connect.apply(this, args);
  };
  restoreEnv({ HOME: scratch, PI_CODING_AGENT_DIR: scratch, TMPDIR: scratch, PI_OFFLINE: '1', PI_TELEMETRY: '0', AWS_EC2_METADATA_DISABLED: 'true', OTEL_SDK_DISABLED: 'true' });
  process.chdir(scratch);
  let pi;
  try {
    const { createLocalSession } = await import('../session.mjs');
    pi = await createLocalSession(scratch, modelOptions(`http://127.0.0.1:${port}`, ['plain', 'reason'], ['reason']));
    const first = pi.info().id, run = text => pi.run(text, freshSignal());
    const untilCall = async count => {
      const end = Date.now() + 4000;
      while (calls.length < count) { assert.ok(Date.now() < end, 'missing local request'); await delay(5); }
    };
    await t.test('non-model controls are local; contexts stay with the actual session', async () => {
      assert.equal(pi.state(), 'idle'); assert.equal(pi.info().persistent, false); assert.equal(pi.info().totalTokens, null);
      assert.deepEqual(pi.listModels(), ['plain', 'reason']); assert.deepEqual(pi.thinkingLevels(), ['off']);
      await assert.rejects(pi.setThinking('low')); await assert.rejects(pi.setModel('outside')); await assert.rejects(pi.rename('x\nfoo'));
      await assert.rejects(pi.compact(freshSignal()), /Nothing to compact/);
      await pi.rename('First'); await pi.setModel('reason'); await pi.setThinking('medium');
      assert.deepEqual(pi.thinkingLevels(), ['off', 'low', 'medium', 'high']); assert.equal(pi.info().thinking, 'medium');
      assert.equal(calls.length, 0);
      assert.deepEqual(await run('private first-session marker'), { text: 'OK' });
      assert.equal(calls.at(-1).body.model, 'reason'); assert.equal(calls.at(-1).body.reasoning_effort, 'medium');
      assert.equal(pi.info().tokens, 128); assert.equal(pi.info().totalTokens, 128); assert.equal(pi.info().userMessages, 1);
      await pi.setThinking('off'); assert.deepEqual(await run('second owned turn'), { text: 'OK' });
      assert.equal(calls.at(-1).body.reasoning_effort, 'none');
      await pi.createSession(); const second = pi.info().id; assert.notEqual(first, second); assert.equal(pi.info().model, 'plain');
      await pi.rename('Second'); await pi.setArchived(first, true); await pi.disconnect();
      assert.equal(pi.state(), 'detached'); assert.equal(pi.info().id, null);
      await assert.rejects(run('detached refusal')); await assert.rejects(pi.selectSession(first.slice(0, 5))); await assert.rejects(pi.selectSession('/other/session.jsonl'));
      assert.deepEqual(pi.listSessions(), [{ id: first, name: 'First', archived: true }, { id: second, name: 'Second', archived: false }]);
      await pi.selectSession(second); assert.equal(calls.length, 2);
      assert.deepEqual(await run('usage not supplied'), { text: 'OK' }); assert.equal(pi.info().totalTokens, null);
      assert.ok(!JSON.stringify(calls.at(-1).body).includes('private first-session marker'));
      await pi.selectSession(first); assert.equal(pi.info().model, 'reason'); assert.equal(pi.info().thinking, 'off');
      assert.equal(pi.info().assistantMessages, 2); assert.equal(pi.info().name, 'First'); assert.equal(calls.length, 3);
    });
    await t.test('real compaction: only an owned manual operation can summarize, and following context changes', async () => {
      await pi.setThinking('high'); await run('split this long answer');
      let prev = calls.length;
      for (summaryMode of ['refuse', 'redirect', 'wrong-model', 'empty', 'partial']) {
        await assert.rejects(pi.compact(freshSignal()), /not confirmed/); assert.equal(calls.length, ++prev);
      }
      summaryMode = 'hold'; const stop = new AbortController();
      const held = pi.compact(stop.signal); await untilCall(++prev); assert.equal(pi.state(), 'busy');
      for (const op of [() => pi.createSession(), () => pi.rename('Wrong'), () => pi.setThinking('low'), () => pi.compact(freshSignal()), () => run('other')]) await assert.rejects(op());
      stop.abort(); await assert.rejects(held, /interrupted/); assert.equal(calls.length, prev);
      summaryMode = 'ok'; const outcome = await pi.compact(freshSignal());
      assert.ok(outcome.tokensBefore > 0 && outcome.estimatedTokensAfter > 0); assert.equal(pi.info().tokens, null);
      const summaries = calls.slice(prev); assert.equal(summaries.length, 2, 'SDK splits history and current turn prefix');
      assert.ok(summaries.every(c => c.summary && c.body.model === 'reason' && c.body.reasoning_effort === 'high'));
      assert.ok(summaries[0].last.includes('private first-session marker'));
      prev = calls.length; await assert.rejects(pi.compact(freshSignal()), /Nothing to compact/); assert.equal(calls.length, prev);
      assert.deepEqual(await run('after checkpoint'), { text: 'OK' });
      const actual = JSON.stringify(calls.at(-1).body.messages);
      assert.ok(actual.includes('retained-checkpoint')); assert.ok(!actual.includes('private first-session marker'));
      assert.equal(pi.info().tokens, 128); assert.equal(calls.length, prev + 1);
    });
    await t.test('busy prompt cannot be retargeted; stale abort cannot cancel another session', async () => {
      const prev = calls.length, stop = new AbortController(); const held = pi.run('hold', stop.signal);
      await untilCall(prev + 1);
      for (const op of [() => pi.disconnect(), () => pi.selectSession(first), () => pi.setModel('plain'), () => pi.compact(freshSignal())]) await assert.rejects(op());
      stop.abort(); assert.equal((await held).interrupted, true); assert.equal(calls.length, prev + 1);
      await pi.selectSession(pi.listSessions()[1].id); assert.deepEqual(await run('another session'), { text: 'OK' });
      assert.ok(!JSON.stringify(calls.at(-1).body).includes('retained-checkpoint'));
      pi.close(); assert.equal(pi.state(), 'unavailable'); await assert.rejects(pi.createSession());
      assert.equal((await readdir(scratch, { recursive: true })).filter(f => f.endsWith('.jsonl')).length, 0);
    });
    await t.test('provider gate fails closed on unowned, stale, misrouted or repeated SDK calls before any POST', async () => {
      const { localProvider } = await import('../sdk-provider.mjs');
      const gate = await localProvider(scratch, modelOptions(`http://127.0.0.1:${port}`, ['plain', 'reason']));
      const [model, other] = gate.models, prev = calls.length, signal = freshSignal();
      const session = { model, thinkingLevel: 'off', sessionId: first, isStreaming: true, isCompacting: false };
      const base = { kind: 'prompt', session, model: model.id, routes: new Set(), signal, current: () => true, text: 'allowed', sent: 0 };
      const post = (opts, m = model, text = 'allowed') => gate.runtime.completeSimple(m,
        { systemPrompt: 'fixture', messages: [{ role: 'user', content: text, timestamp: 0 }] }, { sessionId: first, signal, ...opts });
      const denied = async result => { assert.equal((await result).stopReason, 'error'); assert.equal(calls.length, prev); };
      await denied(post()); // Valid model and routing ID but no owned dispatch.
      await denied(gate.run({ ...base, current: () => false }, () => post()));
      await denied(gate.run(base, () => post({ sessionId: 'another' })));
      await denied(gate.run(base, () => post({}, other)));
      await denied(gate.run(base, () => post({}, model, 'different user turn')));
      session.isStreaming = false; session.isCompacting = true;
      const compact = { ...base, kind: 'compact' }, routing = '019ef0ab-0001-7000-8000-000000000001';
      await denied(gate.run(compact, () => post({ cacheRetention: 'none' }))); // Transcript ID is not summary authority.
      await denied(gate.run(compact, () => post({ sessionId: routing, cacheRetention: 'long' })));
      await denied(gate.run({ ...compact, sdkSignal: freshSignal() }, () => post({ sessionId: routing, cacheRetention: 'none' })));
      await denied(gate.run({ ...compact, signal: AbortSignal.abort() }, () => post({ sessionId: routing, cacheRetention: 'none' })));
      for (const routes of [new Set([routing]), new Set(['one', 'two'])]) {
        await denied(gate.run({ ...compact, routes }, () => post({ sessionId: routing, cacheRetention: 'none' })));
      }
      // A delayed provider task inherited scope, but its operation lease expired.
      let current = true; const delayed = gate.run({ ...compact, current: () => current }, async () => {
        await delay(2); return post({ cacheRetention: 'none', sessionId: routing });
      }); current = false; await denied(delayed);
    });
    assert.deepEqual(serverErrors, []); assert.deepEqual(networkViolations, []);
  } finally {
    pi?.close(); globalThis.fetch = fetch; net.Socket.prototype.connect = connect; restoreEnv(env); process.chdir(priorCwd);
    server.closeAllConnections(); await new Promise(ok => server.close(ok)); await rm(scratch, { recursive: true, force: true });
  }
});
