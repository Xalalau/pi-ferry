// Passive commands and a turn-scoped artifact tool; no token, SDK or transport on import.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readBridgeToken } from './local.mjs';
import { registerMediaTool } from './media-tool.mjs';

const service = Symbol.for('pi-ferry/live-pi-web/v1'); // Not the Telegram gateway or a session registry.
const warning = 'People allowed to send to this shared Ferry Agent can ask this Pi to use its tools and permissions. Answers and returned files can reveal its existing context. With media support, submitted files may reach the configured model and remain in Pi history. While it works, Ferry participants can watch its thinking, tool calls and tool output live. Ferry can create new Pi sessions in this workspace. The model, files, extensions and approvals are those of this Pi. Share only with people you trust to operate it. Telegram is not disconnected.';
const defaultOrigin = 'http://127.0.0.1:42817';
// Hidden turn context (a `ferry.context` custom message after the input). It stays in
// the transcript, so it names the Ferry message it belongs to rather than "this turn".
const routingNote = '[Ferry turn context] The message above came from the shared Ferry Agent timeline. Reply to it with your final answer here; the Ferry connector delivers it. Do not use Telegram or another transport to deliver a Ferry reply. For optional literal follow-ups, end your answer with a footer such as <!-- ferry_button [[{Details|Give more detail}]] -->. These notes apply only to that Ferry message.';
const voiceNote = 'A local speech provider is enabled for this Ferry prompt. To request audio of your visible final text, append <!-- ferry_voice --> on its own final line. Never claim audio was delivered, execute a voice command or contact another service.';
const outputNote = 'For files requested in THIS reply, write direct children of the private directory below, then call ferry_attach({paths:[absolute paths in order]}). A filename or text marker does not send bytes.\n[ferry_output_directory]\n';
const info = (ctx, text, level = 'info') => ctx.ui.notify(text, level);
const savedNote = 'Saved connection. To change the Ferry server or AI token, run /ferry-forget, then /ferry-connect again.';
const unusableNotice = 'The saved Ferry connection in this Pi profile is unusable and was ignored. Enter the Ferry server and token file again; a successful connection replaces it, or /ferry-forget removes it.';
const lanNotice = 'Unencrypted private network: the AI token and messages are visible to anyone able to intercept this connection. Prefer HTTPS.';
const defaultPorts = {
  async web() { return (await import('./live-pi-web.mjs')).pinnedLivePiWeb(); },
  async session(options) {
    const [{ createLivePiSession }, { runLivePiTurn }] = await Promise.all([import('./live-pi-session.mjs'), import('./live-pi-turn.mjs')]);
    return createLivePiSession({ ...options, runTurn: runLivePiTurn });
  },
  network: () => import('./live-transport.mjs'), token: readBridgeToken,
  async saved() { return (await import('./live-connection.mjs')).savedConnection(); },
  async worker(options) { return (await import('./worker.mjs')).runWorker(options); },
};
function exact(web, ctx) {
  const id = ctx.sessionManager.getSessionId(), w = web.findLive(id);
  // A session file or ID alone is not an attachment. This must be this Web process's live owner.
  return w && w.inner?.sessionManager === ctx.sessionManager && w.isAlive() && w.sessionId === id && w.cwd === ctx.cwd &&
    w.sessionFile === ctx.sessionManager.getSessionFile() && !w.isChatOnly() && !w.hasSuppressedCompletionNotifications() ? w : undefined;
}

export function registerFerryExtension(pi, ports = defaultPorts, host = globalThis) {
  let generation = {}, published, offeredOutput, declared = false;
  registerMediaTool(pi, () => offeredOutput, () => declared);
  const connected = a => a?.status === 'connected' && !a.controller.signal.aborted;
  const shared = state => state === 'shared' || state === 'selected';
  const matches = (a, ctx) => (a.owner === generation && a.ownerManager === ctx.sessionManager) ||
    (a.pi && shared(a.pi.publication(exact(a.web, ctx))));
  const retiredNotice = 'This session was withdrawn for this activation. To share it again, first end the activation with /ferry-disconnect in its owner or a shared session, then reconnect and explicitly share it.';
  function command(name, description, fn) {
    pi.registerCommand(name, { description, handler: async (args, ctx) => {
      if (!ctx.hasUI || typeof ctx.ui?.notify !== 'function') return;
      const templates = name === 'ferry-share' && args === 'templates';
      if (args.trim() && !templates) { info(ctx, `Use /${name} without arguments. Never paste the AI token into a command.`, 'warning'); return; }
      const g = generation, sm = ctx.sessionManager, id = sm.getSessionId();
      const current = () => g === generation && ctx.sessionManager === sm && sm.getSessionId() === id;
      try { await fn(ctx, current, templates); }
      catch { if (current()) info(ctx, 'Ferry operation not confirmed. Check the connection and the receipt before trying again.', 'error'); }
    } });
  }
  command('ferry-connect', 'Connect this Pi Web session to the shared Ferry Agent', async (ctx, current) => {
    if (host[service]) return info(ctx, 'A Ferry connection already exists or is starting in this Pi Web process. Use /ferry-status.');
    const a = { owner: generation, ownerManager: ctx.sessionManager, controller: new AbortController(), status: 'setting up', withdrawing: new WeakSet() };
    host[service] = a;
    const live = () => current() && host[service] === a && !a.controller.signal.aborted;
    let stage = 'Pi Web compatibility', remembered;
    const dispose = () => { if (host[service] === a) delete host[service]; };
    try {
      a.web = await ports.web(); if (!live()) return;
      const w = exact(a.web, ctx); if (!w) { info(ctx, 'Open a regular session in the supported Pi Web server. No session or token was opened.', 'warning'); return; }
      const inner = w.inner, same = () => live() && exact(a.web, ctx) === w && w.inner === inner;
      stage = 'Ferry Server origin';
      const net = await ports.network(); if (!live()) return;
      // A connection saved by an earlier confirmed registration replaces both
      // prompts, never the consent dialog. Anything unusable falls back to them.
      const store = await ports.saved(); if (!live()) return;
      const saved = await store.read(); if (!live()) return;
      let origin, token, tokenFile;
      if (saved.status === 'saved') { try { if (net.ferryOrigin(saved.origin) === saved.origin) remembered = saved; } catch { /* unusable */ } }
      if (!remembered && saved.status !== 'none') info(ctx, unusableNotice, 'warning');
      if (remembered) origin = remembered.origin;
      else {
        const address = await ctx.ui.input('Ferry Server origin (Enter for loopback)', defaultOrigin);
        if (address === undefined || !live()) return;
        origin = net.ferryOrigin(address.trim() || defaultOrigin);
      }
      const { protocol, hostname } = new URL(origin);
      const plainLAN = protocol === 'http:' && !hostname.startsWith('127.') && hostname !== '[::1]';
      const yes = await ctx.ui.confirm('Give Ferry access to this Pi session?', `${origin}\n\n${remembered ? savedNote + '\n\n' : ''}${warning}${plainLAN ? '\n\n' + lanNotice : ''}`);
      if (!yes || !same()) return;
      if (remembered) {
        // A token file still at the saved path wins (e.g. a regenerated token written
        // over it); otherwise, as after a container rebuild, use the saved copy.
        stage = 'private AI token file';
        tokenFile = remembered.tokenFile;
        try { token = await ports.token(tokenFile); } catch { token = remembered.token; }
        if (!same()) return;
      } else {
        stage = 'private AI token file';
        const defaultFile = join(homedir(), '.ferry-pi-private', 'bridge.token');
        const path = await ctx.ui.input('Path to the private AI token FILE, not the token (Enter for default)', defaultFile);
        if (path === undefined || !same()) return;
        tokenFile = path.trim() || defaultFile;
        token = await ports.token(tokenFile);
        if (!same()) return;
      }
      stage = 'Pi session publication';
      a.pi = await ports.session({ ...a.web, workspace: w.cwd });
      if (!same()) return;
      a.pi.publish(w); a.pi.attachPublished(w); published = { a, w };
      stage = 'AI token registration';
      const transport = net.liveBridgeTransport(origin, token), ready = Promise.withResolvers(); let first = true;
      const claim = async (body, signal, offer) => {
        const value = await transport.claim(body, signal, offer);
        if (first) {
          if (!same() || value?.job !== null || (value.media_version !== undefined && (!offer || value.media_version !== 1)) || !/^[0-9a-f]{32}$/.test(value?.generation) || !Number.isSafeInteger(value.queue_count) || value.queue_count < 0) throw Error('Unconfirmed registration.');
          first = false; a.media = value.media_version === 1; a.status = 'connected'; ready.resolve();
        }
        return value;
      };
      a.status = 'registering';
      a.done = ports.worker({ pi: a.pi, transport: { claim, attachment:transport.attachment, attachmentCheck:transport.attachmentCheck, result: transport.result, progress: transport.progress }, signal: a.controller.signal, respectSessionBusy: true })
        .catch(() => { a.failed = true; })
        .finally(async () => {
          ready.reject(Error('Worker stopped.')); a.status = 'disconnecting'; a.controller.abort();
          try { await a.pi.close(); }
          finally {
            const ours = host[service] === a; dispose();
            if (published?.a === a) published = undefined;
            if (ours && current()) {
              ctx.ui.setStatus?.('ferry', undefined);
              if (a.failed && !first) info(ctx, 'Ferry stopped: claim or publication unconfirmed. Check the receipt; nothing will be replayed.', 'warning');
            }
          }
        });
      void a.done.catch(() => {});
      await ready.promise;
      // Persist only what a confirmed registration just used, and only when it changed.
      // A failed save never affects the running connection.
      let note = '', unsaved = false;
      if (current() && (remembered?.origin !== origin || remembered?.tokenFile !== tokenFile || remembered?.token !== token)) {
        try { await store.save(origin, tokenFile, token); note = ' Saved this Ferry server and AI token in this Pi profile for the next /ferry-connect; /ferry-forget removes them.'; }
        catch { unsaved = true; }
      }
      if (same() && a.pi.publication(w) === 'selected') { ctx.ui.setStatus?.('ferry', 'Ferry: connected'); info(ctx, 'Connected. Open Agent in Ferry and send a message to this Pi session.' + note); }
      else if (note && current()) info(ctx, note.trim());
      if (unsaved && current()) info(ctx, 'Connected, but the Ferry server and AI token could not be saved in this Pi profile. The next /ferry-connect will ask for them again.', 'warning');
    } catch { if (current()) info(ctx, stage === 'Pi Web compatibility'
      ? 'Ferry could not connect (Pi Web compatibility). Could not bind this session to a single supported Pi Web runtime. No AI token was read or sent.'
      : remembered && stage === 'AI token registration'
      ? 'Ferry could not connect (AI token registration) with the saved connection. If the AI token was regenerated, write it to the saved token file and run /ferry-connect again. If the Ferry server moved, run /ferry-forget, then /ferry-connect.'
      : `Ferry could not connect (${stage}). Verify the Ferry address, AI token and file permissions. No automatic retry.`, 'error'); }
    finally { if (!a.done) { try { await a.pi?.close(); } finally { dispose(); } } }
  });
  command('ferry-status', 'Show the local Ferry connection without reading a token', async ctx => {
    const a = host[service];
    if (!a) return info(ctx, 'Ferry is disconnected.');
    if (!connected(a)) return info(ctx, `Ferry: ${a.status}.`);
    const state = a.pi.publication(exact(a.web, ctx));
    const description = state === 'selected' ? 'shared and selected' : state === 'shared' ? 'shared but not selected' : 'not shared';
    info(ctx, `Ferry: connected. This session is ${description}. Telegram is managed separately.`);
  });
  command('ferry-forget', 'Forget the saved Ferry server and AI token; a running connection stays up', async (ctx, current) => {
    const store = await ports.saved(), saved = await store.read();
    if (!current()) return;
    if (saved.status === 'none') return info(ctx, 'No Ferry connection is saved in this Pi profile. Nothing was removed.');
    const what = saved.status === 'saved' ? saved.origin : 'Unusable saved connection';
    if (!await ctx.ui.confirm('Forget the saved Ferry connection?', `${what}\n\nRemove the saved Ferry server and AI token from this Pi profile. The next /ferry-connect asks for the server and token file again. This does not disconnect a running Ferry connection (use /ferry-disconnect) and does not revoke the AI token in Ferry.`)) return;
    if (!current()) return;
    let removed;
    try { removed = await store.forget(); }
    catch { return info(ctx, `Could not remove the saved Ferry connection. Remove ${store.path} manually.`, 'error'); }
    info(ctx, removed ? 'Saved Ferry connection removed. Any running Ferry connection is unchanged.' : 'No Ferry connection is saved in this Pi profile. Nothing was removed.');
  });
  command('ferry-share', 'Offer this session in Ferry; use /ferry-share templates to manage optional template sharing', async (ctx, current, templates) => {
    const a = host[service]; if (!connected(a)) return info(ctx, 'Use /ferry-connect in the first Pi Web session.');
    const w = exact(a.web, ctx); if (!w) return info(ctx, 'This is not a shareable live Pi Web session.', 'warning');
    const inner = w.inner, state = a.pi.publication(w);
    if (templates) {
      if (!shared(state)) return info(ctx, 'Publish this session first. No templates were shared.');
      const same = () => current() && a === host[service] && connected(a) && exact(a.web, ctx) === w && w.inner === inner;
      const message = await a.pi.configureTemplates(w, ctx.ui, same);
      if (message && same()) info(ctx, message);
      return;
    }
    if (shared(state)) return info(ctx, 'This session is already shared. Optional: /ferry-share templates to manage which prompt templates Ferry may see.');
    if (state === 'retired') return info(ctx, retiredNotice, 'warning');
    if (state === 'stale') return info(ctx, 'Session identity changed. No new publication was granted.', 'warning');
    if (!await ctx.ui.confirm('Add this session to Ferry /sessions?', warning)) return;
    if (!current() || a !== host[service] || !connected(a) || exact(a.web, ctx) !== w || w.inner !== inner) return;
    a.pi.publish(w); published = { a, w }; info(ctx, 'Shared. Select this session through /sessions in Ferry.');
  });
  const disconnect = async (ctx, current) => {
    const a = host[service]; if (!a || !matches(a, ctx)) return info(ctx, 'No Ferry connection managed by this session.');
    if (!await ctx.ui.confirm('Disconnect Ferry?', 'Stop this activation and withdraw all its published sessions. Pi conversations and the Telegram connector are preserved.')) return;
    if (!current() || host[service] !== a || !matches(a, ctx)) return;
    a.status = 'disconnecting'; a.controller.abort(); await a.done;
    if (current()) info(ctx, 'Ferry disconnected. Pi sessions and Telegram are unchanged.');
  };
  command('ferry-disconnect', 'Stop only the Ferry receiver and withdraw its sessions', disconnect);
  command('ferry-unshare', 'Withdraw only this unselected session; keep the Ferry receiver running', async (ctx, current) => {
    const a = host[service];
    if (!connected(a)) return info(ctx, a ? `Ferry: ${a.status}. Nothing was withdrawn.` : 'Ferry is disconnected.');
    const w = exact(a.web, ctx);
    const refused = state => {
      if (state === 'selected') return info(ctx, 'This session is selected. Send /disconnect inside Ferry when idle with an empty queue and wait for its success receipt, or safely select another session there. Then run /ferry-unshare here.', 'warning');
      if (state === 'busy') return info(ctx, 'Withdrawal refused: work or a control is pending. Wait for it to settle and check /ferry-status.', 'warning');
      if (state === 'stale') return info(ctx, 'Session identity changed. Nothing was withdrawn.', 'warning');
      info(ctx, 'This session is not shared.');
    };
    const state = a.pi.withdrawal(w);
    if (state !== 'available') return refused(state);
    if (a.withdrawing.has(w)) return refused('busy');
    a.withdrawing.add(w);
    try {
      if (!await ctx.ui.confirm('Withdraw only this session from Ferry?', 'Other sessions and the receiver stay connected. Sharing this session again requires a new Ferry activation.')) return;
      if (!current() || host[service] !== a || !connected(a)) return;
      if (exact(a.web, ctx) !== w) return refused('stale');
      const result = a.pi.unpublish(w); // Recheck grant, selection and operation fences after the UI yield.
      if (result !== 'withdrawn') return refused(result);
      published = undefined; ctx.ui.setStatus?.('ferry', undefined);
      info(ctx, 'This session is no longer shared. The Ferry receiver and other shares are unchanged.');
    } finally { a.withdrawing.delete(w); }
  });
  pi.on('before_agent_start', async (event, ctx) => {
    offeredOutput = undefined;
    // Never edit event.systemPromptOptions here. Prompt sections and the declared
    // tool list must be the same for Ferry and ordinary turns of a session, or the
    // provider's prefix cache is invalidated near the start of every request.
    const a = host[service];
    let w;
    try { w = connected(a) ? exact(a.web, ctx) : undefined; declared = !!w && a.media === true && shared(a.pi.publication(w)); }
    catch { w = undefined; declared = false; }
    if (!w || event.messageType !== 'custom' || event.message?.customType !== 'ferry.input') return;
    const { isLivePiInput, liveOutputGrant, liveVoiceEnabled, recordLiveContext } = await import('./live-pi-turn.mjs');
    if (host[service] !== a || !connected(a) || exact(a.web, ctx) !== w || a.pi.publication(w) !== 'selected' || !isLivePiInput(w.inner, event.message)) return;
    const notes = [routingNote];
    if (liveVoiceEnabled(w.inner,event.message)) notes.push(voiceNote);
    const output = liveOutputGrant(w.inner,event.message);
    const offer = declared && output?.available() === true && event.systemPromptOptions.selectedTools.includes('ferry_attach');
    if (offer) notes.push(outputNote + JSON.stringify(output.dir));
    const content = notes.join('\n\n');
    // The turn observer accepts exactly this text, once, right after its own input.
    if (!recordLiveContext(w.inner, event.message, content)) return;
    if (offer) offeredOutput = output;
    return { message: { customType: 'ferry.context', content, display: false, details: { nonce: event.message.details.nonce } } };
  });
  pi.on('agent_end', () => { offeredOutput = undefined; });
  const invalidate = (_event, ctx) => {
    const ending = generation, a = host[service];
    generation = {}; offeredOutput = undefined; declared = false;
    // The setup owner fences startup. Once online it manages a process receiver:
    // its explicit disconnect still works, but after withdrawal its lifecycle
    // no longer owns anyone else's grant, worker or selected keepalive.
    if (a && ((a.owner === ending && !a.done) || (published?.a === a && a.pi.isPublished(published.w)) || a.pi?.isPublished(exact(a.web, ctx)))) {
      // Local lifecycle, including same-ID branch changes, must never silently retarget outstanding Ferry work.
      a.status = 'disconnecting'; a.controller.abort(); ctx.ui?.setStatus?.('ferry', undefined);
    }
    published = undefined;
  };
  for (const event of ['session_shutdown', 'session_before_switch', 'session_before_fork', 'session_before_tree']) pi.on(event, invalidate);
}
export default function ferryExtension(pi) { registerFerryExtension(pi); }
