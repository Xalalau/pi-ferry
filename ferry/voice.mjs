// Ferry speech consent, policy and bounded in-process calls. No engine, shell,
// transport, history, filesystem input/output or Pi/Telegram config discovery.
import { isSharedArrayBuffer, isUint8Array } from 'node:util/types';
import { credentialLike } from './local.mjs';
import { maxBatch, maxFiles } from './media.mjs';

const unavailable = () => { throw Error('Ferry speech unavailable or no longer authorized.'); };
const check = ok => { if (!ok) unavailable(); };
const maxAudio = 16 * 1024 * 1024, maxSpeech = 16 * 1024;
const marker = '<!-- ferry_voice -->';
const modes = ['off', 'manual', 'mirror', 'always'];
const extensions = new Map([['audio/wav', 'wav'], ['audio/ogg', 'ogg'], ['audio/webm', 'weba'], ['audio/mp4', 'm4a']]);

// Read the public registration module's v1 WeakMap rendezvous; never search
// for a provider or share setting/turn state across publications.
const registryKey = Symbol.for('pi-ferry/local-speech-registrations/v1');
function sessionId(manager) {
  const id = manager?.getSessionId?.();
  check(typeof id === 'string' && id.length > 0 && id.length <= 256 && !/[^!-~]/.test(id) && !credentialLike(id));
  return id;
}

// This syntax requests speech of the already publishable answer, not an
// executable, a separate hidden script or an arbitrary text/path argument.
export function hasFerryVoiceAction(source) {
  if (typeof source !== 'string' || Buffer.byteLength(source) > 64 * 1024) return false;
  const text = source.trimEnd();
  if (!text.endsWith('\n' + marker)) return false;
  const before = text.slice(0, -marker.length);
  // Refuse ambiguous Markdown literals/unclosed comments rather than voicing a
  // code example. Plain inline code elsewhere in a reply doesn't grant speech.
  return !before.includes('```') && !before.includes('~~~') && !before.includes(marker) &&
    before.lastIndexOf('<!--') <= before.lastIndexOf('-->');
}

function boundedBytes(bytes) {
  check(isUint8Array(bytes) && !isSharedArrayBuffer(bytes.buffer) && bytes.byteLength > 0 && bytes.byteLength <= maxAudio);
  // Buffer.from(smallBuffer) can retain a whole unrelated Node pool as
  // .buffer. Give a provider an unshared backing store of exactly these bytes.
  return Buffer.from(new Uint8Array(bytes).buffer);
}

// Container checks, NOT a codec or malware detector. The locally registered
// provider must safely decode/validate supported audio and refuse other tracks.
function matches(type, b) {
  const tag = (pos, str) => b.toString('latin1', pos, pos + str.length) === str;
  if (type === 'audio/wav') {
    if (b.length < 44 || !tag(0, 'RIFF') || b.readUInt32LE(4) + 8 !== b.length || !tag(8, 'WAVE')) return false;
    let fmt = false, data = false, pos = 12;
    for (let n = 0; pos + 8 <= b.length && n < 256; n++) {
      const size = b.readUInt32LE(pos + 4);
      if (pos + 8 + size > b.length) return false;
      if (tag(pos, 'fmt ')) { if (fmt || size < 16 || !b.readUInt16LE(pos + 10) || !b.readUInt32LE(pos + 12)) return false; fmt = true; }
      if (tag(pos, 'data')) { if (!fmt || !size || data) return false; data = true; }
      pos += 8 + size + (size % 2);
    }
    return fmt && data && pos === b.length;
  }
  if (type === 'audio/ogg') {
    if (b.length < 28 || !tag(0, 'OggS') || b[4] !== 0 || b[5] !== 2 || b[26] === 0) return false;
    const payload = 27 + b[26]; let end = payload;
    for (let i = 27; i < payload; i++) end += b[i];
    return end < b.length && (tag(payload, 'OpusHead') || tag(payload, '\x01vorbis')) && tag(end, 'OggS');
  }
  if (type === 'audio/webm') return tag(0, '\x1a\x45\xdf\xa3') &&
    b.subarray(4, 128).includes(Buffer.from('\x42\x82\x84webm', 'latin1')) && b.subarray(4, 512).includes(Buffer.from('18538067', 'hex'));
  if (type === 'audio/mp4') {
    if (b.length < 24 || !tag(4, 'ftyp')) return false;
    let pos = 0, moov = false, mdat = false;
    for (let n = 0; pos + 8 <= b.length && n < 8192; n++) {
      const size = b.readUInt32BE(pos) || b.length - pos;
      if (size < 8 || size > b.length - pos) return false; // no extended-size boxes in this small-file contract
      if (tag(pos + 4, 'moov') && size > 8) moov = true;
      if (tag(pos + 4, 'mdat') && size > 8) mdat = true;
      pos += size;
    }
    return moov && mdat && pos === b.length;
  }
  return false;
}
function speechText(text) {
  check(typeof text === 'string' && text.length <= maxSpeech && text.trim() && text.isWellFormed() &&
    Buffer.byteLength(text) <= maxSpeech && !credentialLike(text) && !/[\p{Cf}\p{Zl}\p{Zp}]/u.test(text) &&
    !/\p{Cc}/u.test(text.replace(/[\t\n\r]/g, '')));
  return text.trim();
}

// An uncooperative provider can't hold the live worker open. Don't permit
// overlapping calls to that registration until its actual invocation settles.
async function invoke(record, method, args, authority, verify) {
  const signal = AbortSignal.any([authority, AbortSignal.timeout(60_000)]);
  const lost = Promise.withResolvers();
  const stop = () => lost.resolve(false);
  signal.addEventListener('abort', stop, { once: true });
  try {
    verify(); check(!signal.aborted && !record.pending);
    record.pending = true;
    const call = (async () => {
      try { return { value: await method(Object.freeze({ ...args, signal })) }; }
      finally { record.pending = false; }
    })();
    const result = await Promise.race([call, lost.promise]);
    verify(); check(!signal.aborted && result !== false);
    return result.value;
  } catch { unavailable(); } // Never relay provider errors, paths, text, or secrets.
  finally { signal.removeEventListener('abort', stop); }
}

/** Internal port. One instance per exact live publication in one activation.
 * The caller (not the provider) must establish live job/branch/media authority. */
export function createFerryVoiceSession(manager) {
  const id = sessionId(manager);
  let record, snapshot, active, closed = false;
  function identity() {
    try { check(!closed && sessionId(manager) === id); }
    catch { closed = true; active?.abort(); unavailable(); }
  }
  function settings() {
    identity();
    const table = globalThis[registryKey]; check(table === undefined || table instanceof WeakMap);
    const candidate = table?.get(manager), next = candidate?.id === id ? candidate : undefined;
    if (!snapshot || next !== record) {
      record = next;
      snapshot = Object.freeze({ canTranscribe: !!next?.transcribe, canSynthesize: !!next?.synthesize, input: false, replyMode: 'off' });
    }
    return snapshot;
  }
  function configure(expected, change) {
    check(settings() === expected && !active && change && Object.keys(change).length === 1);
    if (Object.hasOwn(change, 'input')) check(expected.canTranscribe && typeof change.input === 'boolean');
    else check(Object.hasOwn(change, 'replyMode') && expected.canSynthesize && modes.includes(change.replyMode));
    return snapshot = Object.freeze({ ...expected, ...change });
  }
  function turn({ signal, isCurrent }) {
    const scope = settings(), provider = record;
    check(signal instanceof AbortSignal && !signal.aborted && !active && typeof isCurrent === 'function' && isCurrent() === true);
    const lifetime = active = new AbortController();
    const authority = AbortSignal.any([signal, lifetime.signal, ...(provider ? [provider.cancel.signal] : [])]);
    let voiceInput = false, attachments = 0, final = false, reading = false, failed = false;
    function verify() {
      try { check(!failed && !authority.aborted && active === lifetime && settings() === scope && isCurrent() === true); }
      catch { failed = true; unavailable(); }
    }
    return Object.freeze({
      canRequest: scope.canSynthesize && scope.replyMode !== 'off',
      // Call once per original admitted attachment, in order. A generic file
      // or filename alone never establishes voice provenance for mirror mode.
      async transcribe({ media_type, bytes }) {
        try {
          verify(); check(!reading && !final && ++attachments <= 16);
          const type = typeof media_type === 'string' ? media_type.toLowerCase() : '';
          if (!type.startsWith('audio/') || (!scope.input && scope.replyMode !== 'mirror')) return;
          if (!extensions.has(type) || !isUint8Array(bytes) || !bytes.byteLength || bytes.byteLength > maxAudio) {
            check(!scope.input); return;
          }
          const audio = boundedBytes(bytes);
          if (!matches(type, audio)) { check(!scope.input); return; }
          voiceInput = true;
          if (!scope.input) return;
          reading = true;
          try {
            const text = await invoke(provider, provider.transcribe, { media_type: type, bytes: audio }, authority, verify);
            verify(); return speechText(text);
          }
          finally { reading = false; }
        } catch { failed = true; unavailable(); }
      },
      // Only the final sanitized, positively attributed answer; no assistant
      // deltas, history, failure notices, tool arguments or hidden voice script.
      async synthesize(result, { explicit = false } = {}) {
        verify(); check(!final && !reading && typeof explicit === 'boolean'); final = true;
        if (result?.error || scope.replyMode === 'off' || !(explicit || scope.replyMode === 'always' || (scope.replyMode === 'mirror' && voiceInput))) return;
        const text = speechText(result?.text);
        check(!text.includes('<!--') && !/<\/?(?:think|thinking|reasoning)\b/i.test(text));
        const answer = await invoke(provider, provider.synthesize, { text }, authority, verify);
        verify();
        const type = answer?.media_type; check(extensions.has(type));
        const bytes = boundedBytes(answer.bytes); check(matches(type, bytes));
        verify(); return Object.freeze({ name: `ferry-voice.${extensions.get(type)}`, media_type: type, bytes });
      },
      assertCurrent: verify,
      close() { lifetime.abort(); if (active === lifetime) active = undefined; },
    });
  }
  return Object.freeze({ settings, configure, turn, close() { closed = true; active?.abort(); } });
}

// The Web turn owner supplies final visible blocks only AFTER stopped-message
// attribution, with its exact-branch proof still subscribed. This function has
// no port to publish or retry. Preserve other artifacts and the cleaned text.
export async function finalVoiceReply(voice, result, blocks, confirmed) {
  const current = () => { check(confirmed() === true); voice.assertCurrent(); };
  current();
  if (result.error || !result.text) return result;
  const files = result.files ?? [];
  try {
    const explicit = hasFerryVoiceAction(blocks.map(b => b.type === 'text' ? b.text : '').join('\n'));
    const audio = await voice.synthesize(result, { explicit });
    current(); if (!audio) return result;
    check(files.length < maxFiles && files.every(f => f.name !== audio.name) &&
      files.reduce((n, f) => n + f.blob.size, audio.bytes.length) <= maxBatch);
    return { ...result, files: [...files, { name: audio.name, blob: new Blob([audio.bytes], { type: audio.media_type }) }] };
  } catch {
    // Engine/encoding/capacity failure isn't a text failure. But contamination
    // or revocation during a slow callback cannot certify even a text fallback.
    current(); const text = result.text + '\n\n[No speech audio attached.]';
    return Buffer.byteLength(text) <= 64 * 1024 ? { ...result, text } : result;
  }
}
