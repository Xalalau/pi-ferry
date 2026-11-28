// Common stock Web session oracle and deterministic provider for the two opt-in gates.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const marker = 'Disposable project context for the stock-Web verification.';
export const proof = 'This value came from the ordinary Pi read tool.';
export const remote = 'Inspect the fixture file.', follow = 'Give more detail.';
export const final = 'File checked.', detail = 'Follow-up stayed in the second Web session.';
export const firstOnly = 'First Web session private history.', secondOnly = 'Second Web session local history.';
export const workspace = process.cwd(), { HOME:root, PI_CODING_AGENT_DIR:agentDir } = process.env;
export const ferryNote = '[Ferry turn context] The message above came from the shared Ferry Agent timeline.';
const isFerryContext = m => m?.role === 'user' && Array.isArray(m.content) && m.content[0]?.type === 'text' && m.content[0].text.startsWith(ferryNote);
// The message a model request answers: a Ferry turn's hidden context follows its input.
export const lastInput = messages => messages.at(isFerryContext(messages.at(-1)) ? -2 : -1);
// System messages recorded on a session's branch: Pi folds them into the prompt head.
export const systemPatches = w => w.inner.sessionManager.getBranch().filter(e => e.type === 'message' && e.message.role === 'system').length;

export function prepareProfile(settings = {}, modelOptions = {}, twinProviders = false) {
  assert.ok(/^\/tmp\/ferry-live-pi-[A-Za-z0-9]+$/.test(root) && workspace === join(root,'project') && agentDir === join(root,'agent'));
  assert.equal(process.permission.has('net'),false);
  assert.equal(process.permission.has('child'),false);
  assert.throws(() => readFileSync('/etc/passwd'), { code:'EACCES' }); // Landlock, not a mock of fs
  writeFileSync(join(workspace,'AGENTS.md'),marker);
  writeFileSync(join(workspace,'proof.txt'),proof);
  // The browser gate needs two eligible SDK descriptors with the SAME id. Both endpoints
  // are inert; the simulator replaces only inference, never registry discovery or setModel.
  const provider = {baseUrl:'http://127.0.0.1:1/v1',api:'openai-completions',apiKey:'fixture-only',models:[{id:'stock-web-test',...modelOptions}]};
  const providers = twinProviders ? {'fixture-cloud':provider,'llama.cpp':provider} : {fixture:provider};
  writeFileSync(join(agentDir,'models.json'),JSON.stringify({providers}));
  writeFileSync(join(agentDir,'settings.json'),JSON.stringify({defaultProvider:twinProviders?'fixture-cloud':'fixture',defaultModel:'stock-web-test', retry:{enabled:false},cacheWarming:'off', ...settings}));
}

export async function until(check, description) {
  for (let i=0;i<500;i++) { const value = await check(); if (value) return value; await delay(10); }
  assert.fail(`Timed out: ${description}`);
}

export async function web(w,message) {
  await w.send({type:'prompt',message});
  await until(() => !w.isRunning() && w.getDebugSnapshot().run.mutatingCommands === 0,'Web command settled');
}

export async function sessions({pkg, runtime, sentinel = false, answerUI = (_w, e) => e.method === 'confirm' ? {confirmed:true} : {value:e.title.startsWith('Ferry AI token') ? '' : e.placeholder}}) {
  const {loadPiWeb} = await import(new URL('host/pi-web.mjs',runtime));
  const {pinnedLivePiWeb} = await import(new URL('ferry/live-pi-web.mjs',runtime));
  const {sdk, manager} = await loadPiWeb({pkg}); // Host loads the real Web runtime, independently of Ferry.
  const native = await pinnedLivePiWeb(); // The extension must rediscover that same owner without a package argument.
  const ai = await import(pathToFileURL(join(dirname(dirname(pkg)),'@earendil-works/pi-ai/dist/index.js')));
  assert.equal(sdk.getAgentDir(),agentDir);
  const first = (await manager.OF('control','',workspace)).session;
  const second = await native.createRegular(workspace);
  const wrappers = [first,second], logs = new Map(), calls = [], tools = new Map(), inners = new Map(), reads = [];
  function fakeInference(w, model, ctx, answer) {
    // A Ferry turn's hidden context follows its input; answer the input itself.
    const note = isFerryContext(ctx.messages.at(-1)), last = lastInput(ctx.messages), input = JSON.stringify(last.content);
    // 1.6 records section/tool patches as historical system messages. Use the
    // pinned AI library's own fold over the exact provider input to tell what
    // is CURRENT, not whether a prior shared turn used the guideline.
    calls.push({w,input,context:note,messages:JSON.stringify(ctx.messages),tools:ai.getCurrentTools(ctx.messages).map(t=>t.name),system:ai.getCurrentSystemPrompt(ctx.messages)});
    const toolCall = last.role === 'user' && input.includes(remote);
    const text = answer ?? (last.role === 'toolResult' ? final+'\n<!-- ferry_button [[{Details|'+follow+'}]] -->' : input.includes(follow) ? detail : 'Local turn complete.');
    const stream = ai.createAssistantMessageEventStream();
    const msg = { role:'assistant', provider:model.provider, api:model.api, model:model.id, timestamp:Date.now(),
      content:toolCall ? [{type:'toolCall',id:'fixture-read',name:'read',arguments:{path:'proof.txt'}}] : [{type:'text',text}],
      stopReason:toolCall?'toolUse':'stop', usage:{input:5,output:2,totalTokens:7,cacheRead:0,cacheWrite:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}} };
    stream.push({type:'start',partial:{...msg,content:[]}});
    stream.push({type:'done',reason:msg.stopReason,message:msg}); stream.end(); return stream;
  }
  for (const w of wrappers) {
    await w.waitUntilReady();
    assert.equal(w.cwd,workspace); assert.ok(w.isAlive() && !w.isChatOnly() && !w.hasSuppressedCompletionNotifications());
    assert.ok(w.inner instanceof sdk.AgentSession); assert.equal(w.inner.sessionManager.getSessionId(),w.sessionId);
    assert.equal(manager.hH(w.sessionId),w); assert.equal(native.findLive(w.sessionId),w);
    inners.set(w,w.inner); tools.set(w,w.inner.getActiveToolNames()); for (const name of ['read','bash','edit','write']) assert.ok(tools.get(w).includes(name));
    const {commands} = await w.send({type:'get_commands'});
    assert.deepEqual(commands.map(c=>c.name).filter(n=>n.startsWith('ferry-')).sort(),['ferry-connect','ferry-disconnect','ferry-forget','ferry-share','ferry-status','ferry-token','ferry-unshare']);
    assert.deepEqual(commands.map(c=>c.name).filter(n=>n.startsWith('telegram-')),sentinel ? ['telegram-sentinel'] : []);
    assert.equal(w.inner.model.id,'stock-web-test'); assert.ok(w.inner.systemPrompt.includes(marker));
    // Only the model stream is simulated. Pi owns the agent loop, tools, context, subscriptions and storage.
    w.inner.agent.streamFunction = (m,c) => fakeInference(w,m,c);
    const events = []; logs.set(w,events);
    w.onEvent(e => {
      if (e.toolName === 'read' && ['tool_execution_start','tool_execution_end'].includes(e.type)) reads.push([w.sessionId,e.type]);
      if (e.type === 'extension_ui_request') {
        events.push(e);
        if (e.method === 'input' || e.method === 'confirm') void w.send({type:'extension_ui_response',id:e.id,...answerUI(w,e)});
      }
    });
  }
  assert.notEqual(first.sessionId,second.sessionId);
  async function status(w,expected) {
    const start = logs.get(w).length; await web(w,'/ferry-status');
    assert.match(logs.get(w).slice(start).find(e=>e.method==='notify')?.message ?? '',expected);
  }
  return {native, sdk, manager, first, second, wrappers, logs, calls, tools, inners, reads, fakeInference, status};
}

export function checkVisible({manager,wrappers}) {
  assert.deepEqual(manager.Bp().map(r=>r.id).sort(),wrappers.map(w=>w.sessionId).sort()); // NOT includeTransient
  for (const w of wrappers) assert.ok(w.sessionFile.startsWith(agentDir+'/sessions/'));
}

export function checkedToolFollowup({calls, reads, second}, count) {
  assert.deepEqual(reads,[[second.sessionId,'tool_execution_start'],[second.sessionId,'tool_execution_end']]);
  const remoteCalls = calls.slice(count); assert.equal(remoteCalls.length,3,'one read, one answer, one follow-up');
  for (const call of remoteCalls) {
    assert.equal(call.w,second); assert.ok(call.messages.includes(secondOnly) && !call.messages.includes(firstOnly));
    assert.ok(call.system.includes(marker)); assert.ok(call.tools.includes('read'));
    assert.ok(!call.system.includes('shared Ferry Agent timeline'), 'Ferry guidance never patches the system prompt');
  }
  // Only the marked turn gets delivery guidance, as the hidden context after its input.
  assert.ok(remoteCalls[0].context && remoteCalls[0].messages.includes(ferryNote)); assert.ok(!remoteCalls[1].context);
  assert.ok(remoteCalls[2].context);
  // Prompt-cache stability: every request of this Ferry turn and its follow-up renders the same head.
  assert.equal(new Set(remoteCalls.map(call => JSON.stringify([call.system, call.tools]))).size, 1, 'same system prompt and tool list');
  assert.ok(remoteCalls[1].input.includes(proof)); assert.ok(remoteCalls[2].messages.includes(final) && remoteCalls[2].input.includes(follow));
}
