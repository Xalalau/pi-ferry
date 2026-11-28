// Additional opt-in: unmodified packaged Go server + installed snapshot + stock Web manager.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, readFile, realpath, stat, utimes, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { isAbsolute, join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { disposable, landlock, repo, sandbox, webArgs } from './live-pi-web-sandbox.mjs';
import { mediaBrowser } from './packaged-media-browser.mjs';

const run = promisify(execFile), setpriv = '/usr/bin/setpriv';
const safeLog = s => s.replace(/(?:ferry_int_)?[A-Za-z0-9_-]{43,}/g,'[redacted]');
const source = name => join(repo,'ferry','test',name);
async function unusedPort() {
  const probe = net.createServer().listen(0,'127.0.0.1'); await once(probe,'listening');
  const {port} = probe.address(); await new Promise(ok=>probe.close(ok)); return port;
}
function child(args,cwd,env,ipc = false) {
  const p = spawn(setpriv,args,{cwd,env,stdio:['ignore','pipe','pipe',...(ipc ? ['ipc'] : [])],timeout:200000,killSignal:'SIGKILL'});
  let out = ''; for (const stream of [p.stdout,p.stderr]) stream.on('data',b=>{ out = (out+b).slice(-8192); });
  const closed = once(p,'close'); void closed.catch(()=>{});
  return {p,closed,out:()=>out,async stop(){ if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL'); await closed; }};
}

test('installed Ferry extension: packaged Server receipts, normal Web tool turn, rotation and lost acknowledgement', {
  skip: process.env.FERRY_TEST_PACKAGED_WEB !== '1' && 'requires FERRY_TEST_PACKAGED_WEB=1, FERRY_BIN and FERRY_TEST_WEB_PACKAGE',
  timeout:220000,
}, async t => {
  const s = await sandbox(t,process.env.FERRY_TEST_WEB_PACKAGE), serverRoot = await disposable(t,'ferry-packaged-server-');
  assert.ok(isAbsolute(process.env.FERRY_BIN ?? ''),'FERRY_BIN must name an absolute packaged executable');
  const bin = await realpath(process.env.FERRY_BIN); assert.ok((await stat(bin)).isFile());
  const opts = {cwd:s.workspace, env:s.env, timeout:10000};
  const sibling = join(s.agentDir,'extensions','pi-telegram'); await mkdir(sibling,{mode:0o700,recursive:true});
  const entry = 'export default function(pi) { pi.registerCommand("telegram-sentinel", {handler() {}}); }\n';
  await writeFile(join(sibling,'index.ts'),entry,{mode:0o600});
  const config = join(sibling,'config.json'), bytes = '{"fixture":"not a credential"}\n';
  await writeFile(config,bytes,{mode:0o600}); await utimes(config,1,2);
  const installer = join(repo,'integrations/pi-ferry/install.mjs');
  const installFence = landlock(s.root,['ferry','host','dist/lib','node_modules/@sinclair/typebox','integrations/pi-ferry'].map(dir=>join(repo,dir)),
    [process.execPath,join(repo,'LICENSE'),join(repo,'package.json')]);
  const install = async (action,...pin) => JSON.parse((await run(setpriv,[...installFence,process.execPath,'--permission','--allow-fs-read=*',`--allow-fs-write=${s.agentDir}`,installer,action,'--agent-dir',s.agentDir,...pin],opts)).stdout);
  const inspected = await install('inspect'); assert.equal(inspected.occupied,false);
  const pin = ['--expect',inspected.sha256]; await install('install',...pin); await install('check',...pin);
  t.diagnostic(`Installed and verified ${inspected.files}-file snapshot, receipt SHA-256 ${inspected.sha256}.`);
  const fixture = 'packaged-pi-web-fixture.mjs';
  const withBrowser = process.env.FERRY_TEST_BROWSER_MEDIA === '1';
  const browserRoot = withBrowser && await disposable(t,'ferry-media-browser-');
  if (withBrowser) for (const key of ['FERRY_BROWSER_DRIVER','FERRY_CHROMIUM']) assert.ok(isAbsolute(process.env[key] || ''), `missing absolute ${key}`);
  for (const name of [fixture,'live-pi-web-session-fixture.mjs','packaged-media-model.mjs','packaged-media-voice.mjs','packaged-controls-fixture.mjs']) await copyFile(source(name),join(s.root,name));
  // A separate filesystem fence: Go cannot read the Pi profile; Web cannot read
  // Ferry's database, binary or this checkout (not even the extension source).
  const listener = join(serverRoot,'listener');
  await run('/usr/bin/cc',['-std=c11','-Wall','-Wextra','-Werror',source('packaged-pi-web-listener.c'),'-o',listener],
    {cwd:serverRoot,env:{HOME:serverRoot,TMPDIR:serverRoot,PATH:'/usr/bin:/bin'},timeout:10000});
  const port = await unusedPort(), address = `127.0.0.1:${port}`;
  const server = child([...landlock(serverRoot,[],[bin]),listener,bin,'-listen',address,'-data-dir',join(serverRoot,'data')],serverRoot,
    {HOME:serverRoot,TMPDIR:serverRoot,PATH:join(serverRoot,'no-executables'),TZ:'UTC'});
  let webChild;
  try {
    for (let i=0;!server.out().includes(`listening on ${address}\n`);i++) {
      assert.ok(i<250 && server.p.exitCode===null && server.p.signalCode===null,'owned Ferry bind failed: '+safeLog(server.out())); await delay(20);
    }
    const origin = 'http://'+address;
    webChild = child(webArgs(s,join(s.root,fixture),[],[],origin,join(repo,'ferry/pi-extension.mjs'),withBrowser ? 'browser-media' : 'text'),s.workspace,s.env,true);
    // Give the child connected TCP descriptors, never --allow-net. It cannot
    // select an address/port, resolve DNS, spawn tools or ask for a different fd.
    const brokerErrors = [], hotChoices = []; let dials = 0, browserResult, browserFailure, pendingStep;
    const writerStep = async name=>{
      assert.ok(!pendingStep); const {promise,resolve} = Promise.withResolvers(); pendingStep = {name,resolve};
      webChild.p.send({event:'web-writer-step',name});
      const model = await Promise.race([promise,webChild.closed.then(()=>{ throw Error('Web fixture step failed: '+safeLog(webChild.out()).slice(-1900)); })]);
      if (name==='addModel' || name==='replaceModel') { assert.match(model,/^hot-fixture\/sample-[a-f0-9]{24}$/); hotChoices.push(model); }
      else assert.equal(model,undefined);
      return model;
    };
    webChild.p.on('message',msg=>{
      if (withBrowser && pendingStep && msg?.event==='web-writer-confirmed' && msg.name===pendingStep.name) {
        pendingStep.resolve(msg.model); pendingStep=undefined; return;
      }
      if (withBrowser && !browserResult && msg?.event === 'media-browser-ready' && /^[a-f0-9]{32}$/.test(msg.timeline)) {
        browserResult = mediaBrowser(origin,msg.timeline,{PATH:'/usr/bin:/bin',HOME:browserRoot,TMPDIR:browserRoot,XDG_CONFIG_HOME:browserRoot,XDG_CACHE_HOME:browserRoot,LANG:'C.UTF-8'},browserRoot,writerStep).then(()=>{
          if (webChild.p.connected) webChild.p.send({event:'media-browser-complete'});
        },e=>{browserFailure=e; webChild.p.kill('SIGKILL');}); return;
      }
      if (!Number.isSafeInteger(msg) || msg!==++dials || dials>2000 || server.p.exitCode!==null || server.p.signalCode!==null) {
        brokerErrors.push('invalid dial or dead server'); webChild.p.kill('SIGKILL'); return;
      }
      const socket = net.connect({host:'127.0.0.1',port},()=>{
        webChild.p.send(msg,socket,err=>{ if (err) { socket.destroy(); brokerErrors.push('descriptor transfer failed'); } });
      });
      socket.once('error',()=>{brokerErrors.push('owned Ferry TCP dial failed'); webChild.p.kill('SIGKILL');});
    });
    const [code,signal] = await webChild.closed;
    await browserResult; if (browserFailure) throw browserFailure;
    if (withBrowser && code===0) { assert.ok(browserResult); t.diagnostic('Real Chromium Send: grouped caption + text/PNG/PDF and independent file-only send; actual Pi tool output downloaded. Native /settings → Local speech → enable STT + mirror; random PCM WAV Send, observed transcript in selected stock Pi, exact synthesized answer WAV downloaded. Synthetic speech provider only.'); t.diagnostic('Chromium phone: provider-qualified same-id switch, explicit shared directory and return switch. Desktop: externally busy queue, read-only model detail, refused writes, exact waiting prompt drained once. No real model endpoints.'); }
    if (withBrowser && code===0) { assert.equal(new Set(hotChoices).size,2); t.diagnostic(`Same Web runtime: registered and activated ${hotChoices[0]}; withdrew it, refused its stale Activate with ${hotChoices[1]} in its place, then removed the replacement. SDK model-change transcript verified.`); }
    assert.ok(code===0 && signal===null,`Web child failed (${code ?? signal}):\n${safeLog(webChild.out()).slice(-3500)}`);
    assert.deepEqual(brokerErrors,[]); assert.ok(dials>0); assert.doesNotMatch(webChild.out(),/ferry_int_/);
    assert.match(webChild.out(),/^PACKAGED_PI_WEB_OK$/m);
    assert.ok(server.p.exitCode===null && server.p.signalCode===null,'Ferry remained bound for all dials');
    await install('check',...pin);
    assert.equal(await readFile(join(sibling,'index.ts'),'utf8'),entry);
    const st = await stat(config); assert.equal(st.atimeMs,1000); assert.equal(st.mtimeMs,2000);
    assert.equal(await readFile(config,'utf8'),bytes);
    t.diagnostic('Installed snapshot with Telegram sentinel. Joined device: consent, read, one-shot follow-up, rotation (claimed → unknown, queued → cancelled), replacement activation, committed result with lost HTTP acknowledgement over TCP.');
  } finally { try { await webChild?.stop(); } finally { await server.stop(); } }
});
