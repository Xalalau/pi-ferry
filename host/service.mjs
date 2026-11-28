// Explicit server lifecycle. Importing this module installs no extension and starts no receiver.
import { mkdirSync, readFileSync, writeFileSync, renameSync, lstatSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import telegram from '../dist/index.js';
import { createSettingsManager } from '../dist/lib/pi.js';
import * as paths from '../dist/lib/paths.js';
import { registerTelegramUpdateHandler } from '../dist/api/updates.js';
import { sendTelegramView } from '../dist/api/delivery.js';
import { createAlertLedger, GATEWAY_KEY, SESSION_ID } from './core.mjs';
import { socketPath } from './client.mjs';
import { listenAlerts } from './ipc.mjs';
import { createNativeHost, FORWARDED_EVENTS } from './native-host.mjs';
import { completeBotCommands, filterSessionGroup, sessionLabel } from './navigation.mjs';
import { ownerControls } from './owner-controls.mjs';
import { submitSessionPacket } from './handoff.mjs';

function readJson(path, missing) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return missing; throw Error('Invalid service metadata.'); }
}
function save(path, data) {
  const staging = `${path}.${randomUUID()}.tmp`;
  writeFileSync(staging, JSON.stringify(data) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(staging, path);
}

export async function startService({ sdk, sessions, workspace, alerts = false, processIdentity }) {
  if (!paths.managedLayout || !isAbsolute(workspace)) throw Error('Service requires managed layout and an absolute workspace.');
  if (globalThis[GATEWAY_KEY]) throw Error('Only one receiver per process.');
  const report = () => console.error('[telegram-service] Operation refused or unconfirmed. No payload logged.');
  const agentDir = paths.resolveAgentDir();
  const state = paths.resolveTelegramTempDir();
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const meta = lstatSync(state);
  if (!meta.isDirectory() || meta.uid !== process.getuid?.() || (meta.mode & 0o077)) throw Error('A private, service-owned state directory is required.');
  const file = name => join(state, `harness-${name}.json`);
  const ownerId = readJson(paths.resolveTelegramConfigPath(), {})?.profiles?.default?.allowedUserId;
  if (!Number.isSafeInteger(ownerId) || ownerId <= 0) throw Error('Pair the default profile before selecting service hosting.');
  let selection = readJson(file('selection'), null);
  if (selection && (selection.ownerId !== ownerId || !SESSION_ID.test(selection.id))) throw Error('Saved selection is not authorized.');
  let controller, runtime, unregister, closeIpc, ledger, nextBinding;
  let notice = '', switching = false, closing = false, stopped = false, tail = Promise.resolve();
  let connected = Promise.withResolvers();
  const bootId = randomUUID();
  const list = async category => {
    const rows = new Map(), excluded = new Set();
    for (const info of await sessions.list()) {
      if (typeof info.id !== 'string' || !SESSION_ID.test(info.id) || !info.cwd) continue;
      const live = sessions.get(info.id);
      if (['side','subagent'].includes(info.relation?.kind) || live?.isChatOnly() || live?.hasSuppressedCompletionNotifications()) excluded.add(info.id);
      rows.set(info.id, { ...rows.get(info.id), ...info, running: live?.isRunning() === true });
    }
    for (const id of excluded) rows.delete(id);
    const sorted = [...rows.values()].sort((a,b) => Date.parse(b.modified) - Date.parse(a.modified));
    return category ? filterSessionGroup(sorted, await sessions.archiveState(), category) : sorted;
  };
  const attachable = async (target, expectedId) => {
    if (!target || target.sessionId !== expectedId || target.isChatOnly() || target.hasSuppressedCompletionNotifications()) throw Error('Not an attachable session.');
    await target.waitUntilReady();
    if (!target.isAlive() || sessions.get(expectedId) !== target || !host.hasClient(expectedId)) throw Error('No live client binding.');
    return target;
  };
  const open = async info => {
    let target = sessions.get(info.id);
    if (!target?.isAlive()) {
      if (!info.path || await sessions.pathFor(info.id) !== info.path) throw Error('Saved session disappeared.');
      target = await sessions.open(info.id, info.path);
    }
    return attachable(target, info.id);
  };
  const send = (text, parseMode = 'plain') => { runtime.assertOwner(); return sendTelegramView({ text, parseMode }, { scope: { kind: 'instance' } }); };
  const reply = async (...args) => { if (!(await send(...args)).ok) throw Error('Native delivery unconfirmed.'); };
  const serial = job => {
    const run = tail.then(() => { if (closing || stopped) throw Error('Service stopping.'); return job(); });
    tail = run.catch(report); return run;
  };
  const connect = async () => { await runtime.start(); await host.connected(); connected.resolve(true); };
  const navigate = async (info, created) => {
    if (switching || stopped) throw Error('Navigation unavailable.');
    const source = host.binding?.session;
    const sourceName = sessionLabel(selection, source);
    if (!info && source?.isRunning()) throw Error('Disconnect requires an idle session.');
    const target = created || (info ? await open(info) : null);
    if (target && source?.sessionId === target.sessionId) { await reply(`Already connected to ${sessionLabel(info, target)}.`); return; }
    switching = true;
    try {
      runtime.assertOwner();
      if (info) await runtime.handoff();
      runtime.assertEmpty();
      if (!info && source?.isRunning()) throw Error('Source became busy.');
      await runtime.stop();
      // Recheck after poller drain: do not reload away a late native arrival.
      try { runtime.assertEmpty(); if (!info && source?.isRunning()) throw Error('Source became busy.'); }
      catch (error) { runtime.cancelHandoff(); await connect(); throw error; }
      try {
        nextBinding = target; connected = Promise.withResolvers();
        await controller.reload(); // Rebind only the memory-only transport, never the real source.
        const next = target ? { id: target.sessionId, ownerId, cwd: target.cwd, path: target.sessionFile, name: target.inner.sessionManager.getSessionName() || info.name } : null;
        await connect(); save(file('selection'), next); selection = next;
      } catch (error) { await stop('failed'); throw error; }
      if (!created) await reply(target ? `Connected to ${sessionLabel(info, target)}.` : `Disconnected from ${sourceName}. Conversation preserved. Use /sessions or /new.`);
    } finally { runtime?.cancelHandoff(); switching = false; }
  };
  const diagnostics = async verbose => {
    if (stopped) return 'Telegram service stopped.';
    await controller.prompt(`/telegram-status${verbose ? ' --debug' : ''}`, { expandPromptTemplates: true }); return notice;
  };
  const host = createNativeHost({ getSession: id => sessions.get(id), keepAlive: sessions.keepAlive?.bind(sessions), diagnostics, report,
    newSession: () => serial(async () => {
      const target = await sessions.create(host.binding?.session.cwd ?? workspace);
      await attachable(target, target.sessionId);
      await navigate({ id: target.sessionId }, target);
    }),
    navigate: ({ path }) => serial(async () => {
      const info = (await list()).find(row => row.path === path);
      if (!info) throw Error('Session path absent from host index.');
      await navigate(info);
    }),
  });
  const gateway = { forwardedEvents: FORWARDED_EVENTS, diagnostics,
    register: (...args) => closing || stopped ? undefined : host.register(...args),
    forward: (...args) => closing || stopped ? undefined : host.forward(...args),
  };
  globalThis[GATEWAY_KEY] = gateway;
  async function stop(status = 'stopped') {
    if (stopped) return;
    stopped = true; unregister?.(); ledger?.stop(); connected.resolve(false);
    // A refused or displaced boot must not overwrite the current owner's snapshot.
    try {
      runtime.assertOwner();
      if (readJson(file('status'), null)?.bootId === bootId) save(file('status'), { status, bootId });
    } catch { /* No current authority to publish. */ }
    try { try { await closeIpc?.(); } finally { await runtime?.stop(); } }
    finally {
      try { await controller?.extensionRunner?.emit({ type: 'session_shutdown', reason: 'reload' }); }
      finally { try { controller?.dispose(); } finally { host.stop(); } }
    }
  }
  try {
    if (selection) {
      const info = (await list()).find(row => row.id === selection.id);
      if (!info) throw Error('Saved selection is unavailable.');
      host.select(await open(info));
    }
    const settingsManager = sdk.SettingsManager.create(workspace, agentDir, { projectTrusted: false });
    if (settingsManager.isProjectTrusted?.() !== false) throw Error('SDK cannot isolate control runtime project trust.');
    const loader = new sdk.DefaultResourceLoader({ cwd: workspace, agentDir, settingsManager,
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [pi => {
        const started = connected;
        telegram(host.createApi(pi), cwd => createSettingsManager(cwd, { create: () => host.binding?.session.inner.settingsManager ?? settingsManager }), {
          ownerId, bind(port) { runtime = port; }, onStarted: () => started.promise,
          submit(content) { return submitSessionPacket(host.binding.session, content, { report }); },
          menu: completeBotCommands,
          menuRegistered: commands => save(file('menu'), { bootId, registeredAt: new Date().toISOString(), commands }),
        });
        pi.on('session_shutdown', () => { if (nextBinding !== undefined) { host.select(nextBinding); nextBinding = undefined; } });
        pi.on('input', () => ({ action: 'handled' }));
      }],
    });
    await loader.reload();
    if (loader.getExtensions().errors.length) throw Error('Control extension failed to load.');
    ({ session: controller } = await sdk.createAgentSession({ cwd: workspace, agentDir, settingsManager, resourceLoader: loader, sessionManager: sdk.SessionManager.inMemory(workspace), tools: [] }));
    await controller.bindExtensions({ mode: 'rpc', uiContext: { ...sdk.createNoopUIContext?.(), notify: value => { notice = String(value); }, setStatus() {}, setWidget() {}, confirm: async () => false, select: async () => undefined, theme: { fg: (_color, text) => text } }, onError: report });
    const controls = ownerControls({ ownerId, list, selected: () => selection, live: id => sessions.get(id), runtime: () => runtime, navigate, reply, report,
      enqueue: (job, description) => { void serial(job).catch(() => reply(`Navigation not confirmed (${description}). Check the source session and queue; do not resend automatically.`).catch(report)); },
    });
    unregister = registerTelegramUpdateHandler(async (...args) => { if (!host.isReady && !await connected.promise) return 'consume'; return controls(...args); });
    await connect();
    if (alerts) {
      ledger = createAlertLedger({ getSelection: () => !switching && host.isReady && selection, send,
        sourceLabel: async id => sessionLabel((await list()).find(row => row.id === id) || { id }, sessions.get(id)),
        loadAlerts: () => readJson(file('alerts'), []), saveAlerts: rows => save(file('alerts'), rows),
      });
      closeIpc = await listenAlerts(socketPath(agentDir), request => ledger.alert(request));
    }
    save(file('status'), { status: 'running', bootId, processIdentity, mode: 'native', profile: 'default', at: new Date().toISOString() });
    // Drain the current navigation before shutdown; it must not restart a stopped transport.
    let shutdown;
    return { diagnostics, stop() { closing = true; return shutdown ??= tail.then(() => stop()); } };
  } catch (error) { await stop('failed'); throw error; }
}
