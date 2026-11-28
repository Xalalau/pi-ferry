import { randomUUID } from 'node:crypto';

// A running session acknowledges enqueue; an idle run acknowledges its own message,
// not model completion. A lost acknowledgement is never a retry instruction.
export async function submitSessionPacket(session, content, { timeoutMs = 15000, report = () => {} } = {}) {
  const inner = session.inner;
  const id = randomUUID();
  const streaming = inner.isStreaming;
  const accepted = Promise.withResolvers();
  const off = inner.subscribe(event => {
    if (event.type === 'message_start' && event.message?.customType === 'telegram-navigation-handoff' && event.message.details?.handoffId === id) accepted.resolve();
  });
  const timer = setTimeout(() => accepted.reject(Error('SDK packet acceptance is unconfirmed; do not replay.')), timeoutMs);
  try {
    const run = inner.sendCustomMessage({ customType: 'telegram-navigation-handoff', content, display: true, details: { handoffId: id } }, { deliverAs: 'steer', triggerTurn: true });
    run.then(() => { if (streaming) accepted.resolve(); }, error => { accepted.reject(error); report(); });
    await accepted.promise;
  } finally { clearTimeout(timer); off(); }
}
