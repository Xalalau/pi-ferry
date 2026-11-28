// Real command routing and scope-bound /pick tickets, no live Web or model.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createControls } from '../controls.mjs';
import { createFerryVoiceSession } from '../voice.mjs';
import { registerFerrySpeechProvider } from '../voice-provider.mjs';
const cells = v => v.inline_keyboard?.flat() ?? [];

test('voice settings require negotiated live media, exact provider/selection, idle & empty queue', async t => {
  const sm = { getSessionId: () => 'selected' }, speech = createFerryVoiceSession(sm);
  let id = 'selected', state = 'idle', writes = 0;
  const pi = { mode: 'live-pi', state: () => state, info: () => ({ id }), voiceSettings: () => speech.settings(),
    setVoice: async (snapshot, change) => { writes++; speech.configure(snapshot, change); } };
  const provider = { localOnly: true, transcribe: assert.fail, synthesize: assert.fail };
  let remove = registerFerrySpeechProvider(sm, provider); t.after(() => remove());
  const ctrl = createControls(pi), signal = new AbortController().signal;
  const cmd = (text, overrides) => ctrl.command(text, { signal, mediaVersion: 1, busy: false, queued: 0, ...overrides });
  const action = (view, re) => { const cell = cells(view).find(b => re.test(b.text)); assert.ok(cell, re); return cell.command; };
  const open = async () => cmd(action(await cmd('/settings'), /Local speech/));
  assert.doesNotMatch(JSON.stringify(await cmd('/settings', { mediaVersion: undefined })), /Local speech/);
  const standalone = createControls({ ...pi, mode: 'standalone' });
  assert.doesNotMatch(JSON.stringify(await standalone.command('/settings', { signal, mediaVersion: 1, queued: 0 })), /Local speech/);
  let v = await open();
  assert.match(v.text, /Transcription: off/); assert.match(v.text, /Voice replies: off/);
  assert.ok(v.inline_keyboard.length <= 8 && v.inline_keyboard.every(row => row.length <= 4) && cells(v).length <= 16);
  const toggle = action(v, /Enable transcription/);
  assert.ok((await cmd(toggle, { queued: 1 })).error); assert.equal(writes, 0);
  v = await open(); state = 'busy'; assert.ok((await cmd(action(v, /Reply: manual/))).error);
  const browse = await open(); assert.deepEqual(cells(browse), [{ text: '⬆️ Settings', command: '/settings' }]); state = 'idle';
  v = await open(); remove(); remove = registerFerrySpeechProvider(sm, provider);
  assert.ok((await cmd(action(v, /Reply: always/))).error); assert.equal(writes, 0);
  v = await open(); id = 'other'; assert.ok((await cmd(action(v, /Reply: always/))).error); assert.equal(writes, 0); id = 'selected';
  v = await open(); v = await cmd(action(v, /Enable transcription/)); assert.match(v.text, /Transcription: on/);
  const mirror = action(v, /Reply: mirror/); v = await cmd(mirror); assert.match(v.text, /Voice replies: mirror/);
  assert.ok((await cmd(mirror)).error); assert.equal(writes, 2);
  remove(); v = await open(); assert.match(v.text, /No local Ferry speech provider/); assert.equal(cells(v).length, 1);
});
