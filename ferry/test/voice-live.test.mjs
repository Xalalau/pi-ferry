// Joint live-adapter contract: synthetic Web owner/events + actual live turn
// proof, private media staging, scoped provider and artifact result bytes. No
// Web/Telegram process or inference engine. No call to a tool or remote service.
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { runWorker } from '../worker.mjs';
import { liveBridgeTransport } from '../live-transport.mjs';
import { createLivePiSession } from '../live-pi-session.mjs';
import { runLivePiTurn } from '../live-pi-turn.mjs';
import { registerFerrySpeechProvider } from '../voice-provider.mjs';

function liveFixture() {
  const id = 'voice-fixture', cwd = '/fixture', file = '/fixture/sessions/voice.jsonl';
  const entries = [], prompts = []; let listener, locked = false;
  const sm = { getSessionId: () => id, getHeader: () => ({ type: 'session', id, cwd }), getCwd: () => cwd,
    getSessionFile: () => file, isPersisted: () => true, getLeafId: () => entries.length, getEntry: key => entries[key - 1] };
  const append = e => entries.push({ ...e, parentId: entries.length });
  const agent = { hasQueuedMessages: () => false };
  const inner = { agent, sessionManager: sm, sessionId: id, sessionFile: file, model: { id: 'synthetic', provider: 'fixture' },
    getSessionStats: () => ({}), isIdle: true, hasPendingBashMessages: false, pendingMessageCount: 0, getActiveToolNames: () => [],
    subscribe(fn) { listener = fn; return () => { listener = undefined; }; },
    async sendCustomMessage(input) {
      assert.ok(locked); const user = { ...input, role: 'custom' };
      prompts.push(input.content); inner.isIdle = false; agent.signal = new AbortController().signal;
      const emit = (type, fields = {}) => listener({ type, ...fields }); emit('agent_start'); emit('turn_start');
      emit('message_start', { message: user }); emit('message_end', { message: user }); append({ ...input, type: 'custom_message' });
      const message = { role: 'assistant', stopReason: 'stop', content: [
        { type: 'text', text: 'Private commentary', textSignature: '{"phase":"commentary"}' },
        { type: 'text', text: 'Confirmed visible answer.\n<!-- ferry_voice -->' },
      ] };
      emit('message_start', { message }); emit('message_end', { message }); append({ type: 'message', message });
      emit('turn_end', { message, toolResults: [] }); emit('agent_end', { messages: [user, message], willRetry: false });
      inner.isIdle = true; delete agent.signal; emit('agent_settled', { aborted: false });
    } };
  const run = { running: false, streaming: false, bashRunning: false, promptRunning: false, pendingPrompts: 0, retrying: false,
    compacting: false, mutatingCommands: 0, queuedMessages: 0, runningTools: 0, waitingForMcp: false, replacement: null };
  const w = { sessionId: id, inner, cwd, sessionFile: file, isAlive: () => true, isChatOnly: () => false,
    hasSuppressedCompletionNotifications: () => false, isRunning: () => !inner.isIdle, getDebugSnapshot: () => ({
      sessionId: id, state: 'alive', stale: false, extensions: 'bound', awaitingInput: false, customUis: 0, pendingUiRequests: 0, run }),
    async acquirePromptAdmission() { assert.ok(!locked); locked = true; return () => { locked = false; }; } };
  const pi = createLivePiSession({ workspace: cwd, findLive: key => key === id && w, createRegular: assert.fail,
    setArchived: assert.fail, archiveState: assert.fail, refreshIndex: assert.fail, runTurn: runLivePiTurn });
  pi.publish(w); pi.attachPublished(w);
  return { pi, sm, append, prompts };
}
const bytes = () => Buffer.from('524946462600000057415645666d74201000000001000100401f0000401f00000100080064617461020000008081', 'hex');
const file = { id: '1'.repeat(32), size: 46, media_type: 'audio/wav', name: 'in.wav' };

test('admitted original → visible STT in live Pi prompt → explicit TTS in files even without tool grants', async t => {
  const { pi, sm, prompts } = liveFixture(); t.after(() => pi.close());
  let transcribed = 0, synthesized = 0; const remove = registerFerrySpeechProvider(sm, { localOnly: true,
    transcribe: args => { assert.deepEqual(args.bytes, bytes()); transcribed++; return 'Offline fixture transcript.'; },
    synthesize: args => { assert.equal(args.text, 'Confirmed visible answer.'); synthesized++; return { media_type: 'audio/wav', bytes: bytes() }; } }); t.after(remove);
  const job = { current: () => true, authorize:async () => true, attachments: [file], read: async (id, size, signal) => {
    assert.equal(id, file.id); assert.equal(size, bytes().length); assert.ok(!signal.aborted); return bytes();
  } };
  const signal = new AbortController().signal;
  const noConsent = await pi.run('Listen.', signal, job); assert.ok(!noConsent.files && !noConsent.error); assert.equal(transcribed + synthesized, 0);
  await pi.setVoice(pi.voiceSettings(), { input: true }); await pi.setVoice(pi.voiceSettings(), { replyMode: 'manual' });
  await assert.rejects(pi.run('Not a proved Ferry job.', signal, { ...job, current: undefined }));
  const voice = await pi.run('Listen.', signal, job); assert.equal(voice.text, 'Confirmed visible answer.');
  assert.match(prompts[1][0].text, /Offline fixture transcript\./); assert.doesNotMatch(prompts[0][0].text, /Offline fixture transcript/);
  assert.equal(voice.files.length, 1); assert.equal(voice.files[0].blob.type, 'audio/wav'); assert.deepEqual(Buffer.from(await voice.files[0].blob.arrayBuffer()), bytes());
  // A text-only legacy turn cannot borrow voice even with identical visible text/marker.
  assert.ok(!(await pi.run('Legacy text.', signal)).files); assert.equal(synthesized, 1);
  await assert.rejects(pi.run('Listen.', signal, { current: () => true, attachments: [file, { ...file, id: '2'.repeat(32) }],
    read: id => id === file.id ? bytes() : Buffer.alloc(0) }));
  const badAudio = await pi.run('Listen.', signal, { ...job, read: () => Buffer.alloc(file.size) });
  assert.ok(badAudio.error); assert.match(badAudio.text, /did not send this prompt to Pi/);
  assert.equal(prompts.length, 3); assert.equal(transcribed, 1); assert.equal(synthesized, 1);
});

test('loss of the worker job fence during STT withholds the late transcript and never starts Pi', async t => {
  const { pi, sm, prompts } = liveFixture(); t.after(() => pi.close()); let leased = true, calls = 0;
  t.after(registerFerrySpeechProvider(sm, { localOnly: true, transcribe: () => { calls++; leased = false; return 'Late private transcript'; } }));
  await pi.setVoice(pi.voiceSettings(), { input: true });
  await assert.rejects(pi.run('', new AbortController().signal, { current: () => leased, authorize:async () => leased, attachments: [file], read: bytes }));
  assert.equal(calls, 1); assert.deepEqual(prompts, []);
});

test('an undecodable synthesis result keeps the confirmed answer and truthful no-audio notice', async t => {
  const { pi, sm } = liveFixture(); t.after(() => pi.close());
  t.after(registerFerrySpeechProvider(sm, { localOnly: true, synthesize: () => ({ media_type: 'audio/wav', bytes: Buffer.from('NOT AUDIO') }) }));
  await pi.setVoice(pi.voiceSettings(), { replyMode: 'always' });
  const result = await pi.run('Text input.', new AbortController().signal, { current: () => true, authorize:async () => true, read: assert.fail });
  assert.equal(result.text, 'Confirmed visible answer.\n\n[No speech audio attached.]'); assert.ok(!result.files && !result.error);
});

// Actual worker → authenticated HTTP transport → exact live adapter → speech
// callbacks/turn. Only the Ferry server and Web owner/SDK events are fixtures.
for (const fault of ['recalled-last-read','recalled-no-speech','disconnected-last-read','recalled-during-speech','disconnected-during-speech',
  'recalled-before-second-provider','lost-check','recalled-during-Pi','revoked-typed','revoked-typed-after-Pi']) test(`file admission cutoff: ${fault}`, { timeout:5000 }, async t => {
  const { pi,sm,prompts } = liveFixture(), stop = new AbortController();
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), events = [];
  t.after(() => { stop.abort(); release.resolve(); pi.close(); });
  let granted = true, observedError, posted, offered = false, fence;
  const key = () => randomBytes(16).toString('hex'), generation = key(), id = key(), lease = key();
  const typed = fault.startsWith('revoked-typed');
  const another = {...file,id:key(),name:'last.bin',media_type:fault === 'recalled-before-second-provider' ? 'audio/wav' : 'application/octet-stream'};
  const secret = 'ferry_int_'+randomBytes(32).toString('base64url');
  t.after(registerFerrySpeechProvider(sm,{localOnly:true,async transcribe({signal}) {
    events.push('STT'); entered.resolve(); await release.promise;
    if (fault === 'disconnected-during-speech') assert.ok(signal.aborted);
    return 'Private transcript';
  },synthesize() { events.push('TTS'); return {media_type:'audio/wav',bytes:bytes()}; }}));
  if (fault !== 'recalled-no-speech') { await pi.setVoice(pi.voiceSettings(),{input:true}); await pi.setVoice(pi.voiceSettings(),{replyMode:'always'}); }
  const server = http.createServer(async (req,res) => {
    try {
      assert.equal(req.method,'POST'); assert.equal(req.headers.authorization,'Bearer '+secret);
      const chunks=[]; for await (const c of req) chunks.push(c); const data = JSON.parse(Buffer.concat(chunks));
      res.setHeader('content-type','application/json');
      if (req.url.endsWith('/claim')) {
        assert.equal(req.headers['x-ferry-ai-media'],'1'); const first = !offered; offered = true;
        fence ??= {client_id:data.client_id,generation,id,lease};
        return res.end(JSON.stringify({generation,media_version:1,queue_count:0,job:first ? {id,lease,kind:'prompt',text:'Private caption',...(!typed && {attachments:[file,another]})} : null}));
      }
      if (req.url === '/api/v1/ai/progress') {
        // Display-only snapshots of the running Pi turn; never part of the admission phases.
        const {sequence,blocks,...scope} = data; assert.deepEqual(scope,fence); assert.ok(Array.isArray(blocks));
        return res.end(JSON.stringify({sequence}));
      }
      if (req.url.endsWith('/attachment')) {
        const expected = events.length === 0 ? file : another; assert.deepEqual(data,{...fence,file_id:expected.id});
        events.push(expected.name); res.writeHead(200,{'content-type':'application/octet-stream'}).end(bytes());
        if (expected === another && ['recalled-last-read','recalled-no-speech'].includes(fault)) granted = false;
      } else if (req.url.endsWith('/attachment/check')) {
        assert.deepEqual(data,fence); events.push('check');
        if (fault === 'disconnected-last-read') { stop.abort(); return res.destroy(); }
        if (fault === 'lost-check') return res.destroy();
        if (fault === 'revoked-typed' || (['recalled-during-Pi','revoked-typed-after-Pi'].includes(fault) && prompts.length)) granted = false;
        res.writeHead(granted ? 200 : 409).end(JSON.stringify({authorized:granted}));
      } else {
        assert.equal(req.url,'/api/v1/ai/result'); events.push('result'); posted=data;
        res.writeHead(409).end('{}'); // Revoked/uncertain grant, no visible output.
      }
    } catch (e) { observedError = e; stop.abort(); res.destroy(); }
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening'); t.after(() => new Promise(done=>{server.close(done);server.closeAllConnections();}));
  const transport = liveBridgeTransport('http://127.0.0.1:'+server.address().port,secret);
  const worker = runWorker({pi,transport,interval:5,respectSessionBusy:true,signal:stop.signal});
  if (['recalled-during-speech','recalled-before-second-provider','disconnected-during-speech'].includes(fault)) {
    // The provider is already executing. No claim of remote erasure; only the
    // next provider and Pi dispatch can still be prevented.
    await Promise.race([entered.promise,worker.then(()=>assert.fail('No speech call'))]);
    if (fault === 'disconnected-during-speech') stop.abort(); else granted=false;
  }
  release.resolve();
  if (fault.startsWith('disconnected')) await worker;
  else await assert.rejects(worker,/Publication outcome unknown/);
  assert.ifError(observedError); assert.equal(prompts.length,['recalled-during-Pi','revoked-typed-after-Pi'].includes(fault) ? 1 : 0);
  const phases = typed ? ['check'] : ['in.wav','last.bin','check'];
  if (fault.includes('during-speech') || fault === 'recalled-before-second-provider' || fault === 'recalled-during-Pi') phases.push('STT');
  if (phases.includes('STT') && !stop.signal.aborted) phases.push('check');
  if (['recalled-during-Pi','revoked-typed-after-Pi'].includes(fault)) phases.push('check');
  if (!stop.signal.aborted) { phases.push('result'); assert.ok(posted.error); assert.doesNotMatch(posted.text,/Private|Confirmed visible/); }
  assert.deepEqual(events,phases);
});

test('a different live branch during speech generation cannot publish audio or its otherwise plausible text fallback', async t => {
  const { pi, sm, append } = liveFixture(); t.after(() => pi.close()); let calls = 0;
  t.after(registerFerrySpeechProvider(sm, { localOnly: true, synthesize: () => {
    calls++; append({ type: 'custom_message', content: 'Different private branch' }); return { media_type: 'audio/wav', bytes: bytes() };
  } }));
  await pi.setVoice(pi.voiceSettings(), { replyMode: 'always' });
  const result = await pi.run('One text prompt.', new AbortController().signal, { current: () => true, authorize:async () => true, read: assert.fail });
  assert.equal(calls, 1); assert.ok(result.error && !result.files); assert.doesNotMatch(result.text, /Confirmed visible|Different private/);
});
