import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeHost, FORWARDED_EVENTS } from '../native-host.mjs';
const ID1 = '11111111-1111-4111-8111-111111111111', ID2 = '22222222-2222-4222-8222-222222222222';
function api() {
  const handlers = new Map(), tools = new Map(), commands = new Map(), calls = [];
  let active = ['read'];
  return { handlers, tools, commands, calls,
    on(name, fn) { const list=handlers.get(name)||[];list.push(fn);handlers.set(name,list); return ()=>{}; },
    registerTool(def) { tools.set(def.name,def); if(def.exposure==='hidden') active=active.filter(n=>n!==def.name); else if(!active.includes(def.name))active.push(def.name); },
    registerCommand(name,def){commands.set(name,def);},
    sendUserMessage(...args){calls.push(args);}, getActiveTools(){return active;},setActiveTools(names){active=names;},
  };
}
function session(id) {
  const manager = { getSessionId:()=>id };
  return { sessionId:id,cwd:'/example',sessionFile:'/example/'+id+'.jsonl',isRunning:()=>false,
    inner:{sessionManager:manager, modelRuntime:{fixture:id},model:{id},pendingMessageCount:0,abort:()=>id,systemPrompt:'source prompt',settingsManager:{isProjectTrusted:()=>true}},
  };
}
function fixture() {
  const s1=session(ID1),s2=session(ID2),sessions=new Map([[ID1,s1],[ID2,s2]]), first=api(),second=api(),control=api(),starts=[],completed=[];
  const host=createNativeHost({getSession:id=>sessions.get(id),newSession:async()=>starts.push(true),navigate:async()=>{},afterUpdateCompleted:id=>completed.push(id),onStarted:()=>Promise.resolve(true),diagnostics:async()=> 'native diagnostics'});
  const statuses1=new Map(),statuses2=new Map();
  const c1={sessionManager:s1.inner.sessionManager,modelRegistry:{fixture:'sync-source1'},ui:{tag:'source1',setStatus:(k,v)=>statuses1.set(k,v)}},c2={sessionManager:s2.inner.sessionManager,modelRegistry:{fixture:'sync-source2'},ui:{tag:'source2',setStatus:(k,v)=>statuses2.set(k,v)}},cc={sessionManager:{getSessionId:()=> 'control'},ui:{tag:'control'}};
  host.register(first,c1);host.register(second,c2);host.select(s1);const native=host.createApi(control);
  return {host,native,control,first,second,c1,c2,cc,s1,s2,sessions,starts,completed,statuses1,statuses2};
}
test('selected source alone receives native sendUserMessage including attachments/options',async()=>{
  const f=fixture();await f.host.connected();const message=[{type:'text',text:'native'},{type:'image',data:'fixture',mimeType:'image/png'}],options={deliverAs:'followUp'};
  f.native.sendUserMessage(message,options);assert.deepEqual(f.first.calls,[[message,options]]);assert.equal(f.control.calls.length,0);assert.equal(f.second.calls.length,0);
});
test('all native events are intercepted once, not also registered on control',async()=>{
  const f=fixture();for(const name of FORWARDED_EVENTS)f.native.on(name,()=>{});assert.equal(f.control.handlers.size,0);
});
test('native lifecycle sees real selected identity, cwd, model runtime and original UI',async()=>{
  const f=fixture();let ctx;f.native.on('session_start',(_event,c)=>{ctx=c;});await f.control.handlers.get('session_start')[0]({},f.cc);
  assert.equal(ctx.sessionManager,f.s1.inner.sessionManager);assert.equal(ctx.cwd,'/example');assert.equal(ctx.modelRegistry,f.c1.modelRegistry);assert.equal(ctx.ui.tag,f.cc.ui.tag);assert.equal(ctx.abort(),ID1);
});
test('native context remains current when Web replaces its SDK inner runtime',async()=>{
  const f=fixture();let ctx;f.native.on('session_start',(_,c)=>{ctx=c;});await f.control.handlers.get('session_start')[0]({},f.cc);
  const replacement=session(ID1);replacement.inner.model={id:'new model'};f.sessions.set(ID1,replacement);assert.equal(ctx.model.id,'new model');assert.equal(ctx.sessionManager,replacement.inner.sessionManager);
});
test('source UI dialogs forward without replacing their exact IDs/context',async()=>{
  const f=fixture();let seen;f.native.on('ui_prompt_start',(event,ctx)=>{seen=[event,ctx.ui];});await f.host.connected();const event={type:'ui_prompt_start',id:'dialog-one',request:{method:'select',options:['A','B']}};await f.host.forward(ID1,event,f.c1);assert.equal(seen[0],event);assert.equal(seen[1].tag,f.c1.ui.tag);
});
test('input transformations and before-agent-start metadata return to the real SDK',async()=>{
  const f=fixture();f.native.on('input',()=>({action:'handled'}));f.native.on('before_agent_start',()=>({systemPrompt:'native context'}));await f.host.connected();assert.deepEqual(await f.host.forward(ID1,{type:'input'},f.c1),{action:'handled'});assert.equal((await f.host.forward(ID1,{type:'before_agent_start'},f.c1)).systemPrompt,'native context');
});
test('nonselected events have no native effect',async()=>{
  const f=fixture();let count=0;f.native.on('message_end',()=>{count++;});await f.host.connected();await f.host.forward(ID2,{type:'message_end'},f.c2);assert.equal(count,0);
});
test('buffer preserves final messages through native setup and synthesizes active run exactly once',async()=>{
  const f=fixture();f.s1.isRunning=()=>true;const seen=[];for(const name of ['agent_start','message_end'])f.native.on(name,event=>seen.push(event.type));await f.host.forward(ID1,{type:'message_end',message:{role:'assistant',content:[]}},f.c1);await f.host.connected();assert.deepEqual(seen,['agent_start','message_end']);
});
test('real buffered agent_start suppresses synthesized duplicate',async()=>{
  const f=fixture();f.s1.isRunning=()=>true;let count=0;f.native.on('agent_start',()=>{count++;});await f.host.forward(ID1,{type:'agent_start'},f.c1);await f.host.connected();assert.equal(count,1);
});
test('new connection restores native tools even if native availability suspended previous loadout',async()=>{
  const f=fixture();f.native.registerTool({name:'telegram_attach',parameters:{},execute:()=> 'native result'});f.first.setActiveTools(['read']);await f.host.connected();assert.ok(f.first.getActiveTools().includes('telegram_attach'));assert.equal(await f.first.tools.get('telegram_attach').execute('call',{},undefined,undefined,f.c1),'native result');
});
test('native tools are hidden and execution-blocked outside selected source',async()=>{
  const f=fixture();f.native.registerTool({name:'telegram_attach',parameters:{},execute:()=>{throw Error('should not execute');}});await f.host.connected();assert.equal(f.second.tools.get('telegram_attach').exposure,'hidden');await assert.rejects(f.second.tools.get('telegram_attach').execute(),/not the active/);
});
test('old tools invoke current native definitions after a reconnect',async()=>{
  const f=fixture();f.native.registerTool({name:'telegram_attach',parameters:{},execute:()=> 'old'});const oldProxy=f.first.tools.get('telegram_attach');const next=f.host.createApi(api());next.registerTool({name:'telegram_attach',parameters:{},execute:()=> 'current'});await f.host.connected();assert.equal(await oldProxy.execute('id',{},undefined,undefined,f.c1),'current');
});
test('previous native API generation cannot submit to a newly selected source',async()=>{
  const f=fixture();f.host.select(f.s2);assert.throws(()=>f.native.sendUserMessage('wrong target'),/Stale/);assert.equal(f.second.calls.length,0);
});
test('lost selected wrapper cannot redirect a prompt into the control runtime', async()=>{
  const f=fixture(); await f.host.connected();
  const unregister=f.host.register(f.first,f.c1); unregister();
  assert.equal(f.host.hasClient(ID1),false);
  assert.throws(()=>f.native.sendUserMessage('lost binding'),/unavailable/);
  assert.equal(f.control.calls.length,0);
});
test('a replaced client cannot forward queued or live events for the same session ID', async () => {
  const f=fixture(), next=api(), seen=[];
  f.native.on('message_end', e => seen.push(e.message));
  await f.host.forward(ID1,{type:'message_end',message:'old buffered'},f.c1,f.first);
  const release=f.host.register(next,f.c1); await f.host.connected();
  await f.host.forward(ID1,{type:'message_end',message:'old live'},f.c1,f.first);
  await f.host.forward(ID1,{type:'message_end',message:'new'},f.c1,next);
  release(); await f.host.forward(ID1,{type:'message_end',message:'released'},f.c1,next);
  assert.deepEqual(seen,['new']);
});
test('old generation is rejected even when reselecting same Web session',async()=>{
  const f=fixture();f.host.createApi(api());assert.throws(()=>f.native.sendUserMessage('stale'),/Stale/);
});
test('native /new is real session creation through projected command context',async()=>{
  const f=fixture();f.native.registerCommand('fixture-new',{handler:async(_,ctx)=>ctx.newSession()});assert.deepEqual(await f.control.commands.get('fixture-new').handler('',f.cc),{cancelled:false});assert.equal(f.starts.length,1);
});
test('source native slash commands run only for selected source; diagnostics remain available to all',async()=>{
  const f=fixture();f.native.registerCommand('telegram-status',{handler:()=>{}});f.native.registerCommand('telegram-connect',{handler:()=> 'native'});await assert.rejects(f.second.commands.get('telegram-connect').handler('',f.c2),/Select this session/);let output;await f.second.commands.get('telegram-status').handler('',{...f.c2,ui:{notify:text=>{output=text;}}});assert.equal(output,'native diagnostics');
});
test('every local source gets a selection-aware Telegram status on registration',()=>{
  const f=fixture();assert.match(f.statuses1.get('telegram'),/connecting/);assert.match(f.statuses2.get('telegram'),/not connected/);
});
test('native lifecycle status reaches the selected local UI even with a headless control context',async()=>{
  const f=fixture();f.native.on('session_start',(_,ctx)=>{assert.equal(ctx.ui.theme.fg('accent','text'),'text');ctx.ui.setStatus('telegram','telegram connected');});await f.control.handlers.get('session_start')[0]({},f.cc);assert.equal(f.statuses1.get('telegram'),'telegram connected');assert.match(f.statuses2.get('telegram'),/not connected/);
});
test('native disconnection and error states are not replaced by a synthetic connected label',async()=>{
  const f=fixture();f.native.on('session_start',(_,ctx)=>ctx.ui.setStatus('telegram','telegram disconnected'));await f.control.handlers.get('session_start')[0]({},f.cc);await f.host.connected();assert.equal(f.statuses1.get('telegram'),'telegram disconnected');
});
test('selection change clears previous connected status and rejects old status callbacks',async()=>{
  const f=fixture();let ctx;f.native.on('session_start',(_,c)=>{ctx=c;});await f.control.handlers.get('session_start')[0]({},f.cc);ctx.ui.setStatus('telegram','telegram connected');f.host.select(f.s2);ctx.ui.setStatus('telegram','late connected');assert.match(f.statuses1.get('telegram'),/not connected/);assert.match(f.statuses2.get('telegram'),/connecting/);
});
test('reloaded local UI receives cached native status immediately',async()=>{
  const f=fixture();f.native.on('session_start',(_,ctx)=>ctx.ui.setStatus('telegram','telegram connected'));await f.control.handlers.get('session_start')[0]({},f.cc);const statuses=new Map();f.host.register(f.first,{...f.c1,ui:{setStatus:(key,text)=>statuses.set(key,text)}});assert.equal(statuses.get('telegram'),'telegram connected');
});
test('non-Telegram status keys and ordinary UI method receivers are preserved',async()=>{
 const f=fixture();f.cc.ui.select=function(){return this.tag;};let ctx;f.native.on('session_start',(_,c)=>{ctx=c;});await f.control.handlers.get('session_start')[0]({},f.cc);assert.equal(ctx.ui.select(),'control');await f.host.connected();let key;f.cc.ui.setStatus=(name)=>{key=name;};ctx.ui.setStatus('other','keep');assert.equal(key,'other');
});
test('stand-down hides native tools and invalidates outstanding native callbacks',async()=>{
  const f=fixture();f.native.registerTool({name:'telegram_attach',parameters:{},execute:()=>{}});await f.host.connected();f.host.stop();assert.equal(f.first.tools.get('telegram_attach').exposure,'hidden');assert.throws(()=>f.native.sendUserMessage('after stop'),/Stale/);
});
