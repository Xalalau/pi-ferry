// Public pi-ferry/voice registration membrane. No imports: registering a local
// extension does not load a model, transport, settings, credentials or engine.
// This versioned rendezvous also works across native ESM / Pi loader copies.
const registryKey = Symbol.for('pi-ferry/local-speech-registrations/v1');
const check = ok => { if (!ok) throw Error('Ferry speech provider registration refused.'); };

/** Register callbacks for precisely this live session manager + session ID.
 * The caller owns local user consent and revocation; registration itself does
 * not enable transcription/synthesis. See docs/ferry-voice.md. */
export function registerFerrySpeechProvider(manager, provider) {
  const id = manager?.getSessionId?.();
  check(typeof manager === 'object' && typeof id === 'string' && id.length > 0 && id.length <= 256 && !/[^!-~]/.test(id));
  check(provider && typeof provider === 'object' && Object.keys(provider).every(k => ['localOnly', 'transcribe', 'synthesize'].includes(k)));
  const { localOnly, transcribe, synthesize } = provider;
  check(localOnly === true && (transcribe !== undefined || synthesize !== undefined) &&
    [transcribe, synthesize].every(fn => fn === undefined || typeof fn === 'function'));
  if (!Object.hasOwn(globalThis, registryKey)) Object.defineProperty(globalThis, registryKey, { value: new WeakMap() });
  const table = globalThis[registryKey];
  // No fallback chain or silent replacement of an operator-approved engine.
  check(table instanceof WeakMap && !table.has(manager));
  const cancel = new AbortController(), record = { id, transcribe, synthesize, cancel, pending: false };
  table.set(manager, record);
  return () => {
    if (table.get(manager) !== record) return;
    table.delete(manager); cancel.abort();
  };
}
