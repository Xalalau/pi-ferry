import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { runWorker } from '../worker.mjs';
import { createControls } from '../controls.mjs';
import { controlCommand } from '../views.mjs';
const key=()=>randomBytes(16).toString('hex');

// In-memory Ferry protocol fixture. Simulates receipts/claim classes, never a Telegram update stream.
function run(pi, t, ack = async () => {}) {
  const jobs=[], receipts=new Map(), claims=[], stop=new AbortController();
  let claimedControl;
  const done=runWorker({pi, signal:stop.signal,interval:1, transport:{
    async claim(data) {
      assert.equal(data.controls_version,2); claims.push(data);
      const i=jobs.findIndex(({job})=>!claimedControl && (!data.busy || job.kind==='command' && job.text!=='/continue'));
      const r=i===-1?{job:null,queue_count:0}:jobs.splice(i,1)[0];
      if (r.job?.kind==='command' && r.job.text!=='/continue') claimedControl=r.job.id;
      return {generation:'test',...r};
    }, async result(data) {
      const r=receipts.get(data.id); assert.equal(r.lease,data.lease); assert.equal(data.generation,'test');
      if (data.id===claimedControl) claimedControl=undefined;
      r.resolve(data); await ack(data); return {message_id:key()};
    },
  }});
  t.after(async()=>{stop.abort();await done;});
  return {claims, submit(text,{kind='command',queued=0,ready,cleared}={}) {
    const id=key(),lease=key(), receipt=Promise.withResolvers(); receipts.set(id,{...receipt,lease});
    jobs.push({job:{id,lease,kind,text},queue_count:queued,queue_ready_count:ready,cleared_count:cleared}); return Promise.race([receipt.promise,done.then(()=>assert.fail('worker exited early'))]);
  }};
}

test('wire: continuation uses native literal and exclusive turn lane; next never invents a turn; clear is server-only', {timeout:4000},async t=>{
  const started=Promise.withResolvers(); let aborts=0, busy=false, selected='fixture-session'; const inputs=[];
  const pi={info:()=>({id:selected}), state:()=>selected===null?'detached':busy?'busy':'idle',
    async disconnect(){selected=null;}, async run(text,signal){
      inputs.push(text);
      if (text==='continue') {busy=true;started.resolve();await new Promise(ok=>signal.addEventListener('abort',ok,{once:true}));busy=false;aborts++;return {text:'interrupted',error:true,interrupted:true};}
      return {text:'OK'};
    }};
  const {submit,claims}=run(pi,t); const continuation=submit('/continue'); await started.promise;
  assert.match((await submit('/next',{queued:0})).text,/empty/); assert.equal(aborts,0);
  assert.match((await submit('/next',{queued:3,ready:0})).text,/no runnable.*3 waiting/is); assert.equal(aborts,0);
  const queue=await submit('/queue',{queued:1});assert.match(queue.text,/Type \/queue clear/);assert.ok(!queue.inline_keyboard.flat().some(b=>['/queue clear','/next'].includes(b.command)));
  assert.match((await submit('/queue clear',{cleared:1})).text,/Cleared waiting turns: 1/);assert.equal(aborts,0);
  assert.match((await submit('/new',{queued:1})).text,/Idle session/);
  assert.match((await submit('/next',{queued:1})).text,/Local turn interrupted/); assert.ok((await continuation).error);assert.equal(aborts,1);
  await submit('next admitted prompt',{kind:'prompt'}); assert.deepEqual(inputs,['continue','next admitted prompt']);
  assert.match((await submit('/stop')).text,/not reported/); assert.match((await submit('/stop',{cleared:0})).text,/Cleared waiting turns: 0/);
  await submit('/disconnect'); assert.match((await submit('/continue')).text,/No selected/); assert.ok((await submit('/new',{kind:'prompt'})).error);
  assert.equal(inputs.length,2); assert.ok(claims.some(c=>c.busy));assert.equal(new Set(claims.map(c=>c.client_id)).size,1);
});

test('settled publication in flight is not redispatched or mistaken for an overlapping command', {timeout:4000}, async t=>{
  const gate=Promise.withResolvers(), overlapping=Promise.withResolvers(), drained=Promise.withResolvers();
  let first=true, pending=0;
  const {submit,claims}=run({info:()=>({}),state:()=> 'idle', holdControl() {
    if (++pending===2) overlapping.resolve();
    return () => { if (--pending===0) drained.resolve(); };
  }},t, async()=>{assert.ok(pending>0); if(first){first=false;await gate.promise;}});
  assert.match((await submit('/help')).text,/\/sessions/); assert.equal(pending,1); const later=submit('/queue');
  await overlapping.promise; assert.equal(pending,2); assert.ok(claims.some(c=>c.busy));
  gate.resolve();assert.match((await later).text,/Waiting turns/); await drained.promise; assert.equal(pending,0);
});

test('source split: model prompt that resembles /pick is always literal; spent/foreign/expired references are not executable',async()=>{
  let id='fixture-a',now=0,writes=0;const pi={state:()=> 'idle',info:()=>({id}),createSession(){writes++;id='fixture-new';}};
  const c=createControls(pi,{now:()=>now});const ctx={signal:new AbortController().signal,busy:false,queued:0};
  const v=await c.command('/new',ctx), cmd=v.inline_keyboard[0][0].command;
  const menu=()=>c.finalMenu({text:'model answer',inline_keyboard:[[{text:'Choose',prompt:cmd}]]},id).inline_keyboard[0][0];
  const cell=menu();assert.deepEqual(Object.keys(cell).sort(),['prompt','text']);assert.notEqual(cell.prompt,cmd);
  assert.equal(c.followUp(cell.prompt),cmd);assert.equal(c.followUp(cell.prompt),undefined);assert.equal(writes,0);
  const older=menu(), newer=menu();assert.equal(c.followUp(older.prompt),cmd);assert.equal(c.followUp(newer.prompt),cmd);
  const bounded=menu();for(let i=0;i<64;i++)menu();assert.equal(c.followUp(bounded.prompt),undefined);
  const stillLiteral=menu(), expired=menu();
  now=300000; // Native controls: five minutes. Model prompts: 24h, never executable commands.
  assert.ok((await c.command(cmd,ctx)).error);assert.equal(c.followUp(stillLiteral.prompt),cmd);assert.equal(writes,0);
  now=86400000;assert.equal(c.followUp(expired.prompt),undefined);
  const swapped=menu();id='fixture-b';assert.equal(c.followUp(swapped.prompt),undefined);assert.equal(c.followUp(cmd),undefined);
});

test('negotiated views remain usable while Pi is busy; no verb substitution or lost exclusive ticket on queue inspection', async()=>{
  const info={id:'fixture-a',name:'Fixture',provider:'example',model:'fixture',thinking:'off'};
  let state='busy', writes=0;
  const pi={state:()=>state, info:()=>info, listModels:()=>['fixture','second'],
    modelDescriptor:id=>({id,provider:'example',reasoning:false}), setModel:id=>{writes++;info.model=id;}};
  const c=createControls(pi), base={busy:false,queued:0,viewTickets:true,signal:new AbortController().signal};
  const cmd=(s,extra)=>c.command(s,{...base,...extra});
  const button=(v,re)=>{const cell=v.inline_keyboard?.flat().find(b=>re.test(b.text));assert.ok(cell,v.text);return cell.command;};
  const browse=button(await cmd('/model'),/second/); assert.match(browse,/^\/view /);
  assert.ok((await cmd(browse.replace('/view','/pick'))).error);
  const detail=await cmd(browse); assert.ok(!detail.error); assert.ok(!detail.inline_keyboard.flat().some(b=>/activate/i.test(b.text)));
  assert.equal(writes,0); assert.ok((await cmd(browse)).error);
  state='idle'; const view=button(await cmd('/model'),/second/);const activate=button(await cmd(view),/activate/i);
  assert.match(activate,/^\/pick /); assert.ok((await cmd(activate.replace('/pick','/view'))).error);
  const queue=await cmd('/queue',{queueSnapshot:{page:1,total:0,items:[],session_change_pending:true}});
  assert.match(queue.text,/Queue is empty/i);assert.match(queue.text,/waiting for Pi to become idle/);
  assert.ok(!(await cmd(activate)).error); assert.equal(writes,1); assert.ok((await cmd(activate)).error);
  const legacy=button(await cmd('/model',{viewTickets:false}),/fixture/);assert.match(legacy,/^\/pick /);
  const wrongFeature=button(await cmd('/model'),/fixture/);assert.ok((await cmd(wrongFeature,{viewTickets:false})).error);
  assert.equal(controlCommand(wrongFeature),undefined);
});

test('strict command claims mirror the negotiated wire, no hidden name discovery or command coercion',()=>{
  for(const bad of ['/pick '+key(),'/model@bot',' /stop','/STOP','/stop\n','/queue  clear','/name x\u2028/stop',
    '/sessions 1000','/sessions page 000','/sessions 0','/settings voice','/model local\u00a0id','/name '+'é'.repeat(41)]) assert.equal(controlCommand(bad),undefined,bad);
  for(const ok of ['/name Name with spaces','/sessions page 999','/sessions 0a1bcdef','/model local:tiny','/thinking max','/queue clear','/compact']) assert.ok(controlCommand(ok),ok);
});
