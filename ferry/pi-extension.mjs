// Optional Pi extension. Registers operator commands only; no token, SDK or transport on import.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readBridgeToken } from './local.mjs';

const service = Symbol.for('pi-ferry/live-pi-web/v1'); // Not the Telegram gateway or a session registry.
const warning = 'People allowed to send to this shared Ferry Agent can ask this Pi to use its tools and permissions. Answers can reveal its existing context. Ferry can create new Pi sessions in this workspace. The model, files, extensions and approvals are those of this Pi. Share only with people you trust to operate it. Telegram is not disconnected.';
const defaultOrigin = 'http://127.0.0.1:42817';
const info = (ctx, text, level = 'info') => ctx.ui.notify(text, level);
const defaultPorts = {
  async web() { return (await import('./live-pi-web.mjs')).pinnedLivePiWeb(); },
  async session(options) {
    const [{ createLivePiSession }, { runLivePiTurn }] = await Promise.all([import('./live-pi-session.mjs'), import('./live-pi-turn.mjs')]);
    return createLivePiSession({ ...options, runTurn: runLivePiTurn });
  },
  network: () => import('./live-transport.mjs'), token: readBridgeToken,
  async worker(options) { return (await import('./worker.mjs')).runWorker(options); },
};
function exact(web, ctx) {
  const id = ctx.sessionManager.getSessionId(), w = web.findLive(id);
  // A session file or ID alone is not an attachment. This must be this Web process's live owner.
  return w && w.isAlive() && w.sessionId === id && w.cwd === ctx.cwd && w.sessionFile === ctx.sessionManager.getSessionFile() &&
    w.inner?.sessionManager.getSessionId() === id && !w.isChatOnly() && !w.hasSuppressedCompletionNotifications() ? w : undefined;
}

export function registerFerryExtension(pi, ports = defaultPorts, host = globalThis) {
  const instance = {}; let epoch = 0, published, last = 'Ferry is disconnected.';
  const notify = (ctx, text, level) => { last = text; info(ctx, text, level); };
  const matches = (a, ctx) => a.owner === instance || (a.web && a.pi?.isPublished(exact(a.web, ctx)));
  function command(name, description, fn) {
    pi.registerCommand(name, { description, handler: async (args, ctx) => {
      if (!ctx.hasUI || typeof ctx.ui?.notify !== 'function') return;
      if (args.trim()) { info(ctx, `Use /${name} without arguments. Never paste the AI token into a command.`, 'warning'); return; }
      const e = epoch, id = ctx.sessionManager.getSessionId();
      const current = () => e === epoch && ctx.sessionManager.getSessionId() === id;
      try { await fn(ctx, current); }
      catch { if (current()) notify(ctx, 'Ferry operation not confirmed. Check the connection and the receipt before trying again.', 'error'); }
    } });
  }
  command('ferry-connect', 'Connect this Pi Web session to the shared Ferry Agent', async (ctx, current) => {
    if (host[service]) return info(ctx, 'A Ferry connection already exists or is starting in this Pi Web process. Use /ferry-status.');
    const a = { owner: instance, controller: new AbortController(), status: 'setting up' }; host[service] = a;
    const live = () => current() && host[service] === a && !a.controller.signal.aborted;
    let stage = 'Pi Web compatibility';
    const dispose = () => { if (host[service] === a) delete host[service]; };
    try {
      a.web = await ports.web(); if (!live()) return;
      const w = exact(a.web, ctx); if (!w) { notify(ctx, 'Open a regular session in the supported Pi Web server. No session or token was opened.', 'warning'); return; }
      stage = 'Ferry Server origin';
      const net = await ports.network(); if (!live()) return;
      const address = await ctx.ui.input('Ferry Server origin (Enter for loopback)', defaultOrigin);
      if (address === undefined || !live()) return;
      const origin = net.ferryOrigin(address.trim() || defaultOrigin);
      const { protocol, hostname } = new URL(origin);
      const plainLAN = protocol === 'http:' && !hostname.startsWith('127.') && hostname !== '[::1]';
      const yes = await ctx.ui.confirm('Give Ferry access to this Pi session?', `${origin}\n\n${warning}${plainLAN ? '\n\nUnencrypted private network: the AI token and messages are visible to anyone able to intercept this connection. Prefer HTTPS.' : ''}`);
      if (!yes || !live() || exact(a.web, ctx) !== w) return;
      stage = 'private AI token file';
      const defaultFile = join(homedir(), '.ferry-pi-private', 'bridge.token');
      const path = await ctx.ui.input('Path to the private AI token FILE, not the token (Enter for default)', defaultFile);
      if (path === undefined || !live() || exact(a.web, ctx) !== w) return;
      const token = await ports.token(path.trim() || defaultFile);
      if (!live() || exact(a.web, ctx) !== w) return;
      stage = 'Pi session publication';
      a.pi = await ports.session({ ...a.web, workspace: w.cwd });
      if (!live() || exact(a.web, ctx) !== w) return;
      a.pi.publish(w); a.pi.attachPublished(w); published = { a, w };
      stage = 'AI token registration';
      const transport = net.liveBridgeTransport(origin, token), ready = Promise.withResolvers(); let first = true;
      const claim = async (body, signal) => {
        const value = await transport.claim(body, signal);
        if (first) {
          if (!live() || value?.job !== null || !/^[0-9a-f]{32}$/.test(value?.generation) || !Number.isSafeInteger(value.queue_count) || value.queue_count < 0) throw Error('Unconfirmed registration.');
          first = false; a.status = 'connected'; ready.resolve();
        }
        return value;
      };
      a.status = 'registering';
      a.done = ports.worker({ pi: a.pi, transport: { claim, result: transport.result }, signal: a.controller.signal, respectSessionBusy: true })
        .catch(() => { a.failed = true; })
        .finally(async () => {
          ready.reject(Error('Worker stopped.')); a.controller.abort();
          try { await a.pi.close(); }
          finally {
            const ours = host[service] === a; dispose();
            if (published?.a === a) published = undefined;
            if (ours && current()) {
              last = a.failed ? 'Ferry stopped: claim or publication unconfirmed. Check the receipt; nothing will be replayed.' : 'Ferry is disconnected.';
              ctx.ui.setStatus?.('ferry', undefined); if (a.failed && !first) info(ctx, last, 'warning');
            }
          }
        });
      void a.done.catch(() => {});
      await ready.promise;
      if (live()) { ctx.ui.setStatus?.('ferry', 'Ferry: connected'); notify(ctx, 'Connected. Open Agent in Ferry and send a message to this Pi session.'); }
    } catch { if (current()) notify(ctx, `Ferry could not connect (${stage}). Verify the Pi Web version, Ferry address, AI token and file permissions. No automatic retry.`, 'error'); }
    finally { if (!a.done) { try { await a.pi?.close(); } finally { dispose(); } } }
  });
  command('ferry-status', 'Show the local Ferry connection without reading a token', async ctx => {
    const a = host[service];
    if (!a) return info(ctx, last);
    const shared = a.web && a.pi?.isPublished(exact(a.web, ctx));
    info(ctx, `Ferry: ${a.status}. This session is ${shared ? 'shared' : 'not shared'}. Telegram is managed separately.`);
  });
  command('ferry-share', 'Offer this regular session in the connected Ferry session picker', async (ctx, current) => {
    const a = host[service]; if (a?.status !== 'connected') return info(ctx, 'Use /ferry-connect in the first Pi Web session.');
    const w = exact(a.web, ctx); if (!w) return info(ctx, 'This is not a shareable live Pi Web session.', 'warning');
    if (a.pi.isPublished(w)) return info(ctx, 'This session is already shared.');
    if (!await ctx.ui.confirm('Add this session to Ferry /sessions?', warning)) return;
    if (!current() || a !== host[service] || a.controller.signal.aborted || exact(a.web, ctx) !== w) return;
    a.pi.publish(w); published = { a, w }; notify(ctx, 'Shared. Select this session through /sessions in Ferry.');
  });
  const disconnect = async (ctx, current) => {
    const a = host[service]; if (!a || !matches(a, ctx)) return info(ctx, 'No Ferry connection managed by this session.');
    if (!await ctx.ui.confirm('Disconnect Ferry?', 'Stop this activation and withdraw all its published sessions. Pi conversations and the Telegram connector are preserved.')) return;
    if (!current() || host[service] !== a) return;
    a.status = 'disconnecting'; a.controller.abort(); await a.done;
    notify(ctx, 'Ferry disconnected. Pi sessions and Telegram are unchanged.');
  };
  command('ferry-disconnect', 'Stop only the Ferry receiver and withdraw its sessions', disconnect);
  command('ferry-unshare', 'Withdraw sharing by closing this Ferry activation', disconnect);
  pi.on('before_agent_start', async (event, ctx) => {
    if (event.messageType !== 'custom' || event.message?.customType !== 'ferry.input') return;
    const a = host[service]; if (a?.status !== 'connected') return;
    const { isLivePiInput } = await import('./live-pi-turn.mjs');
    const w = exact(a.web, ctx);
    if (!w || host[service] !== a || a.controller.signal.aborted || !a.pi.isPublished(w) || !isLivePiInput(w.inner, event.message)) return;
    event.systemPromptOptions.promptGuidelines.push('This input came from the shared Ferry Agent timeline. Reply with your final answer here; the Ferry connector delivers it. Do not use Telegram or another transport to deliver a Ferry reply. For optional literal follow-ups, end your answer with a footer such as <!-- ferry_button [[{Details|Give more detail}]] -->.');
  });
  const invalidate = (_event, ctx) => {
    epoch++;
    const a = host[service];
    if (a && (a.owner === instance || published?.a === a || (a.web && a.pi?.isPublished(exact(a.web, ctx))))) {
      // Local lifecycle, including same-ID branch changes, must never silently retarget outstanding Ferry work.
      a.status = 'disconnecting'; a.controller.abort(); ctx.ui?.setStatus?.('ferry', undefined);
    }
    published = undefined;
  };
  for (const event of ['session_shutdown', 'session_before_switch', 'session_before_fork', 'session_before_tree']) pi.on(event, invalidate);
}
export default function ferryExtension(pi) { registerFerryExtension(pi); }
