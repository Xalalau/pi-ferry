// Same-profile private IPC. No Telegram credentials, polling, or caller-selected destination.
import net from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
export const socketPath = (agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent')) => join(agentDir, 'extensions', 'telegram', 'state', 'harness-alert.sock');

export function requestAlert(request, { signal, path = socketPath(), timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Error('Alert cancelled before delivery.'));
    const socket = net.createConnection(path);
    let data = '';
    const decoder = new StringDecoder('utf8');
    let done = false;
    const finish = (error, result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      socket.destroy();
      error ? reject(error) : resolve(result);
    };
    const abort = () => finish(Error('Alert cancelled; outcome may be unknown. Do not retry blindly.'));
    const timer = setTimeout(() => finish(Error('Alert delivery timed out; outcome may be unknown. Do not retry blindly.')), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    socket.on('connect', () => socket.write(JSON.stringify(request) + '\n'));
    socket.on('data', chunk => {
      data += decoder.write(chunk);
      if (Buffer.byteLength(data) > 8192) return finish(Error('Invalid alert receiver response.'));
      const end = data.indexOf('\n');
      if (end < 0) return;
      try {
        const result = JSON.parse(data.slice(0, end));
        if (!result.ok) return finish(Error(String(result.error || 'Alert failed.')));
        finish(null, result.value);
      } catch { finish(Error('Invalid alert receiver response.')); }
    });
    socket.on('error', () => finish(Error('Telegram receiver unavailable. Do not retry blindly after an uncertain send.')));
    socket.on('end', () => { if (!done) finish(Error('Telegram receiver closed before confirming delivery; outcome unknown.')); });
  });
}

export function registerAlertTool(pi, Type) {
  pi.registerTool({
    name: 'alert_user_telegram',
    label: 'Alert user on Telegram',
    description: 'Send an authorized alert to the owner Telegram chat selected through /sessions or /new. Available from any harness session; does not connect or change the destination. Returns confirmed delivery or an explicit failure; never blindly retry an unknown outcome.',
    promptSnippet: 'Send an authorized cross-session alert to the connected Telegram chat',
    promptGuidelines: ['Use alert_user_telegram only for user-authorized alerts. Never include credentials, hidden reasoning or unrelated sensitive information.'],
    parameters: Type.Object({
      text: Type.String({ minLength: 1, maxLength: 4000 }),
      title: Type.Optional(Type.String({ maxLength: 120 })),
    }),
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const sourceId = ctx.sessionManager.getSessionId();
      const value = await requestAlert({ id: `${sourceId}:${toolCallId}`, text: params.text, title: params.title, sourceId }, { signal });
      return { content: [{ type: 'text', text: value.duplicate ? 'Telegram alert already delivered (duplicate suppressed).' : 'Telegram alert delivered.' }], details: value };
    },
  });
}
