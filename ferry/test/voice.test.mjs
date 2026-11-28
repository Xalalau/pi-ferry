// Offline provider contract, not a speech model: recognize fixed PCM samples,
// return deterministic text and synthesize a different valid WAV fixture.
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { multipart } from '../media.mjs';
import * as api from '../voice-provider.mjs';
import { createFerryVoiceSession, hasFerryVoiceAction } from '../voice.mjs';
import { voiceSettingsView } from '../voice-settings.mjs';

const manager = () => ({ getSessionId: () => 'same-session-id' });
const gate = () => ({ isCurrent: () => true, signal: new AbortController().signal });
const audio = bytes => ({ media_type: 'audio/wav', bytes });
const answer = { text: 'Final answer.' };
function wave(level) {
  const b = Buffer.alloc(44 + 160);
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(160, 40);
  b.fill(level, 44); return b;
}
function local(provider, sm = manager()) {
  const remove = api.registerFerrySpeechProvider(sm, { localOnly: true, ...provider });
  const s = createFerryVoiceSession(sm);
  return { sm, s, remove, set: change => s.configure(s.settings(), change) };
}

// A positive case compares actual bytes on both sides of Ferry's media result
// encoder. Provider does not see a path/name/URL/session, and credentials are
// never needed to exercise the offline turn port.
test('WAV file bytes → STT text; confirmed answer → multipart audio file with its original bytes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ferry-speech-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'fixture.wav'); await writeFile(path, wave(130));
  const admitted = await readFile(path), synthesized = wave(140), seen = [];
  const { s, set, remove } = local({
    transcribe(args) {
      assert.deepEqual(Object.keys(args).sort(), ['bytes', 'media_type', 'signal']);
      assert.equal(args.media_type, 'audio/wav'); assert.deepEqual(args.bytes, wave(130));
      assert.equal(args.bytes.buffer.byteLength, args.bytes.length); args.bytes.fill(0);
      seen.push('stt'); return 'Fixed PCM fixture recognized.';
    },
    synthesize(args) {
      assert.deepEqual(Object.keys(args).sort(), ['signal', 'text']);
      assert.equal(args.text, 'Final answer.'); seen.push('tts'); return audio(synthesized);
    },
  });
  t.after(remove); t.after(() => s.close());
  set({ input: true }); set({ replyMode: 'mirror' });
  const v = s.turn(gate()); t.after(() => v.close());
  assert.equal(await v.transcribe(audio(admitted)), 'Fixed PCM fixture recognized.');
  assert.deepEqual(admitted, wave(130));
  const { name, bytes, media_type } = await v.synthesize(answer);
  synthesized.fill(0); v.assertCurrent();
  const fenced = { ...answer, client_id:'1'.repeat(32), generation:'2'.repeat(32), lease:'3'.repeat(32), id:'4'.repeat(32) };
  const data = await new Response(multipart(fenced, [{ name, blob: new Blob([bytes], { type: media_type }) }])).formData();
  assert.deepEqual(JSON.parse(data.get('result')), fenced);
  const file = data.get('file'); assert.equal(file.name, 'ferry-voice.wav'); assert.equal(file.type, 'audio/wav');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), wave(140)); assert.deepEqual(seen, ['stt', 'tts']);
  await assert.rejects(v.synthesize(answer));
});

test('a peer resolves the independent pi-ferry/voice subpath and registers across loader copies', async t => {
  const manifest = new URL('../../integrations/pi-ferry/standalone.package.json', import.meta.url);
  const dir = await mkdtemp(join(tmpdir(), 'ferry-speech-package-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pkg = join(dir, 'node_modules', 'pi-ferry'), target = join(pkg, 'runtime', 'ferry');
  await mkdir(target, { recursive: true }); await copyFile(manifest, join(pkg, 'package.json'));
  await copyFile(new URL('../voice-provider.mjs', import.meta.url), join(target, 'voice-provider.mjs'));
  const consumer = join(dir, 'trusted-peer.mjs'); await writeFile(consumer, "export {registerFerrySpeechProvider} from 'pi-ferry/voice';");
  const peer = await import(pathToFileURL(consumer)); assert.notEqual(peer.registerFerrySpeechProvider, api.registerFerrySpeechProvider);
  const sm = manager(), s = createFerryVoiceSession(sm), remove = peer.registerFerrySpeechProvider(sm, { localOnly: true, synthesize: assert.fail });
  try { assert.equal(s.settings().canSynthesize, true); assert.equal(s.settings().replyMode, 'off'); }
  finally { remove(); s.close(); }
});

test('public registration is local-only and not itself consent to invoke even an explicit action', async () => {
  assert.deepEqual(Object.keys(api), ['registerFerrySpeechProvider']);
  const sm = manager(), s = createFerryVoiceSession(sm), init = s.settings();
  assert.deepEqual(init, { canTranscribe: false, canSynthesize: false, input: false, replyMode: 'off' });
  for (const provider of [null, {}, { localOnly: true }, { synthesize: assert.fail }, { localOnly: false, transcribe: assert.fail },
    { localOnly: true, endpoint: 'https://invalid.example', transcribe: assert.fail }, { localOnly: true, transcribe: 'command' }]) {
    assert.throws(() => api.registerFerrySpeechProvider(sm, provider));
  }
  assert.throws(() => s.configure(init, { input: true }));
  const registered = { localOnly: true, synthesize: assert.fail, transcribe: assert.fail };
  const dispose = api.registerFerrySpeechProvider(sm, registered);
  try {
    assert.throws(() => api.registerFerrySpeechProvider(sm, registered));
    assert.throws(() => s.configure(init, { replyMode: 'always' }));
    const snap = s.settings(); assert.equal(snap.replyMode, 'off');
    for (const change of [{}, { input: 'yes' }, { replyMode: 'hidden' }, { input: true, replyMode: 'always' }]) assert.throws(() => s.configure(snap, change));
    const v = s.turn(gate());
    assert.equal(await v.transcribe(audio(wave(130))), undefined);
    assert.equal(await v.synthesize(answer, { explicit: true }), undefined); v.close();
  } finally { dispose(); s.close(); }
});

test('mirror is based on admitted audio bytes, not file extensions, transcripts, or plain prompt text', async t => {
  let count = 0; const { s, set, remove } = local({ synthesize: () => { count++; return audio(wave(128)); } }); t.after(remove);
  const run = async (mode, explicit, input, result = answer) => {
    set({ replyMode: mode }); const turn = s.turn(gate());
    try { if (input) await turn.transcribe(input); return !!await turn.synthesize(result, { explicit }); }
    finally { turn.close(); }
  };
  assert.equal(await run('manual', false), false);
  assert.equal(await run('manual', true), true);
  assert.equal(await run('mirror', false), false);
  assert.equal(await run('mirror', false, { name: 'foo.wav', media_type: 'text/plain', bytes: wave(129) }), false);
  assert.equal(await run('mirror', false, audio(Buffer.from('just text'))), false);
  assert.equal(await run('mirror', false, audio(wave(129))), true);
  assert.equal(await run('mirror', true), true);
  assert.equal(await run('always', false), true);
  assert.equal(await run('always', false, null, { text: 'Ferry failed', error: true }), false);
  assert.equal(count, 4);
});

test('one-use settings choices bind exact snapshot/manager, not matching IDs, provider replacement, or a new publication', () => {
  const sm = manager(), other = manager();
  const { s, set, remove } = local({ synthesize: assert.fail }, sm);
  const b = createFerryVoiceSession(other), snapshot = s.settings();
  const ops = new Map(), ticket = op => { const command = '/pick ' + ops.size; ops.set(command, op); return command; };
  assert.match(voiceSettingsView(b.settings(), true, ticket).text, /No local Ferry/);
  assert.doesNotMatch(JSON.stringify(voiceSettingsView(snapshot, false, ticket)), /Reply: always/);
  const view = voiceSettingsView(snapshot, true, ticket);
  const op = ops.get(view.inline_keyboard.flat().find(x => x.text === 'Reply: always').command);
  assert.throws(() => b.configure(op.snapshot, op.change));
  const updated = s.configure(op.snapshot, op.change); assert.equal(updated.replyMode, 'always');
  assert.throws(() => s.configure(op.snapshot, op.change));
  const pub = createFerryVoiceSession(sm); assert.equal(pub.settings().replyMode, 'off'); pub.close();
  const turn = s.turn(gate()); assert.throws(() => set({ replyMode: 'manual' })); turn.close();
  remove(); assert.equal(s.settings().canSynthesize, false);
  const second = api.registerFerrySpeechProvider(sm, { localOnly: true, synthesize: assert.fail });
  try {
    remove(); // Old disposer cannot revoke new consent.
    assert.equal(s.settings().canSynthesize, true); assert.equal(s.settings().replyMode, 'off');
    assert.throws(() => s.configure(updated, { replyMode: 'manual' }));
    sm.getSessionId = () => 'different'; assert.throws(() => s.settings());
    sm.getSessionId = () => 'same-session-id'; assert.throws(() => s.settings());
  } finally { second(); }
});

test('refuse incomplete, falsely typed, oversized or shared input and contaminated provider transcripts', async t => {
  let calls = 0, text;
  const { s, set, remove } = local({ transcribe: () => { calls++; return text; } }); t.after(remove); set({ input: true });
  const bad = async input => { const v = s.turn(gate()); try { await assert.rejects(v.transcribe(input), /unavailable/); } finally { v.close(); } };
  for (const bytes of ['', '/tmp/input.wav', Buffer.alloc(10), wave(128).subarray(0, 80), Buffer.alloc(16 * 1024 * 1024 + 1), new Uint8Array(new SharedArrayBuffer(60))]) await bad(audio(bytes));
  await bad({ media_type: 'audio/not-supported', bytes: wave(128) });
  assert.equal(calls, 0);
  for (text of ['', 'too\0private', '\u202espoof', 'ferry_int_' + 'x'.repeat(43), 'é'.repeat(8193), { text: 'wrapped' }]) await bad(audio(wave(129)));
  assert.equal(calls, 6);
});

test('reject bad synthesis contracts; no paths, external fetches or error/hidden text leakage', async t => {
  let calls = 0, output, shouldThrow = false;
  const { s, set, remove } = local({ synthesize: () => { calls++; if (shouldThrow) throw Error('private engine error'); return output; } }); t.after(remove);
  set({ replyMode: 'always' });
  const bad = async text => { const v = s.turn(gate()); try { await assert.rejects(v.synthesize({ text }), /^Error: Ferry speech unavailable or no longer authorized\.$/); } finally { v.close(); } };
  for (const text of ['', 'a<!-- secret -->', '<reasoning>hidden', 'ferry_int_' + 'a'.repeat(43), 'a'.repeat(16385)]) await bad(text);
  assert.equal(calls, 0);
  for (output of [undefined, '/tmp/result.wav', { url: 'https://invalid.example' }, { media_type: 'text/plain', bytes: wave(128) },
    audio(Buffer.from('not audio')), audio(wave(128).subarray(4)), audio(new Uint8Array(new SharedArrayBuffer(44)))]) await bad('Safe final.');
  shouldThrow = true; await bad('Safe final.'); assert.equal(calls, 8);
});

test('exact fence before first provider call and after await; revocation/cancel wins over a hung or late engine', async () => {
  for (const edge of ['dispose', 'session', 'signal', 'contended']) {
    const job = new AbortController(), pending = Promise.withResolvers(); let providerSignal, calls = 0, current = true;
    const { s, set, remove } = local({ synthesize: ({ signal }) => { calls++; providerSignal = signal; return pending.promise; } });
    set({ replyMode: 'always' });
    try {
      assert.throws(() => s.turn({ signal: job.signal, isCurrent: () => 1 }));
      const v = s.turn({ signal: job.signal, isCurrent: () => current });
      current = false; await assert.rejects(v.synthesize(answer)); assert.equal(calls, 0);
      current = true; await assert.rejects(v.synthesize(answer)); v.close(); // observed contamination latches
      const w = s.turn({ signal: job.signal, isCurrent: () => current });
      const rejecting = assert.rejects(w.synthesize(answer), /unavailable/); assert.equal(calls, 1);
      if (edge === 'dispose') remove(); else if (edge === 'session') s.close(); else if (edge === 'signal') job.abort();
      else { current = false; pending.resolve(audio(wave(128))); }
      if (edge !== 'contended') assert.equal(providerSignal.aborted, true);
      await rejecting; pending.resolve(audio(wave(128))); w.close();
    } finally { remove(); s.close(); }
  }
});

test('explicit action has no payload, executable syntax, namespace inheritance or implicit request in prose', () => {
  const marker = '<!-- ferry_voice -->';
  assert.equal(hasFerryVoiceAction('Spoken answer.\n' + marker + '\n'), true);
  assert.equal(hasFerryVoiceAction('Answer.\n<!-- ferry_button [[{Hi|Hello}]] -->\n' + marker), true);
  for (const text of [marker, 'answer ' + marker, 'answer\n  ' + marker, 'answer\n<!-- ferry_voice file.wav -->',
    'answer\n<!-- telegram_voice -->', 'answer\n' + marker + '\nMore', '```html\n' + marker, 'answer\n<!--\n' + marker,
    'answer\n' + marker + '\n' + marker]) assert.equal(hasFerryVoiceAction(text), false, text);
});
