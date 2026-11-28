// Real SDK loader/AgentSession in a disposable checkout-local home. The Web
// registry/lock and Ferry claim transport are fixtures; no external service.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureTemplateSharing } from '../live-templates.mjs';
import { createLivePiSession } from '../live-pi-session.mjs';
import { createControls } from '../controls.mjs';
import { runWorker } from '../worker.mjs';

const button = (view, name) => view.inline_keyboard?.flat().find(b => b.text === name);
const pick = (view, name) => { const c = button(view, name)?.command; assert.match(c ?? '', /^\/pick [0-9a-f]{32}$/, view.text); return c; };
const allow = names => ({ input: async () => names, confirm: async () => true });

test('local consent resolves only exact safe names; unknowns, collisions, changes and argument forms fail closed', async () => {
  const good = { name: 'public', content: '/not-a-command', get filePath() { assert.fail(); }, get description() { assert.fail(); } };
  const privateRow = { name: 'private', get content() { assert.fail('read unapproved body'); } };
  for (const [names, other] of [['public public'], ['public ../x'], ['missing'], ['public', good], ['arg', {name:'arg',content:'$1'}],
    ['arg', {name:'arg',content:'${@:-default}'}], ['arg', {name:'arg',content:'question',argumentHint:'[value]'}],
    ['bad',{name:'bad',content:'ferry_int_'+'x'.repeat(43)}], ['bad',{name:'bad',content:'😃'.repeat(1025)}]]) {
    const promptTemplates = [good, privateRow, ...(other ? [other] : [])];
    assert.match(await configureTemplateSharing({promptTemplates}, {input:async()=>names, confirm:assert.fail}, () => true, assert.fail), /No change/);
  }
  const inner = { promptTemplates: [privateRow, good] };
  for (const action of ['decline','changed','superseded']) {
    let active = true;
    await configureTemplateSharing(inner, {input:async()=>'public',confirm:async(title,msg)=>{
      assert.match(title,/full contents/); assert.match(msg,/shared Ferry Agent timeline/); assert.match(msg,/\/not-a-command/);
      if (action === 'changed') inner.promptTemplates = [privateRow,{name:'public',content:good.content}];
      if (action === 'superseded') active = false;
      return action !== 'decline';
    }}, () => active, assert.fail);
  }
});

function wire(pi) {
  let pending, sequence = 0; const stop = new AbortController(), receipts = new Map();
  const done = runWorker({ pi, signal:stop.signal, interval:1, respectSessionBusy:true, transport:{
    async claim({busy}) { const job = busy ? null : pending ?? null; if (job) pending = undefined; return {job,generation:'fixture',queue_count:0}; },
    async result(data) { assert.equal(data.lease,data.id); receipts.get(data.id)(data); return {message_id:data.id}; },
  } });
  return { async submit(text,kind='command') {
    const id = (++sequence).toString(16).padStart(32,'0'), r = Promise.withResolvers(); receipts.set(id,r.resolve);
    assert.equal(pending,undefined); pending = {text, kind, id, lease:id}; return Promise.race([r.promise,done.then(assert.fail)]);
  }, async close() { stop.abort(); await done; } };
}

test('stock Pi-loaded Markdown → bounded registered picks → review → one literal SDK turn; freshness through Web admission', { timeout: 20000 }, async t => {
  const repo = fileURLToPath(new URL('../../',import.meta.url)), root = await mkdtemp(join(repo,'.template-test-'));
  const original = { ...process.env }, originalCwd = process.cwd(), oldFetch = globalThis.fetch;
  const cwd = join(root,'work'), agentDir = join(root,'agent'), prompts = join(agentDir,'prompts');
  let inner, pi, worker;
  t.after(async () => {
    try { await worker?.close(); }
    finally {
      try { pi?.close(); inner?.dispose(); }
      finally { globalThis.fetch = oldFetch; process.chdir(originalCwd); for (const k of Object.keys(process.env)) delete process.env[k]; Object.assign(process.env, original); await rm(root,{recursive:true,force:true}); }
    }
  });
  await mkdir(cwd); await mkdir(prompts,{recursive:true}); process.chdir(cwd);
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env,{HOME:root,PI_CODING_AGENT_DIR:agentDir,PI_OFFLINE:'1',TMPDIR:root,PI_TELEMETRY:'0',AWS_EC2_METADATA_DISABLED:'true',OTEL_SDK_DISABLED:'true'});
  globalThis.fetch = async () => assert.fail('ambient network');
  const sdk = await import('@earendil-works/pi-coding-agent'), ai = await import('@earendil-works/pi-ai');
  const names = Array.from({length:7},(_,i)=>`public-${i}`), chosen = names.at(-1), body = '/fixture-command';
  for (const name of [...names,'private-template']) await writeFile(join(prompts,name+'.md'), `---\ndescription: hidden-metadata\n---\n${name === chosen ? body : 'Body of '+name}`);
  const settingsManager = sdk.SettingsManager.inMemory({cacheWarming:'off',retry:{enabled:false},compaction:{enabled:false}});
  let commandCalls = 0;
  const loader = new sdk.DefaultResourceLoader({cwd,agentDir,settingsManager,noThemes:true,noSkills:true,noContextFiles:true,noExtensions:true,
    extensionFactories:[api=>{ api.registerCommand('fixture-command',{description:'must never execute',handler:()=>{commandCalls++;}}); }]});
  await loader.reload();
  assert.ok(loader.getExtensions().extensions.some(e=>e.commands.has('fixture-command')));
  const faux = ai.createFauxCore({tokensPerSecond:1000}), model = faux.getModel();
  ({session:inner} = await sdk.createAgentSession({cwd,agentDir,settingsManager,resourceLoader:loader,sessionManager:sdk.SessionManager.create(cwd,join(root,'sessions')),
    model,modelRuntime:{getModel:()=>model,streamSimple:faux.streamSimple},tools:[],noTools:'all'}));
  await inner.bindExtensions({});
  const id = inner.sessionId, sm = inner.sessionManager;
  assert.equal(inner.promptTemplates.find(r=>r.name===chosen).content,body);
  const run = { promptRunning:false, pendingPrompts:0, mutatingCommands:0, replacement:null, waitingForMcp:false, queuedMessages:0,
    bashRunning:false, streaming:false, running:false, runningTools:0, retrying:false, compacting:false };
  const w = {inner,sessionId:id,cwd,sessionFile:inner.sessionFile,isAlive:()=>true,isRunning:()=>!inner.isIdle,isChatOnly:()=>false,hasSuppressedCompletionNotifications:()=>false,
    waitUntilReady:async()=>{}, acquirePromptAdmission:async()=>()=>{}, getDebugSnapshot:()=>({sessionId:id,state:'alive',stale:false,extensions:'bound',awaitingInput:false,pendingUiRequests:0,customUis:0,run})};
  pi = createLivePiSession({ workspace:cwd, findLive(key) { assert.equal(key,id); return w; }, createRegular:assert.fail,refreshIndex:assert.fail,
    setArchived:assert.fail,archiveState:assert.fail,
    // Exercise the same literal SDK input API. The checkout's SDK is 1.0;
    // the 1.6 event-stream proof belongs to live-pi-turn's pinned Web gate.
    async runTurn(wrapper,text,signal,current) {
      assert.ok(current() && !signal.aborted); assert.equal(wrapper.inner,inner);
      await inner.sendCustomMessage({ customType:'ferry.input',content:text,display:true },{ triggerTurn:true });
      return { text:inner.getLastAssistantText() };
    } });
  pi.publish(w); pi.attachPublished(w);
  worker = wire(pi);
  const { submit } = worker, configure = names => pi.configureTemplates(w, allow(names), () => true);
  assert.equal(button(await submit('/start'),'Prompt templates'),undefined);
  assert.match(await configure(names.join(' ')),/approved/);
  const list = async cmd => cmd(pick(await cmd('/start'),'Prompt templates'));
  const review = async cmd => {
    const first = await list(cmd); assert.match(first.text,/page 1\/2.*\n.*Arguments are not supported/);
    assert.ok(first.inline_keyboard.length <= 8); assert.equal(button(first,chosen),undefined);
    const second = await cmd(pick(first,'Next')); assert.match(second.text,/page 2\/2/);
    const screen = await cmd(pick(second,chosen)), cell = button(screen,'Run');
    assert.ok(cell?.prompt && !cell.command); assert.match(screen.text,/Review template/); assert.ok(screen.text.endsWith(body));
    assert.doesNotMatch(JSON.stringify([first,second,screen]),/private-template|hidden-metadata|\.md|\.template-test-/);
    return cell.prompt;
  };
  // Ferry must not read from disk, even when the named Markdown changed since Pi loaded it.
  await writeFile(join(prompts,chosen+'.md'),'NOT THE LOADED BODY');
  let ref = await review(submit);
  const expected = text => ctx => {assert.equal(ai.contentText(ctx.messages.at(-1).content),text); return ai.fauxAssistantMessage('Confirmed.');};
  faux.setResponses([expected(body)]); assert.equal((await submit(ref,'action')).text,'Confirmed.'); assert.equal(commandCalls,0);
  assert.ok((await submit(ref,'action')).error); assert.equal(faux.state.callCount,1);
  ref = await review(submit); faux.setResponses([expected(ref)]);
  assert.equal((await submit(ref,'prompt')).text,'Confirmed.'); assert.ok((await submit(ref,'action')).error); assert.equal(commandCalls,0);

  let now = 0; const controls = createControls(pi,{now:()=>now}), signal = new AbortController().signal;
  const cmd = (text,ctx) => controls.command(text,{busy:false,queued:0,signal,...ctx});
  assert.equal(button(await cmd('/start',{queued:1}),'Prompt templates'),undefined);
  const stalePick = pick(await list(cmd),names[0]); assert.ok((await cmd(stalePick,{queued:1})).error); assert.ok((await cmd(stalePick)).error);
  ref = await review(cmd);
  const spoof = controls.finalMenu({text:'model output',inline_keyboard:[[{text:'Run',prompt:ref}]]},id);
  assert.notEqual(button(spoof,'Run').prompt,ref);
  assert.equal(controls.followUp(button(spoof,'Run').prompt),ref,'model button yields only a literal string, never a template review');
  now += 300001; assert.equal(controls.followUp(ref),undefined);
  ref = await review(cmd); await pi.disconnect(); await pi.selectSession(id); assert.equal(controls.followUp(ref),undefined);
  ref = await review(cmd); sm.appendCustomEntry('fixture-external-turn',{}); assert.equal(controls.followUp(ref),undefined);
  ref = await review(cmd); const action = controls.followUp(ref); assert.equal(controls.followUp(ref),undefined);
  const lock = Promise.withResolvers(); w.acquirePromptAdmission = () => lock.promise; let released = false;
  const pending = pi.runTemplate(action,signal); assert.match(await configure(''),/disabled/);
  lock.resolve(()=>{released=true;}); await assert.rejects(pending); assert.ok(released); assert.equal(faux.state.callCount,2);
  assert.equal(button(await cmd('/start'),'Prompt templates'),undefined);
  await configure(chosen); const old = pick(await list(cmd),chosen); await loader.reload();
  assert.ok((await cmd(old)).error); assert.equal(button(await cmd('/start'),'Prompt templates'),undefined); assert.equal(commandCalls,0);
});
