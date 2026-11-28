// Disposable child only. Actual 1.6 AgentSession/agent loop/stock read tool and
// the real Ferry extension hooks; only the Web status facade, the activation
// record and in-process model responses are fixtures.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runLivePiTurn } from '../live-pi-turn.mjs';
import { registerFerryExtension } from '../pi-extension.mjs';
import { stageMedia } from '../media-stage.mjs';
import { createProgressReporter } from '../live-progress.mjs';

const root = process.env.HOME, cwd = process.cwd();
assert.match(root, /^\/tmp\/ferry-live-turn-[A-Za-z0-9]+$/);
assert.equal(cwd, join(root, 'work')); assert.equal(process.env.PI_CODING_AGENT_DIR, join(root, 'agent'));
async function peer(name, file) {
  const dir = join(process.argv[2], '../..', '@earendil-works', name);
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  assert.equal(manifest.version, '1.6.0');
  return import(pathToFileURL(join(dir, file ?? manifest.exports['.'].import)));
}
const sdk = await peer('pi-coding-agent'), ai = await peer('pi-ai');
// The SDK's own inline-factory loader (not re-exported from the package root).
const { loadExtensionFromFactory } = await peer('pi-coding-agent', 'dist/core/extensions/loader.js');
const faux = ai.createFauxCore({ tokensPerSecond: 1500 });
const model = faux.getModel(), settingsManager = sdk.SettingsManager.inMemory({ cacheWarming: 'off',
  retry: { enabled: false }, compaction: { enabled: false } });
// A connected activation that has this wrapper selected, as registerFerryExtension
// reads it from the process host. No transport, token or worker exists here.
let wrapper, publication = 'selected';
const host = { [Symbol.for('pi-ferry/live-pi-web/v1')]: { status: 'connected', media: true, controller: new AbortController(),
  web: { findLive: id => id === wrapper?.sessionId ? wrapper : undefined },
  pi: { publication: w => w && w === wrapper ? publication : 'not shared', isPublished: () => false } } };
const runtime = sdk.createExtensionRuntime();
const ferry = await loadExtensionFromFactory(api => registerFerryExtension(api, undefined, host), cwd, sdk.createEventBus(), runtime);
const attach = ferry.tools.get('ferry_attach').definition;
const extensions = { extensions: [ferry], errors: [], runtime };
const resourceLoader = { getExtensions: () => extensions, getSkills: () => ({ skills: [], diagnostics: [] }),
  getPrompts: () => ({ prompts: [], diagnostics: [] }), getThemes: () => ({ themes: [], diagnostics: [] }),
  getAgentsFiles: () => ({ agentsFiles: [] }), getSystemPrompt: () => 'Fixture.', getSystemPromptSource: () => undefined,
  getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [], extendResources() {}, async reload() {} };
const { session: inner } = await sdk.createAgentSession({ cwd, agentDir: process.env.PI_CODING_AGENT_DIR, model,
  modelRuntime: { streamSimple: faux.streamSimple, getModel: () => model, hasConfiguredAuth: provider => provider === model.provider }, resourceLoader,
  sessionManager: sdk.SessionManager.inMemory(cwd), settingsManager, tools: ['read','ferry_attach'] });
wrapper = { inner, sessionId: inner.sessionId, cwd, sessionFile: inner.sessionManager.getSessionFile(), isChatOnly: () => false,
  hasSuppressedCompletionNotifications: () => false,
  isAlive: () => true, isRunning: () => !inner.isIdle, getDebugSnapshot: () => ({ run: { promptRunning: false, pendingPrompts: 0,
    mutatingCommands: 0, queuedMessages: inner.pendingMessageCount, runningTools: inner.agent.state.pendingToolCalls.size,
    waitingForMcp: false, replacement: null, bashRunning: inner.isBashRunning, compacting: inner.isCompacting, retrying: inner.isRetrying } }) };
const run = (text, signal = new AbortController().signal, progress) => runLivePiTurn(wrapper, text, signal, () => true, undefined, undefined, progress);
const msg = ai.fauxAssistantMessage, text = m => ai.contentText(m.content);
const isContext = m => m.role === 'user' && text(m).startsWith('[Ferry turn context] The message above came from the shared Ferry Agent timeline.');
try {
  writeFileSync('fixture.txt', 'test-tool-receipt');
  // Existing, unrelated conversation, including an identical literal input.
  const literal = '/new', entries = [], events = [];
  faux.setResponses([ctx => { assert.ok(!ctx.messages.some(isContext)); return msg('old-answer'); }]);
  await inner.sendCustomMessage({ customType: 'ferry.input', display: true, details: { nonce: 'old' }, content: literal }, { triggerTurn: true });
  const unsub = inner.subscribe(e => {
    events.push(e.type);
    if (e.type === 'message_end') entries.push(e.message);
  });
  faux.setResponses([ctx => {
    // The hidden context reaches the model as the message right after the input.
    const [input, note] = ctx.messages.slice(-2);
    assert.equal(text(input), literal); assert.ok(isContext(note)); assert.doesNotMatch(text(note), /ferry_output_directory/);
    assert.doesNotMatch(ai.getCurrentSystemPrompt(ctx.messages), /Ferry/);
    return msg([ai.fauxText('intermediate'), ai.fauxToolCall('read', { path: 'fixture.txt' })], { stopReason: 'toolUse' });
  }, ctx => {
    const tool = ctx.messages.at(-1);
    assert.equal(tool.role, 'toolResult'); assert.match(ai.contentText(tool.content), /test-tool-receipt/);
    return msg([ai.fauxThinking('private reasoning'), { ...ai.fauxText('commentary'), textSignature: '{"v":1,"id":"c","phase":"commentary"}' },
      ai.fauxText('Final.<!-- withheld -->')]);
  }]);
  // Live progress from the real event stream: posted snapshots, never part of the result.
  const posted = [], progress = createProgressReporter({ send: async body => { posted.push(structuredClone(body)); return { sequence: body.sequence }; } });
  assert.deepEqual(await run(literal, undefined, progress), { text: 'Final.' });
  assert.ok(posted.length >= 2, 'snapshots while the turn runs'); assert.ok(posted.every((b, i) => b.sequence === i + 1));
  const [said, read, ...rest] = posted.at(-1).blocks;
  assert.deepEqual(said, { type: 'text', text: 'intermediate' });
  assert.deepEqual({ ...read, output: undefined }, { type: 'tool', name: 'read', input: 'fixture.txt', output: undefined, status: 'done' });
  assert.match(read.output, /test-tool-receipt/);
  assert.deepEqual(rest, [{ type: 'thinking', text: 'private reasoning' }, { type: 'text', text: 'commentary' }, { type: 'text', text: 'Final.<!-- withheld -->' }]);
  assert.ok(!JSON.stringify(posted).includes('phase'), 'no signatures');
  // No system patch: the input, then its hidden context, then the model's work.
  assert.deepEqual(entries.map(m => m.role), ['custom', 'custom', 'assistant', 'toolResult', 'assistant']);
  assert.equal(entries[0].customType, 'ferry.input'); assert.notEqual(entries[0].details.nonce, 'old');
  assert.equal(entries[1].customType, 'ferry.context'); assert.equal(entries[1].display, false);
  assert.deepEqual(entries[1].details, { nonce: entries[0].details.nonce });
  const persisted = inner.sessionManager.getBranch().filter(e => e.type === 'custom_message' && e.customType === 'ferry.context');
  assert.equal(persisted.length, 1); assert.equal(persisted[0].content, entries[1].content);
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
  // It lands between the input and our context: detect it, leave Pi to execute normally.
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

  // Prompt-cache stability. After a first turn, neither consecutive Ferry turns
  // nor an ordinary local turn may record a system patch or change what the
  // provider renders at the head of the request (prompt and declared tools).
  inner.setActiveToolsByName(['read', 'ferry_attach']);
  const patches = () => inner.sessionManager.getBranch().filter(e => e.type === 'message' && e.message.role === 'system').length;
  const heads = [], head = ctx => {
    const [first] = ai.collapseSystemMessages({ messages: ctx.messages }).messages;
    assert.equal(first.role, 'system');
    heads.push(JSON.stringify({ prompt: ai.getSystemMessageText(first), tools: ai.getCurrentTools(ctx.messages) }));
    return ai.getCurrentTools(ctx.messages).map(t => t.name);
  };
  const ferryTurn = answer => ctx => {
    assert.deepEqual(head(ctx), ['read', 'ferry_attach']);
    const [input, note] = ctx.messages.slice(-2);
    assert.equal(input.role, 'user'); assert.ok(!isContext(input)); assert.ok(isContext(note));
    return msg(answer);
  };
  faux.setResponses([ferryTurn('warm')]); assert.deepEqual(await run('first turn'), { text: 'warm' });
  const recorded = patches();
  faux.setResponses([ferryTurn('two'), ferryTurn('three')]);
  assert.deepEqual(await run('second turn'), { text: 'two' }); assert.deepEqual(await run('third turn'), { text: 'three' });
  faux.setResponses([ctx => {
    assert.deepEqual(head(ctx), ['read', 'ferry_attach']); assert.equal(text(ctx.messages.at(-1)), 'Ordinary local turn.');
    return msg('local');
  }]);
  await inner.prompt('Ordinary local turn.'); assert.equal(inner.getLastAssistantText(), 'local');
  faux.setResponses([ferryTurn('back')]); assert.deepEqual(await run('Ferry after local'), { text: 'back' });
  assert.equal(patches(), recorded, 'no further system patch');
  assert.equal(heads.length, 5); assert.equal(new Set(heads).size, 1, 'identical rendered system prompt and tool list');
  // The declaration follows publication, not the per-turn grant.
  publication = 'not shared';
  faux.setResponses([ctx => { assert.deepEqual(ai.getCurrentTools(ctx.messages).map(t => t.name), ['read']); return msg('private'); }]);
  await inner.prompt('Unpublished local turn.'); publication = 'selected';

  inner.setActiveToolsByName(['ferry_attach']);
  const image = Buffer.from('89504e470d0a1a0a01020304','hex'), caption = 'SDK image fixture';
  const stage = await stageMedia({attachments:[{id:'e'.repeat(32),name:'image.png',media_type:'image/png',size:image.length}], read:async () => image}, caption,true,true,() => {});
  try {
    const path = join(stage.outputDir,'answer.txt'); writeFileSync(path,'at invocation');
    faux.setResponses([ctx => {
      const [input, note] = ctx.messages.slice(-2), [manifest, picture] = input.content;
      assert.match(manifest.text,/SDK image fixture\n\n\[attachments\]/); assert.deepEqual(picture,{type:'image',data:image.toString('base64'),mimeType:'image/png'});
      assert.ok(isContext(note)); assert.ok(text(note).endsWith('[ferry_output_directory]\n' + JSON.stringify(stage.outputDir)));
      assert.ok(ai.getCurrentTools(ctx.messages).some(t => t.name === 'ferry_attach'));
      return msg([ai.fauxToolCall('ferry_attach',{paths:[path]})],{stopReason:'toolUse'});
    },ctx => {
      const tool = ctx.messages.at(-1); assert.equal(tool.role,'toolResult'); assert.equal(tool.isError,false,ai.contentText(tool.content));
      writeFileSync(path,'later bytes'); return msg('');
    }]);
    const result = await runLivePiTurn(wrapper,caption,new AbortController().signal,() => true,stage);
    assert.equal(result.text,''); assert.equal(result.files.length,1); assert.equal(await result.files[0].blob.text(),'at invocation');
    await assert.rejects(attach.execute('late',{paths:[path]},undefined,undefined,{sessionManager:inner.sessionManager}),/refused/);
  } finally { await stage.close(); }
} finally { inner.dispose(); }
