// Disposable child only. Actual 1.6 AgentSession/agent loop/stock read tool;
// only the Web status facade and in-process model responses are fixtures.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runLivePiTurn } from '../live-pi-turn.mjs';

const root = process.env.HOME, cwd = process.cwd();
assert.match(root, /^\/tmp\/ferry-live-turn-[A-Za-z0-9]+$/);
assert.equal(cwd, join(root, 'work')); assert.equal(process.env.PI_CODING_AGENT_DIR, join(root, 'agent'));
async function peer(name) {
  const dir = join(process.argv[2], '../..', '@earendil-works', name);
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  assert.equal(manifest.version, '1.6.0');
  return import(pathToFileURL(join(dir, manifest.exports['.'].import)));
}
const sdk = await peer('pi-coding-agent'), ai = await peer('pi-ai');
const faux = ai.createFauxCore({ tokensPerSecond: 1500 });
const model = faux.getModel(), settingsManager = sdk.SettingsManager.inMemory({ cacheWarming: 'off',
  retry: { enabled: false }, compaction: { enabled: false } });
const extensions = { extensions: [], errors: [], runtime: sdk.createExtensionRuntime() };
const resourceLoader = { getExtensions: () => extensions, getSkills: () => ({ skills: [], diagnostics: [] }),
  getPrompts: () => ({ prompts: [], diagnostics: [] }), getThemes: () => ({ themes: [], diagnostics: [] }),
  getAgentsFiles: () => ({ agentsFiles: [] }), getSystemPrompt: () => 'Fixture.', getSystemPromptSource: () => undefined,
  getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [], extendResources() {}, async reload() {} };
const { session: inner } = await sdk.createAgentSession({ cwd, agentDir: process.env.PI_CODING_AGENT_DIR, model,
  modelRuntime: { streamSimple: faux.streamSimple, getModel: () => model }, resourceLoader,
  sessionManager: sdk.SessionManager.inMemory(cwd), settingsManager, tools: ['read'] });
const wrapper = { inner, sessionId: inner.sessionId, isChatOnly: () => false, hasSuppressedCompletionNotifications: () => false,
  isAlive: () => true, isRunning: () => !inner.isIdle, getDebugSnapshot: () => ({ run: { promptRunning: false, pendingPrompts: 0,
    mutatingCommands: 0, queuedMessages: inner.pendingMessageCount, runningTools: inner.agent.state.pendingToolCalls.size,
    waitingForMcp: false, replacement: null, bashRunning: inner.isBashRunning, compacting: inner.isCompacting, retrying: inner.isRetrying } }) };
const run = (text, signal = new AbortController().signal) => runLivePiTurn(wrapper, text, signal, () => true);
const msg = ai.fauxAssistantMessage;
try {
  writeFileSync('fixture.txt', 'test-tool-receipt');
  // Existing, unrelated conversation, including an identical literal input.
  const text = '/new', entries = [], events = [];
  faux.setResponses([msg('old-answer')]); await inner.sendCustomMessage({ customType: 'ferry.input', display: true,
    details: { nonce: 'old' }, content: text }, { triggerTurn: true });
  const unsub = inner.subscribe(e => {
    events.push(e.type);
    if (e.type === 'message_end') entries.push(e.message);
  });
  faux.setResponses([ctx => {
    assert.equal(ai.contentText(ctx.messages.at(-1).content), text);
    return msg([ai.fauxText('intermediate'), ai.fauxToolCall('read', { path: 'fixture.txt' })], { stopReason: 'toolUse' });
  }, ctx => {
    const tool = ctx.messages.at(-1);
    assert.equal(tool.role, 'toolResult'); assert.match(ai.contentText(tool.content), /test-tool-receipt/);
    return msg([ai.fauxThinking('private reasoning'), { ...ai.fauxText('commentary'), textSignature: '{"v":1,"id":"c","phase":"commentary"}' },
      ai.fauxText('Final.<!-- withheld -->')]);
  }]);
  assert.deepEqual(await run(text), { text: 'Final.' });
  assert.deepEqual(entries.map(m => m.role), ['custom', 'assistant', 'toolResult', 'assistant']);
  assert.equal(entries[0].customType, 'ferry.input'); assert.notEqual(entries[0].details.nonce, 'old');
  assert.ok(events.includes('tool_execution_end')); assert.deepEqual(events.slice(-2), ['agent_end', 'agent_settled']);
  unsub();

  // A cooperative stop on the actual core signal, not AgentSession.abort().
  const c = new AbortController();
  const stop = inner.subscribe(e => {
    if (e.type === 'message_start' && e.message.role === 'assistant') queueMicrotask(() => c.abort());
  });
  faux.setResponses([msg('x'.repeat(1000))]);
  assert.equal((await run('interruptible', c.signal)).interrupted, true); stop();

  // nextTurn custom context isn't counted by pendingMessageCount or the core queue.
  // Detect it in the actual message stream; leave Pi to execute normally.
  await inner.sendCustomMessage({ customType: 'other', content: 'extra', display: false }, { deliverAs: 'nextTurn' });
  faux.setResponses([msg('mixed')]); const mixed = await run('question');
  assert.ok(mixed.error && !mixed.interrupted && !mixed.text.includes('mixed')); await inner.waitForIdle();

  // A real steer while the model is in-flight. The SDK may process both
  // requests on the very same agent.signal: signal equality alone isn't ownership.
  const held = Promise.withResolvers(), entered = Promise.withResolvers();
  faux.setResponses([async () => { entered.resolve(); await held.promise; return msg('first'); }, msg('steered answer')]);
  const control = new AbortController(), pending = run('shared run', control.signal);
  await entered.promise;
  const sig = inner.agent.signal;
  assert.equal(await inner.steer('external input'), 'queued'); control.abort();
  const result = await pending; assert.ok(result.error && !result.interrupted); assert.equal(sig.aborted, false);
  held.resolve(); await inner.waitForIdle(); assert.equal(inner.getLastAssistantText(), 'steered answer');
  // Operator's own loadout may also be empty. The adapter must neither refuse
  // nor re-enable tools, even when a status-only session rename arrives.
  inner.setActiveToolsByName([]);
  faux.setResponses([() => { inner.setSessionName('Fixture title'); return msg('Without tools.'); }]);
  assert.deepEqual(await run('no tools selected'), { text: 'Without tools.' });
  assert.deepEqual(inner.getActiveToolNames(), []);
  assert.equal(faux.state.callCount, 8);
} finally { inner.dispose(); }
