// Disposable qualification only: recognize a digest of uploaded PCM bytes and
// render a short PCM digest of confirmed text. No speech model, microphone or
// network backend. No challenge is passed from the browser to the Web child.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const source = 'voice-challenge.wav', target = 'ferry-voice.wav';
const caption = 'Transcribe this synthetic PCM challenge and report its digest.';
const hash = bytes => createHash('sha256').update(bytes).digest();
const answer = digest => `Synthetic PCM verified: ${digest}.`;
const transcript = digest => `Offline PCM fingerprint: ${digest}`;
function wav(samples) {
  assert.ok(samples.length && samples.length % 2 === 0);
  const hdr = Buffer.alloc(44); hdr.write('RIFF'); hdr.writeUInt32LE(36 + samples.length, 4); hdr.write('WAVEfmt ', 8);
  hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(1, 22); hdr.writeUInt32LE(8000, 24);
  hdr.writeUInt32LE(8000, 28); hdr.writeUInt16LE(1, 32); hdr.writeUInt16LE(8, 34); hdr.write('data', 36); hdr.writeUInt32LE(samples.length, 40);
  return Buffer.concat([hdr, samples]);
}
const renderAudio = text => wav(hash(`offline synthesis\n${text}`));

// Called only inside the sandboxed child. Import the INSPECTED installed API,
// never the source checkout, and approve only the selected manager in memory.
export async function registerFixtureVoice(w, installedRuntime) {
  const { registerFerrySpeechProvider } = await import(new URL('ferry/voice-provider.mjs', installedRuntime));
  let digest, synthesized = 0;
  const unregister = registerFerrySpeechProvider(w.inner.sessionManager, {
    localOnly: true,
    transcribe(args) {
      assert.deepEqual(Object.keys(args).sort(), ['bytes','media_type','signal']);
      assert.ok(!digest && !args.signal.aborted); assert.equal(args.media_type, 'audio/wav');
      assert.equal(args.bytes.length, 44 + 160); assert.deepEqual(args.bytes, wav(args.bytes.subarray(44)));
      digest = hash(args.bytes).toString('hex'); return transcript(digest);
    },
    synthesize(args) {
      assert.deepEqual(Object.keys(args).sort(), ['signal','text']); assert.ok(!args.signal.aborted && digest && !synthesized);
      assert.equal(args.text, answer(digest), 'synthesize only the confirmed visible answer'); synthesized++;
      return { media_type: 'audio/wav', bytes: renderAudio(args.text) };
    },
  });
  return { check() { assert.ok(digest); assert.equal(synthesized, 1); }, close: unregister };
}

// Called by the deterministic model on its actual user content, NOT via a
// value from the transcription callback. Do not emit an explicit voice action:
// the real operator-selected mirror policy must produce the audio.
export function voiceModelAnswer(text, files) {
  assert.ok(text.startsWith(caption + '\n\n[attachments]\n'));
  assert.equal(files.length, 1); const [f] = files;
  assert.equal(f.name, source); assert.equal(f.media_type, 'audio/wav'); assert.equal(f.size, 204);
  const observed = /^Offline PCM fingerprint: ([a-f0-9]{64})$/.exec(f.transcript);
  assert.ok(observed, 'STT transcript must be on the admitted audio record in real Pi input'); return answer(observed[1]);
}

// Called by the parent with the existing joined Chromium device. Select every
// setting using visible controls; no direct preference mutation or API send.
export async function voiceBrowser({ p, keys, posts, ackClick, waitAdmission, api, room, scratch }) {
  const before = posts.length;
  await p.locator('#interaction-commands').click(); await p.locator('#interaction-menu button').filter({hasText:/^\/settings/}).click();
  assert.equal(await p.locator('#text').inputValue(), '/settings'); await ackClick(p.locator('#send'));
  const buttons = re => keys.getByRole('button',{name:re}).last();
  await ackClick(buttons(/Local speech/));
  const views = p.locator('#messages .message-text').filter({hasText:'Ferry voice · selected session only'});
  await views.filter({hasText:'Transcription: off.'}).filter({hasText:'Voice replies: off.'}).last().waitFor();
  await ackClick(buttons(/^Enable transcription$/));
  await views.filter({hasText:'Transcription: on.'}).last().waitFor();
  await ackClick(buttons(/^Reply: mirror$/));
  await views.filter({hasText:'Transcription: on.'}).filter({hasText:'Voice replies: mirror.'}).last().waitFor();
  assert.deepEqual(posts.slice(before).map(x => x.kind), ['command','action','action','action']);

  const original = wav(randomBytes(160)), expected = answer(hash(original).toString('hex'));
  await p.locator('#file').setInputFiles([{name:source,mimeType:'audio/wav',buffer:original}]);
  await p.locator('#text').fill(caption); assert.equal(posts.length,before + 4);
  const [response] = await Promise.all([waitAdmission(), p.locator('#send').click()]); assert.ok(response.ok());
  const post = posts.at(-1); assert.equal(post.kind,'prompt'); assert.equal(post.text,caption); assert.equal(post.file_ids.length,1);
  await p.locator('#messages .message-text').filter({hasText:expected}).waitFor();
  const card = p.locator('#messages .file-card').filter({hasText:target}); await card.waitFor({state:'attached'});
  const row = p.locator('#messages .message').filter({has:p.locator('.file-card').filter({hasText:target})});
  const download = await card.isVisible() ? card : row.getByRole('button',{name:/Download|Save file/i});
  const [file] = await Promise.all([p.waitForEvent('download'), download.click()]); assert.equal(file.suggestedFilename(),target);
  const dest = join(scratch, 'heard-voice.wav'); await file.saveAs(dest);
  assert.deepEqual(await readFile(dest), renderAudio(expected), 'browser downloaded the synthesized PCM file, not the original recording');
  assert.equal(posts.length,before + 5); const {id} = await response.json();
  assert.equal((await (await api(room+'/interactions/'+id)).json()).state,'completed');
  const {messages} = await (await api(room+'/messages')).json();
  assert.ok(messages.some(m => m.id === post.file_ids[0] && !m.agent && m.file?.name === source));
  const returned = messages.filter(m => m.agent && m.file?.name === target); assert.equal(returned.length,1);
  assert.equal(returned[0].file.media_type,'audio/wav');
}
