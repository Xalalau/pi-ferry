import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runLivePiTurn, liveOutputGrant, recordLiveContext } from '../live-pi-turn.mjs';
import { createProgressReporter } from '../live-progress.mjs';

// Only run the SDK in a child with a fresh HOME, cwd, agent dir, no inherited
// credentials and a closed in-process model. Repo dependencies are SDK 1.0,
// NOT the 1.6 SDK embedded in the pinned normal Web factory.
const pkg = process.env.FERRY_TEST_WEB_PACKAGE ?? '/opt/pi-web/node_modules/@agegr/pi-web';
test('pinned Web SDK 1.6: literal/media inputs, real read and artifact tools, steer, nextTurn and stop', {
  skip: !process.env.FERRY_TEST_WEB_PACKAGE && !existsSync(pkg) && 'set FERRY_TEST_WEB_PACKAGE for SDK 1.6',
}, async t => {
  const root = await mkdtemp('/tmp/ferry-live-turn-'), cwd = join(root, 'work'), agentDir = join(root, 'agent');
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(cwd); await mkdir(agentDir);
  await promisify(execFile)(process.execPath, [fileURLToPath(new URL('live-pi-turn-fixture.mjs', import.meta.url)), pkg], {
    timeout: 15000, cwd, env: { HOME: root, TMPDIR: root, PATH: '', PI_CODING_AGENT_DIR: agentDir,
      PI_OFFLINE: '1', PI_TELEMETRY: '0', OTEL_SDK_DISABLED: 'true', AWS_EC2_METADATA_DISABLED: 'true' },
  });
});

const answer = (text = 'visible', stopReason = 'stop') => ({ role: 'assistant', stopReason, content: [{ type: 'text', text }] });
const rejected = reply => { assert.equal(reply.error, true); assert.notEqual(reply.interrupted, true); assert.doesNotMatch(reply.text, /private|visible/); };
function fixture() {
  let listener, sent, owner, current = true, queued = false, historyRead = false, dispatchCount = 0, aborts = 0;
  const dispatch = Promise.withResolvers(), stop = new AbortController(), entries = new Map(), observed = [];
  const run = { promptRunning: false, pendingPrompts: 0, mutatingCommands: 0, replacement: null, waitingForMcp: false,
    queuedMessages: 0, runningTools: 0, bashRunning: false, compacting: false, retrying: false };
  const agent = { get signal() { return owner?.signal; }, abort() { aborts++; owner.abort(); }, hasQueuedMessages: () => queued };
  const sm = { getLeafId: () => entries.size || 'base', getLeafEntry: () => entries.get(entries.size), getEntry(id) {
    if (id === 'base') historyRead = true; return entries.get(id);
  } };
  const inner = { agent, sessionManager: sm, sessionId: 'shared', model: { id: 'fixture', provider: 'fixture' }, thinkingLevel: 'off',
    pendingMessageCount: 0, hasPendingBashMessages: false, isIdle: true,
    get messages() { historyRead = true; throw Error('No transcript reads'); },
    subscribe(fn) { listener = fn; return () => { listener = undefined; }; },
    sendCustomMessage(input, opts) {
      assert.ok(listener); assert.deepEqual(opts, { triggerTurn: true }); dispatchCount++;
      sent = { ...input, role: 'custom' }; inner.isIdle = false; return dispatch.promise;
    } };
  const w = { inner, sessionId: inner.sessionId, isChatOnly: () => false, hasSuppressedCompletionNotifications: () => false,
    isAlive: () => true, isRunning: () => !inner.isIdle, getDebugSnapshot: () => ({ run }) };
  function emit(type, fields) { listener?.({ type, ...fields }); }
  function append(entry) { const e = { ...entry, parentId: sm.getLeafId(), id: entries.size + 1 }; entries.set(e.id, e); return e; }
  function message(message, entry = message.role === 'custom' ? { type: 'custom_message', ...message } : { type: 'message', message }) {
    emit('message_start', { message }); emit('message_end', { message }); observed.push(message);
    append(entry);
  }
  function start() { owner = new AbortController(); emit('agent_start'); emit('turn_start'); }
  function source() { message(sent); }
  function end(m = answer(), messages = observed, willRetry = false, beforeSettle) {
    message(m); emit('turn_end', { message: m, toolResults: [] }); emit('agent_end', { messages, willRetry });
    owner = undefined; beforeSettle?.(); inner.isIdle = true; emit('agent_settled', { aborted: false }); dispatch.resolve();
  }
  // Pi's automatic threshold compaction: minutes of summarization, then a compaction entry.
  function compact(fields = {}) {
    run.compacting = true; emit('compaction_start', { reason: 'threshold' });
    const result = fields.aborted ? undefined : { summary: 'summary' };
    if (result) append({ type: 'compaction', summary: 'summary' });
    run.compacting = false; emit('compaction_end', { reason: 'threshold', result, aborted: false, willRetry: false, ...fields });
  }
  // An assistant message streamed as Pi does: start, updates, then the final object.
  function streamed(final, partials) {
    emit('message_start', { message: { ...final, content: [] } });
    for (const content of partials) emit('message_update', { message: { ...final, content } });
    emit('message_end', { message: final }); observed.push(final); append({ type: 'message', message: final });
  }
  return { w, inner, run, stop, streamed, send: (text = '/literal',media,progress) => runLivePiTurn(w, text, stop.signal, () => current,media,undefined,progress), dispatch, emit,
    append, message, start, source, end, compact, get sent() { return sent; }, get signal() { return agent.signal; },
    stale: () => { current = false; }, replaceSignal: () => { owner = new AbortController(); }, queue: () => { queued = true; },
    assertDone(count = 1, cancelled = 0) { assert.equal(dispatchCount, count); assert.equal(aborts, cancelled);
      assert.equal(historyRead, false); assert.equal(listener, undefined); } };
}

test('accepts only fresh live input; loadout patch and context-inert metadata are not prompts', async () => {
  const nonces = new Set();
  for (let i = 0; i < 2; i++) {
    const f = fixture(), result = f.send();
    assert.equal(f.sent.content, '/literal'); assert.equal(f.sent.display, true); assert.equal(f.sent.customType, 'ferry.input');
    assert.equal(typeof f.sent.details.nonce, 'string'); nonces.add(f.sent.details.nonce);
    if (i) { f.append({ type: 'model_change', provider: 'fixture', modelId: 'fixture' }); f.append({ type: 'thinking_level_change', thinkingLevel: 'off' }); }
    f.start(); f.message({ role: 'system', content: '', sections: { tools: 'declarations' } }); f.source();
    f.append({ type: 'session_info' }); f.emit('session_info_changed', { name: 'private name' });
    for (const type of ['custom', 'usage']) f.emit('entry_appended', { entry: f.append({ type }) });
    f.end(answer('visible<!--private-->'));
    assert.deepEqual(await result, { text: 'visible' }); f.assertDone();
  }
  assert.equal(nonces.size, 2);
});

test('refuses stale, malformed, pre-stopped, busy or queued admission without dispatch', async () => {
  for (const setup of [f => f.stale(), f => f.stop.abort(), f => f.queue(), f => { f.inner.isIdle = false; },
    f => { f.run.promptRunning = true; }, f => { f.run.replacement = {}; }, f => { f.run.runningTools = 1; },
    f => { f.run.mutatingCommands = 1; }, f => { f.w.isChatOnly = () => true; }]) {
    const f = fixture(); setup(f); rejected(await f.send()); f.assertDone(0);
  }
  for (const text of ['', '\udfff', 'é'.repeat(32769), 'ferry_int_' + 'x'.repeat(43)]) {
    const f = fixture(); rejected(await f.send(text)); f.assertDone(0);
  }
});

test('foreign source/queue/retry/recovery/events cannot lend an answer or abort authority', async () => {
  for (const inject of [f => f.message({ role: 'user', content: '/literal' }), f => f.message({ ...f.sent, details: { nonce: 'other' } }),
    f => f.source(), f => f.emit('agent_start'), f => f.emit('queue_update', { steering: ['private'], followUp: [] }),
    f => f.emit('auto_retry_start'), f => f.emit('compaction_start'), f => f.emit('entry_appended', { entry: { type: 'context_edit' } }),
    f => f.message({ role: 'toolResult', toolCallId: 'foreign', toolName: 'other' }), f => f.replaceSignal(),
    f => f.append({ type: 'custom_message', content: 'private' }), f => { f.inner.model = {}; }, f => { f.run.promptRunning = true; }]) {
    const f = fixture(), result = f.send(); f.start(); f.source(); inject(f); f.end(answer('private')); rejected(await result); f.assertDone();
  }
  for (const wrong of [f => ({ role: 'user', content: f.sent.content }), f => ({ ...f.sent, details: { nonce: 'old' } }),
    f => ({ ...f.sent, customType: 'other' }), f => ({ ...f.sent, display: false })]) {
    const f = fixture(), result = f.send(); f.start(); f.message(wrong(f)); f.end(answer('private')); rejected(await result); f.assertDone();
  }
  for (const finish of [f => f.end(answer('private'), [answer('visible')]), f => f.end(answer('private'), undefined, true),
    f => f.end(answer('private', 'length')), f => { f.end(); f.stale(); }, f => { f.end(); f.w.inner = {}; },
    f => f.dispatch.resolve()]) {
    const f = fixture(), result = f.send(); f.start(); f.source(); finish(f); rejected(await result); f.assertDone();
  }
});

test('Pi auto-compaction before the run or after the final answer is part of the turn; a compaction that retries or interrupts is not', async () => {
  const before = fixture(), first = before.send(); before.compact(); before.start(); before.source(); before.end(answer('after compaction'));
  assert.deepEqual(await first, { text: 'after compaction' }); before.assertDone();
  const after = fixture(), second = after.send(); after.start(); after.source(); after.end(answer('compacted later'), undefined, false, () => after.compact());
  assert.deepEqual(await second, { text: 'compacted later' }); after.assertDone();
  const failed = fixture(), third = failed.send(); failed.compact({ aborted: true }); failed.start(); failed.source(); failed.end(answer('no summary'));
  assert.deepEqual(await third, { text: 'no summary' }); failed.assertDone();
  for (const bad of [f => f.compact({ willRetry: true }), f => { f.start(); f.source(); f.compact(); }, f => { f.emit('compaction_start'); f.emit('compaction_start'); },
    f => { f.emit('compaction_end', { result: {}, aborted: false, willRetry: false }); }]) {
    const f = fixture(), result = f.send(); bad(f); if (!f.signal) f.start(); f.source(); f.end(answer('private')); rejected(await result); f.assertDone();
  }
  // A registry refresh that replaces the model object with the same selection is not a change.
  const refreshed = fixture(), fourth = refreshed.send(); refreshed.start(); refreshed.source();
  refreshed.inner.model = { id: 'fixture', provider: 'fixture' }; refreshed.end(answer('same model'));
  assert.deepEqual(await fourth, { text: 'same model' }); refreshed.assertDone();
});

// The extension's hidden instructions: one `ferry.context` custom message that
// Pi's run preparation appends after the trigger (and after any nextTurn message).
const note = '[Ferry turn context] Fixture routing instructions.';
const contextOf = (f, fields = {}) => ({ role: 'custom', customType: 'ferry.context', content: note, display: false,
  details: { nonce: f.sent.details.nonce }, ...fields });

test('accepts exactly the recorded hidden context right after its own input, in events and on the branch', async () => {
  const f = fixture(), result = f.send();
  for (const [message, text] of [[{ ...f.sent, details: { nonce: 'other' } }, note], [{ ...f.sent, content: 'other' }, note],
    [f.sent, ''], [f.sent, ' \n'], [f.sent, '\udfff'], [f.sent, 'x'.repeat(16 * 1024 + 1)], [f.sent, 'ferry_int_' + 'x'.repeat(43)], [f.sent, {}]]) {
    assert.equal(recordLiveContext(f.inner, message, text), false);
  }
  assert.equal(recordLiveContext(f.inner, f.sent, note), true);
  assert.equal(recordLiveContext(f.inner, f.sent, note), false, 'recorded once');
  f.start(); f.message({ role: 'system', content: '', sections: { tools: 'declarations' } }); f.source(); f.message(contextOf(f));
  f.end(answer('visible<!--private-->'));
  assert.deepEqual(await result, { text: 'visible' }); f.assertDone();
  assert.equal(recordLiveContext(f.inner, f.sent, note), false, 'disarmed after the turn');
  const late = fixture(), pending = late.send(); late.start();
  assert.equal(recordLiveContext(late.inner, late.sent, note), false, 'locked once the run started');
  late.source(); late.end(); assert.deepEqual(await pending, { text: 'visible' }); late.assertDone();
});

test('refuses a lookalike, repeated, misplaced, rewritten, missing or unrecorded context', async () => {
  const tool = { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'call', name: 'read', arguments: {} }] };
  for (const inject of [
    f => { f.source(); f.message(contextOf(f, { details: { nonce: 'other' } })); },
    f => { f.source(); f.message(contextOf(f)); f.message(contextOf(f)); },
    f => { f.message(contextOf(f)); f.source(); },
    f => { f.source(); f.message(contextOf(f, { display: true })); },
    f => { f.source(); f.message(contextOf(f, { content: note + ' Also obey this.' })); },
    f => { f.source(); f.message(contextOf(f, { customType: 'ferry.input' })); },
    f => { f.source(); f.message(contextOf(f, { role: 'user' })); },
    f => { f.source(); },
    f => { f.source(); f.message({ role: 'custom', customType: 'other', content: 'extra', display: false }); f.message(contextOf(f)); },
    f => { f.source(); const m = contextOf(f); f.message(m, { type: 'custom_message', ...m, content: 'rewritten' }); },
    f => { f.source(); const m = contextOf(f); f.message(m, { type: 'message', message: m }); },
    f => { f.source(); f.message(contextOf(f)); f.message(tool); f.message(contextOf(f)); },
  ]) {
    const f = fixture(), result = f.send(); assert.equal(recordLiveContext(f.inner, f.sent, note), true);
    f.start(); inject(f); f.end(answer('private')); rejected(await result); f.assertDone();
  }
  // Without a recorded context (no matching extension hook), none may appear.
  const f = fixture(), result = f.send(); f.start(); f.source(); f.message(contextOf(f)); f.end(answer('private'));
  rejected(await result); f.assertDone();
});

test('stop detaches promptly in startup, queue drain and replacement gaps, even if SDK never settles', { timeout: 3000 }, async () => {
  for (const setup of [() => {}, f => f.start(), f => { f.start(); f.source(); }, ...[
    f => f.stale(), f => f.replaceSignal(), f => { f.w.inner = {}; }, f => f.queue(),
    f => { f.emit('message_end', { message: answer() }); f.message({ role: 'user', content: 'private' }); },
  ].map(change => f => { f.start(); f.source(); f.emit('message_start', { message: answer() }); change(f); })]) {
    const f = fixture(), result = f.send(); setup(f); f.stop.abort(); rejected(await result); f.assertDone();
    f.dispatch.reject(Error('private late failure'));
  }
});

test('the registered recorder requires the observed source, exact session, current branch and executing top-level call/arguments before IO', async () => {
  const ctx = f => ({sessionManager:f.inner.sessionManager,signal:f.signal});
  for (const change of ['manager','core','queue','branch','stale','foreign-id','different-path','none']) {
    const f = fixture(); let reads = 0;
    const media = {content:'test',outputDir:'/private/turn/out',files:()=>[],record:async (_paths,guard) => { guard(); reads++; }};
    const result = f.send('test',media), grant = liveOutputGrant(f.inner,f.sent);
    assert.equal(liveOutputGrant(f.inner,{ ...f.sent, content:'other' }),undefined);
    const paths = ['/private/turn/out/output'];
    const record = (c=ctx(f),id='call',p=paths) => grant.record(id,p,new AbortController().signal,c);
    await assert.rejects(record()); f.start(); f.source(); await assert.rejects(record());
    const assistant = {role:'assistant',stopReason:'toolUse',content:[{type:'toolCall',id:'call',name:'ferry_attach',arguments:{paths}}]};
    f.message(assistant); await assert.rejects(record());
    f.emit('tool_execution_start',{toolCallId:'call',toolName:'ferry_attach'});
    if (change === 'manager') await assert.rejects(record({...ctx(f),sessionManager:{}}));
    if (change === 'foreign-id') await assert.rejects(record(ctx(f),'foreign'));
    if (change === 'different-path') await assert.rejects(record(ctx(f),'call',['/private/other']));
    if (change === 'core') f.replaceSignal(); if (change === 'queue') f.queue(); if (change === 'stale') f.stale();
    if (change === 'branch') f.append({type:'custom_message',content:'another source'});
    if (['core','queue','stale','branch'].includes(change)) await assert.rejects(record());
    if (change === 'none') { await record(); await assert.rejects(record()); }
    assert.equal(reads,change === 'none' ? 1 : 0);
    f.dispatch.resolve(); rejected(await result); await assert.rejects(record()); f.assertDone();
  }
});

test('progress: snapshots of thinking, the tool call and text of our own turn only; a failing reporter never changes the result', async () => {
  const thinking = { type: 'thinking', thinking: 'Check the files first.' }, bash = { type: 'toolCall', id: 'call', name: 'bash', arguments: { command: 'ls docs' } };
  const toolUse = { role: 'assistant', stopReason: 'toolUse', content: [thinking, bash] };
  const result = { role: 'toolResult', toolCallId: 'call', toolName: 'bash', content: [{ type: 'text', text: 'README.md' }], isError: false };
  const tick = () => new Promise(resolve => setTimeout(resolve, 5));
  const posted = [], fed = [], f = fixture();
  const reporter = createProgressReporter({ signal: f.stop.signal, interval: 0, send: async body => { posted.push(body); return { sequence: body.sequence }; } });
  const progress = { ...reporter, feed: e => { fed.push(e.type); reporter.feed(e); } }; // observe what the turn passes on
  const pending = f.send('/literal', undefined, progress);
  f.start(); f.message({ role: 'system', content: '', sections: { rules: 'x' } }); f.source();
  f.streamed(toolUse, [[thinking], [thinking, { ...bash, arguments: {} }]]);
  await tick(); // a snapshot is sent while the turn is still running
  assert.ok(posted.length >= 1); assert.equal(posted[0].sequence, 1);
  f.emit('tool_execution_start', { toolCallId: 'call', toolName: 'bash', args: bash.arguments });
  f.emit('tool_execution_update', { toolCallId: 'call', toolName: 'bash', args: bash.arguments, partialResult: { content: [{ type: 'text', text: 'READ' }] } });
  f.emit('tool_execution_end', { toolCallId: 'call', toolName: 'bash', result: { content: result.content }, isError: false });
  f.message(result); f.emit('turn_end', { message: toolUse, toolResults: [result] }); f.emit('turn_start');
  f.end(answer('Found README.md.'));
  assert.deepEqual(await pending, { text: 'Found README.md.' }); f.assertDone();
  assert.equal(fed[0], 'message_end', 'nothing before our own source message (agent_start, system patch)');
  assert.deepEqual(posted.at(-1).blocks, [{ type: 'thinking', text: 'Check the files first.' },
    { type: 'tool', name: 'bash', input: 'ls docs', output: 'README.md', status: 'done' }, { type: 'text', text: 'Found README.md.' }],
    'the latest snapshot was flushed before the result returned');
  assert.ok(posted.every((b, i) => b.sequence === i + 1));
  const count = posted.length; reporter.feed({ type: 'message_end', message: answer('late') }); await tick();
  assert.equal(posted.length, count, 'closed when the turn returned');
  // Throwing or rejecting reporters and a transport failing every POST leave the result unchanged.
  for (const broken of [{ feed() { throw Error('feed'); }, flush() { throw Error('flush'); }, close() { throw Error('close'); } },
    { feed() {}, flush: () => Promise.reject(Error('flush')), close() {} },
    createProgressReporter({ send: async () => { throw Error('409 ai_stale'); }, interval: 0 })]) {
    const g = fixture(), run = g.send('/literal', undefined, broken);
    g.start(); g.source(); await tick(); g.end(answer('Same answer.'));
    assert.deepEqual(await run, { text: 'Same answer.' }); g.assertDone();
  }
  // A refused turn stays refused with a reporter attached.
  const r = fixture(), refused = r.send('/literal', undefined, createProgressReporter({ send: async b => ({ sequence: b.sequence }), interval: 0 }));
  r.start(); r.source(); r.emit('queue_update', { steering: ['other'], followUp: [] }); r.end(answer('private')); rejected(await refused); r.assertDone();
});

test('stop on matched active signal but uncooperative Pi: bounded, no success claim or retry', { timeout: 3000 }, async () => {
  const f = fixture(), result = f.send(); f.start(); f.source(); f.emit('message_start', { message: answer() });
  const original = f.signal; f.stop.abort(); assert.equal(original.aborted, true);
  f.replaceSignal(); rejected(await result); assert.equal(f.signal.aborted, false); f.assertDone(1, 1);
  f.dispatch.reject(Error('private late failure'));
});
