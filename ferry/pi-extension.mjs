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
const tokenPattern = /^ferry_int_[A-Za-z0-9_-]{43}$/;
const tokenTitle = 'Ferry AI token (paste the token from Ferry → Settings → Integrations)';
const lanNotice = 'Unencrypted private network: the AI token and messages are visible to anyone able to intercept this connection. Prefer HTTPS.';
const defaultPorts = {
  async web() { return (await import('./live-pi-web.mjs')).pinnedLivePiWeb(); },
  async session(options) {
    const [{ createLivePiSession }, { runLivePiTurn }] = await Promise.all([import('./live-pi-session.mjs'), import('./live-pi-turn.mjs')]);
    return createLivePiSession({ ...options, runTurn: runLivePiTurn });
  },
  network: () => import('./live-transport.mjs'), token: readBridgeToken,
  tokenPath: () => join(homedir(), '.ferry-pi-private', 'bridge.token'),
  async writeToken(path, token) { return (await import('./live-connection.mjs')).writeBridgeToken(path, token); },
  async saved() { return (await import('./live-connection.mjs')).savedConnection(); },
  async worker(options) { return (await import('./worker.mjs')).runWorker(options); },
  sleep: (ms, signal) => new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  }),
  now: () => performance.now(),
  // Retry 1 s, 2 s, 4 s … up to 10 s, from 1 s again after every registration. The cap
  // re-registers soon after Ferry's 15 s heartbeat window when the generation is unchanged.
  delays: { first: 1000, max: 10000, stable: 30000, watch: 2000 },
};
const noWeb = Symbol.for('pi-ferry/live-pi-web/unavailable'); // terminal `pi` or cron: never retry there
function exact(web, ctx) {
  const id = ctx.sessionManager.getSessionId(), w = web.findLive(id);
  // A session file or ID alone is not an attachment. This must be this Web process's live owner.
  return w && w.inner?.sessionManager === ctx.sessionManager && w.isAlive() && w.sessionId === id && w.cwd === ctx.cwd &&
    w.sessionFile === ctx.sessionManager.getSessionFile() && !w.isChatOnly() && !w.hasSuppressedCompletionNotifications() ? w : undefined;
}

export function registerFerryExtension(pi, ports = defaultPorts, host = globalThis) {
  let generation = {}, offeredOutput, declared = false;
  registerMediaTool(pi, () => offeredOutput, () => declared);
  const connected = a => a?.status === 'connected' && !a.controller.signal.aborted;
  const shared = state => state === 'shared' || state === 'selected';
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
  // Decided (Victor, 2026-11-28): once connected, the Pi Web process keeps serving
  // Ferry. One receiver per process survives generation changes (timeline clear,
  // AI off/on, token regeneration), lost connections and Pi session replacement,
  // and starts again after a Pi Web restart. Only /ferry-disconnect or /ferry-forget stop it.
  const fresh = (owner, ownerManager) => ({ owner, ownerManager, controller: new AbortController(), status: 'setting up', withdrawing: new WeakSet(), attempt: 0 });
  const dispose = a => { if (host[service] === a) delete host[service]; };
  function run(a, { cfg, wrapper, untested, persisted }) {
    const stop = a.controller.signal, d = { ...defaultPorts.delays, ...ports.delays };
    const now = ports.now ?? defaultPorts.now, sleep = ports.sleep ?? defaultPorts.sleep;
    const first = Promise.withResolvers(); let settled = false;
    const settle = value => { if (!settled) { settled = true; first.resolve(value); } };
    a.first = first.promise;
    let lastSaved = persisted ? JSON.stringify(persisted) : undefined;
    async function persist() {
      const json = JSON.stringify(cfg);
      if (json === lastSaved) return 'unchanged';
      try { await a.store.save(cfg); lastSaved = json; return 'saved'; } catch { return 'failed'; }
    }
    // Prefer the remembered session (its conversation), then any fresh Web session.
    async function attach(p) {
      let w = wrapper; wrapper = undefined;
      if (w) { p.publish(w); p.attachPublished(w); return w; }
      if (cfg.session) {
        try {
          w = a.web.findLive(cfg.session);
          if (!w?.isAlive?.() && cfg.sessionFile && typeof a.web.open === 'function') w = await a.web.open(cfg.session, cfg.sessionFile);
          await w?.waitUntilReady?.();
          if (w) { p.publish(w); p.attachPublished(w); return w; }
        } catch { /* deleted, moved or refused: start a new one */ }
      }
      await p.createSession();
      const created = a.web.findLive(p.info().id);
      if (!created) throw Error('No Ferry session.');
      return created;
    }
    function watch(p, attempt) {
      try {
        if (p.state() === 'unavailable') return attempt.abort(); // the selected session went away: rebuild
        const id = p.info().id;
        if (id === cfg.session) return;
        const w = id ? a.web.findLive(id) : undefined;
        cfg = { ...cfg, session: w ? id : null, sessionFile: w ? w.sessionFile : null };
        void persist();
      } catch { attempt.abort(); }
    }
    a.done = (async () => {
      let delay = d.first, everRegistered = false;
      try {
        // Consent with a saved connection turns the receiver on for later restarts right away.
        if (!untested) await persist();
        while (!stop.aborted) {
          a.attempt++; a.kicked = new AbortController();
          let stage = 'private AI token file', registeredAt, timer;
          const attempt = new AbortController(), signal = AbortSignal.any([stop, attempt.signal]);
          a.reconnect = () => { attempt.abort(); a.kicked.abort(); }; // e.g. after /ferry-token
          try {
            let token = cfg.token;
            if (!(untested && a.attempt === 1)) { try { token = await ports.token(cfg.tokenFile); } catch { /* use the saved copy */ } }
            stop.throwIfAborted();
            stage = 'Pi session publication'; a.status = 'attaching';
            const p = a.pi = await ports.session({ ...a.web, workspace: cfg.workspace });
            stop.throwIfAborted();
            const w = await attach(p);
            stage = 'AI token registration'; a.status = 'registering';
            const net = await ports.network(), transport = net.liveBridgeTransport(cfg.origin, token);
            const ready = Promise.withResolvers(); let firstClaim = true;
            const claim = async (body, s, offer) => {
              const value = await transport.claim(body, s, offer);
              if (firstClaim) {
                if (value?.job !== null || (value.media_version !== undefined && (!offer || value.media_version !== 1)) || !/^[0-9a-f]{32}$/.test(value?.generation) || !Number.isSafeInteger(value.queue_count) || value.queue_count < 0) throw Error('Unconfirmed registration.');
                firstClaim = false; a.media = value.media_version === 1; a.status = 'connected'; registeredAt = now(); ready.resolve();
              }
              return value;
            };
            const worker = Promise.resolve(ports.worker({ pi: p, signal, respectSessionBusy: true, transport: { claim, attachment: transport.attachment,
              attachmentCheck: transport.attachmentCheck, result: transport.result, progress: transport.progress } }));
            await Promise.race([ready.promise, worker.then(() => { throw Error('Worker stopped.'); })]);
            stage = 'connection';
            everRegistered = true; a.lastFailure = undefined; delay = d.first;
            cfg = { ...cfg, token, session: w.sessionId, sessionFile: w.sessionFile, enabled: true };
            const saved = await persist();
            settle({ status: 'connected', saved, wrapper: w });
            timer = setInterval(() => watch(p, attempt), d.watch);
            await worker;
          } catch { if (!stop.aborted) a.lastFailure = stage; }
          finally {
            clearInterval(timer); attempt.abort();
            try { await a.pi?.close(); } catch { /* already gone */ }
            a.pi = undefined; a.media = undefined;
          }
          if (stop.aborted) break;
          // A configuration typed just now that never registered is not retried or saved.
          if (untested && !everRegistered) return settle({ status: 'failed', stage: a.lastFailure });
          settle({ status: 'retrying', stage: a.lastFailure });
          a.status = 'reconnecting';
          const lived = registeredAt !== undefined && now() - registeredAt >= d.stable;
          const wait = lived ? d.first : delay;
          delay = lived ? d.first : Math.min(delay * 2, d.max);
          if (!a.kicked.signal.aborted) await sleep(wait, AbortSignal.any([stop, a.kicked.signal]));
          delay = a.kicked.signal.aborted ? d.first : delay;
        }
      } catch { /* never into Pi */ }
      finally { a.status = 'disconnecting'; settle({ status: 'stopped' }); dispose(a); }
    })();
  }
  async function autoStart() {
    if (host[service] || host[noWeb]) return;
    const a = fresh(undefined, undefined); host[service] = a; // synchronous: one receiver per process
    try {
      const store = await ports.saved(), saved = await store.read();
      if (saved.status !== 'saved' || saved.enabled !== true || !saved.workspace || a.controller.signal.aborted) return dispose(a);
      try { a.web = await ports.web(); } catch { host[noWeb] = true; return dispose(a); }
      if (a.controller.signal.aborted) return dispose(a);
      const { status: _, ...cfg } = saved;
      a.store = store; run(a, { cfg, persisted: cfg });
    } catch { dispose(a); }
  }
  const statusText = a => connected(a) ? 'Ferry: connected.' : `Ferry: ${a.status}${a.attempt > 1 ? ` (attempt ${a.attempt}${a.lastFailure ? `, last failure: ${a.lastFailure}` : ''})` : ''}.`;
  command('ferry-connect', 'Connect this Pi Web session to the shared Ferry Agent; it stays connected until /ferry-disconnect', async (ctx, current) => {
    const existing = host[service];
    if (existing) return info(ctx, `${statusText(existing)} The Ferry receiver of this Pi Web process is already running and reconnects by itself. Use /ferry-status, or /ferry-disconnect to stop it.`);
    const a = fresh(generation, ctx.sessionManager);
    host[service] = a;
    const live = () => current() && host[service] === a && !a.controller.signal.aborted;
    let stage = 'Pi Web compatibility', remembered, started = false;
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
      stage = 'private AI token file';
      if (remembered) {
        // A token file still at the saved path wins (e.g. a regenerated token written
        // over it); otherwise, as after a container rebuild, use the saved copy.
        tokenFile = remembered.tokenFile;
        try { token = await ports.token(tokenFile); } catch { token = remembered.token; }
      } else {
        // Ask for the token itself; it is kept in the fixed private token file. Enter
        // without a value uses a token already in that file.
        tokenFile = (ports.tokenPath ?? defaultPorts.tokenPath)();
        const typed = await ctx.ui.input(tokenTitle, 'ferry_int_…  (Enter to use the token already saved on this host)');
        if (typed === undefined || !same()) return;
        const value = typed.trim();
        if (value) {
          if (!tokenPattern.test(value)) { info(ctx, 'That is not a Ferry AI token (ferry_int_ followed by 43 characters). Nothing was saved.', 'warning'); return; }
          await (ports.writeToken ?? defaultPorts.writeToken)(tokenFile, value);
          token = value;
        } else token = await ports.token(tokenFile);
      }
      if (!same()) return;
      stage = 'AI token registration';
      a.store = store; started = true;
      const { status: _, ...persisted } = remembered ?? {};
      run(a, { cfg: { origin, tokenFile, token, workspace: w.cwd, session: w.sessionId, sessionFile: w.sessionFile, enabled: true },
        wrapper: w, untested: !remembered, persisted: remembered ? persisted : undefined });
      const outcome = await a.first;
      if (!current()) return;
      if (outcome.status === 'connected') {
        const where = outcome.wrapper === w ? 'this Pi session' : 'its Pi session';
        info(ctx, `Connected. Open Agent in Ferry and send a message to ${where}. Ferry reconnects by itself after drops, timeline clears and token changes, and after a Pi Web restart once a Pi Web session is open; /ferry-disconnect stops it.` +
          (outcome.saved === 'saved' && !remembered ? ' Saved this Ferry server and AI token in this Pi profile; /ferry-forget removes them.' : ''));
        if (outcome.saved === 'failed') info(ctx, 'Connected, but the Ferry server and AI token could not be saved in this Pi profile. Reconnection after a Pi Web restart needs /ferry-connect again.', 'warning');
      } else if (outcome.status === 'retrying') {
        info(ctx, `Ferry could not connect yet (${outcome.stage ?? 'connection'}) with the saved connection. It keeps retrying in the background; /ferry-status shows progress and /ferry-disconnect stops it. If the AI token was regenerated, write it to the saved token file. If the Ferry server moved, run /ferry-forget, then /ferry-connect.`, 'warning');
      } else if (outcome.status === 'failed') {
        info(ctx, `Ferry could not connect (${outcome.stage ?? stage}). Verify the Ferry address, AI token and file permissions. Nothing was saved.`, 'error');
      }
    } catch { if (current()) info(ctx, stage === 'Pi Web compatibility'
      ? 'Ferry could not connect (Pi Web compatibility). Could not bind this session to a single supported Pi Web runtime. No AI token was read or sent.'
      : `Ferry could not connect (${stage}). Verify the Ferry address, AI token and file permissions. Nothing was saved.`, 'error'); }
    finally { if (!started) dispose(a); }
  });
  command('ferry-status', 'Show the local Ferry connection without reading a token', async ctx => {
    const a = host[service];
    if (!a) return info(ctx, 'Ferry is disconnected.');
    if (!connected(a)) return info(ctx, `${statusText(a)} It reconnects by itself; /ferry-disconnect stops it.`);
    const state = a.pi.publication(exact(a.web, ctx));
    const description = state === 'selected' ? 'shared and selected' : state === 'shared' ? 'shared but not selected' : 'not shared';
    info(ctx, `Ferry: connected. This session is ${description}. Telegram is managed separately.`);
  });
  command('ferry-token', 'Replace the saved Ferry AI token (after regenerating it in Ferry); the receiver reconnects with it', async (ctx, current) => {
    const store = await ports.saved(), saved = await store.read();
    if (!current()) return;
    const typed = await ctx.ui.input(tokenTitle, 'ferry_int_…');
    if (typed === undefined || !current()) return;
    const value = typed.trim();
    if (!tokenPattern.test(value)) return info(ctx, 'That is not a Ferry AI token (ferry_int_ followed by 43 characters). Nothing was changed.', 'warning');
    const tokenFile = saved.status === 'saved' ? saved.tokenFile : (ports.tokenPath ?? defaultPorts.tokenPath)();
    try {
      await (ports.writeToken ?? defaultPorts.writeToken)(tokenFile, value);
      if (saved.status === 'saved') { const { status: _, ...cfg } = saved; await store.save({ ...cfg, token: value }); }
    } catch { return info(ctx, 'Could not save the AI token. Nothing was changed.', 'error'); }
    if (!current()) return;
    const a = host[service];
    if (a?.reconnect) { a.reconnect(); return info(ctx, 'AI token saved. The Ferry receiver is reconnecting with it now; /ferry-status shows the result.'); }
    info(ctx, saved.status === 'saved' ? 'AI token saved. Run /ferry-connect to connect with it.' : 'AI token saved. Run /ferry-connect and press Enter at the token prompt to use it.');
  });
  command('ferry-forget', 'Stop the Ferry receiver and forget the saved Ferry server and AI token', async (ctx, current) => {
    const store = await ports.saved(), saved = await store.read();
    if (!current()) return;
    if (saved.status === 'none' && !host[service]) return info(ctx, 'No Ferry connection is saved in this Pi profile. Nothing was removed.');
    const what = saved.status === 'saved' ? saved.origin : saved.status === 'none' ? 'Running Ferry receiver' : 'Unusable saved connection';
    if (!await ctx.ui.confirm('Forget the saved Ferry connection?', `${what}\n\nStop the Ferry receiver of this Pi Web process and remove the saved Ferry server and AI token from this Pi profile. The next /ferry-connect asks for the server and the AI token again. This does not revoke the AI token in Ferry.`)) return;
    if (!current()) return;
    const a = host[service];
    if (a) { a.controller.abort(); await a.done; dispose(a); }
    let removed;
    try { removed = await store.forget(); }
    catch { return info(ctx, `Could not remove the saved Ferry connection. Remove ${store.path} manually.`, 'error'); }
    if (current()) info(ctx, removed ? `Saved Ferry connection removed${a ? ' and the Ferry receiver stopped' : ''}.` : 'Ferry receiver stopped. No Ferry connection was saved in this Pi profile.');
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
    a.pi.publish(w); info(ctx, 'Shared. Select this session through /sessions in Ferry.');
  });
  // Any Pi Web session may stop the process receiver. It stays off, also after a
  // Pi Web restart, until /ferry-connect; the saved server and token are kept.
  command('ferry-disconnect', 'Stop the Ferry receiver of this Pi Web process; it stays off until /ferry-connect', async (ctx, current) => {
    const a = host[service]; if (!a) return info(ctx, 'Ferry is disconnected.');
    if (!await ctx.ui.confirm('Disconnect Ferry?', 'Stop the Ferry receiver of this Pi Web process and withdraw its published sessions. It stays off, also after Pi Web restarts, until /ferry-connect. Pi conversations, the saved Ferry server and token, and the Telegram connector are preserved.')) return;
    if (!current() || host[service] !== a) return;
    a.status = 'disconnecting'; a.controller.abort(); await a.done; dispose(a);
    try {
      const store = await ports.saved(), saved = await store.read();
      if (saved.status === 'saved' && saved.enabled === true) { const { status: _, ...cfg } = saved; await store.save({ ...cfg, enabled: false }); }
    } catch { /* the receiver is stopped either way */ }
    if (current()) info(ctx, 'Ferry disconnected. Pi sessions and Telegram are unchanged.');
  });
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
  // Local session lifecycle only resets this instance. The process receiver keeps
  // running: outstanding turns stay fenced by the live session and turn identity
  // checks, and the receiver rebuilds its attachment when the selected grant goes stale.
  const invalidate = () => { generation = {}; offeredOutput = undefined; declared = false; };
  for (const event of ['session_shutdown', 'session_before_switch', 'session_before_fork', 'session_before_tree']) pi.on(event, invalidate);
  // After a Pi Web restart the first session that loads brings the saved receiver back.
  pi.on('session_start', () => { void autoStart(); });
}
export default function ferryExtension(pi) { registerFerryExtension(pi); }
