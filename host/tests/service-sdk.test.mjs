// Optional SDK smoke. Real native admission and menus; fake session directory and HTTP only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import net from 'node:net';

test('one owned receiver can list, select, detach and create through confirmed native /new', { skip: !process.env.TELEGRAM_TEST_SDK, timeout: 45000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 's-')), workspace = join(dir, 'project');
  const agent = join(dir, 'a');
  Object.assign(process.env, { HOME: dir, PI_CODING_AGENT_DIR: agent, PI_TELEGRAM_LAYOUT: 'managed', TMPDIR: dir });
  const folder = join(agent, 'extensions', 'telegram');
  mkdirSync(folder, { recursive: true }); mkdirSync(join(workspace,'.pi/extensions'),{recursive:true});
  const leaked = join(dir,'unexpected-project-load');
  writeFileSync(join(workspace,'.pi/extensions/probe.ts'), `import {writeFileSync} from 'node:fs'; export default () => writeFileSync(${JSON.stringify(leaked)},'loaded');`);
  const owner = 17, bot = 31, token = [bot, 'synthetic'].join(':');
  writeFileSync(join(folder, 'config.json'), JSON.stringify({ profiles: { default: { botToken: token, botId: bot, botUsername: 'ExampleBot', allowedUserId: owner } } }));
  const originalConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function(...args) {
    const options = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (!(options?.path && !options.port) && !(typeof options === 'string' && options.startsWith('/'))) throw Error('TCP disabled in fixture.');
    return originalConnect.apply(this, args);
  };
  const originalFetch = globalThis.fetch;
  const sent = [], menus = [], updates = []; let poll, polls = 0, sequence = 10, overlap = false;
  const response = result => Response.json({ ok: true, result });
  globalThis.fetch = async (url, options) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.origin, 'https://api.telegram.org'); assert.ok(endpoint.pathname.startsWith(`/bot${token}/`));
    const method = endpoint.pathname.split('/').pop(), body = JSON.parse(options.body || '{}');
    if (method === 'getMe') return response({ id: bot, first_name: 'Fixture', username: 'ExampleBot', is_bot: true, has_topics_enabled: false });
    if (method === 'getUpdates') {
      if (!polls++) return response([]); // Bootstrap cursor probe, not an inbound delivery.
      if (poll) { overlap = true; throw Error('Concurrent synthetic poll'); }
      if (updates.length) return response(updates.splice(0));
      return new Promise((resolve,reject) => {
        const abort = () => { poll = null; reject(new DOMException('Stopped','AbortError')); };
        if (options.signal?.aborted) return abort();
        options.signal?.addEventListener('abort', abort, { once:true });
        poll = () => { poll = null; options.signal?.removeEventListener('abort', abort); resolve(response(updates.splice(0))); };
      });
    }
    if (method === 'setMyCommands') menus.push(body.commands);
    if (['sendMessage','sendRichMessage','editMessageText'].includes(method)) {
      const message_id = ++sequence;
      sent.push({ ...body, message_id }); return response({ message_id, chat: { id: owner, type:'private' }, date: 1, text: body.text || '' });
    }
    return response(true);
  };
  const update = data => { updates.push({ update_id: ++sequence, ...data }); poll?.(); };
  const from = { id: owner, is_bot:false, first_name:'Fixture' }, chat = { id:owner, type:'private' };
  const message = text => update({ message:{ text, from, chat, date:1, message_id:++sequence } });
  async function wait(check, phase) {
    for (let i=0; i<200; i++) { if (check()) return; await new Promise(resolve=>setTimeout(resolve,25)); }
    assert.fail(`Missing ${phase}: ${sent.map(row=>row.text).join('; ').slice(-1000)}`);
  }
  const created = new Map(); let service;
  try {
    const sdk = await import(pathToFileURL(process.env.TELEGRAM_TEST_SDK));
    const { startService } = await import('../service.mjs');
    const { default: client } = await import('../extension.mjs');
    const sessions = {
      list: () => [...created.values()].map(s => ({id:s.sessionId,cwd:workspace,path:s.sessionFile,name:'Fixture session',modified:new Date(0).toISOString()})),
      archiveState: () => ({}), get: id => created.get(id), pathFor:id=>created.get(id)?.sessionFile,
      open: () => assert.fail('Unexpected disk reopen'),
      async create() {
        const settingsManager = sdk.SettingsManager.create(workspace, agent, {projectTrusted:false});
        const loader = new sdk.DefaultResourceLoader({cwd:workspace, agentDir:agent, settingsManager, noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true,extensionFactories:[client]});
        await loader.reload();
        const {session:inner} = await sdk.createAgentSession({ cwd:workspace,agentDir:agent, resourceLoader:loader,settingsManager, sessionManager:sdk.SessionManager.create(workspace), tools:[] });
        const session = { inner, sessionId:inner.sessionId, cwd:workspace, sessionFile:inner.sessionFile, waitUntilReady:async()=>{}, isAlive:()=>true,isRunning:()=>false,isChatOnly:()=>false,hasSuppressedCompletionNotifications:()=>false };
        created.set(session.sessionId,session); await inner.bindExtensions({mode:'rpc'});
        return session;
      },
    };
    const { webDirectory } = await import('../web-directory.mjs');
    const directory = webDirectory({ listSaved:sessions.list, listLive:()=>[], findLive:sessions.get, resolveFile:sessions.pathFor,
      archiveState:sessions.archiveState, refreshIndex(){}, async openSession(_key,path,cwd) {
        assert.equal(path,''); assert.equal(cwd,workspace); return { session:await sessions.create() };
      },
    });
    service = await startService({sdk,sessions:directory,workspace});
    assert.ok(menus.at(-1).some(c=>c.command==='sessions')); assert.ok(!menus.at(-1).some(c=>c.command==='quit'));
    const saved = name => JSON.parse(readFileSync(join(folder,'state',`harness-${name}.json`)));
    assert.deepEqual(saved('menu').commands,menus.at(-1)); assert.equal(saved('menu').bootId,saved('status').bootId);
    assert.ok(!existsSync(join(folder,'state','harness-alert.sock')));
    assert.ok(!existsSync(leaked));
    const first = await sessions.create(); const selection = () => { try {return JSON.parse(readFileSync(join(folder,'state','harness-selection.json')));} catch {return undefined;} };
    message('/help'); await wait(()=>sent.some(x=>x.text?.includes('/sessions <ID>')), 'service help');
    assert.ok(sent.some(x=>x.text?.includes('/compact') && x.text?.includes('/settings')));
    assert.match(await service.diagnostics(true), /queued turns/i);
    message('/sessions'); await wait(()=>sent.some(x=>x.text?.includes('category')), 'category menu');
    message('1'); await wait(()=>sent.some(x=>x.text?.includes('Fixture session')), 'numbered listing');
    message('1'); await wait(()=>selection()?.id === first.sessionId, 'selection after removal');
    // Fake only the busy source's SDK enqueue ACK; real admission owns its receipts.
    const actualInner = first.inner, packets = [];
    first.isRunning = () => true;
    first.inner = new Proxy(actualInner, { get(target,key) {
      if (key === 'isStreaming') return true;
      if (key === 'sendCustomMessage') return async (message,options) => packets.push({message,options});
      const value = Reflect.get(target,key,target); return typeof value === 'function' ? value.bind(target) : value;
    } });
    message('/disconnect'); await wait(()=>sent.some(x=>x.text?.includes('Navigation not confirmed')), 'busy disconnect refusal');
    assert.equal(selection().id,first.sessionId);
    const second = await sessions.create();
    message('queued fixture'); message('/sessions active');
    await wait(()=>sent.some(x=>x.text?.includes('[running]')), 'list beside waiting work');
    message('/sessions ' + second.sessionId); await wait(()=>selection()?.id === second.sessionId, 'busy source handoff');
    assert.equal(packets.length,1); assert.match(JSON.stringify(packets[0].message.content),/queued fixture/);
    assert.equal(packets[0].options.deliverAs,'steer'); first.inner=actualInner;
    message('/disconnect'); await wait(()=>selection() === null, 'idle detach');
    const confirmation = x => x.reply_markup?.inline_keyboard?.flat().some(b=>b.text?.includes('Yes, start new'));
    message('/new'); await wait(()=>sent.some(confirmation), 'confirmation');
    const prompt = sent.findLast(confirmation);
    const data = prompt.reply_markup.inline_keyboard.flat().find(b=>b.text.includes('Yes, start new')).callback_data;
    update({callback_query:{id:'fixture-callback', from, chat_instance:'fixture', data, message:{ chat, from:{id:bot,is_bot:true}, date:1, message_id:prompt.message_id, text:prompt.text }}});
    await wait(()=>selection()?.id && selection().id !== first.sessionId,'independent new session');
    await wait(()=>sent.some(x=>x.text?.includes('New session started')), 'native settlement');
    const restored = sdk.SessionManager.open(created.get(selection().id).sessionFile);
    assert.equal(restored.getSessionId(),selection().id); assert.match(restored.getSessionName(), /^Telegram /);
    assert.equal(created.size,3); assert.equal(overlap,false); assert.ok(!existsSync(leaked));
    await service.stop(); assert.equal(saved('status').status,'stopped'); assert.equal(saved('status').bootId,saved('menu').bootId);
  } finally {
    await service?.stop(); for (const s of created.values()) s.inner.dispose();
    globalThis.fetch=originalFetch; net.Socket.prototype.connect=originalConnect;
    rmSync(dir,{recursive:true,force:true});
  }
});
