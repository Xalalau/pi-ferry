import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { webDirectory } from '../web-directory.mjs';
import { startPiWeb } from '../pi-web.mjs';
import { ownerControls } from '../owner-controls.mjs';

test('Web creation uses the host factory without a trust override and persists through the SDK', async () => {
  const calls = [], events = [];
  const session = { async waitUntilReady(){events.push('ready');}, isAlive:()=>true,isChatOnly:()=>false,hasSuppressedCompletionNotifications:()=>false,
    inner:{ sessionManager:{appendMessage(m){assert.equal(m.role,'user');events.push('persist');}}, refreshContext(){events.push('context');},setSessionName(){events.push('name');}} };
  const dir = webDirectory({ listSaved:()=>[{id:'saved'}],listLive:opts=>{assert.equal(opts.includeTransient,true);return [{id:'running'}];},
    findLive:()=>undefined,resolveFile:id=>id==='saved'?'/fixture/saved':null,
    openSession(...args){calls.push(args);return {session};},refreshIndex(){events.push('index');},archiveState:()=>({}) });
  assert.deepEqual(await dir.list(),[{id:'saved'},{id:'running'}]);
  await assert.rejects(dir.open('saved','/other'),/missing/); assert.equal(calls.length,0);
  assert.equal(await dir.open('saved','/fixture/saved'),session);
  assert.deepEqual(calls.pop(),['saved','/fixture/saved']);
  assert.equal(await dir.create('/fixture'),session);
  const [key,...args]=calls.pop();assert.match(key,/^telegram-/);assert.deepEqual(args,['','/fixture']);
  assert.deepEqual(events,['ready','persist','context','name','index']);
});

test('unknown Web route image is refused before evaluating package code', async t => {
  const dir=mkdtempSync(join(tmpdir(),'adapter-')); t.after(()=>rmSync(dir,{recursive:true}));
  const pkg=join(dir,'@agegr/pi-web'), sdk=join(dir,'@earendil-works/pi-coding-agent');
  mkdirSync(join(pkg,'.next/server/app/api/sessions'),{recursive:true}); mkdirSync(sdk,{recursive:true});
  writeFileSync(join(pkg,'package.json'),JSON.stringify({name:'@agegr/pi-web',version:'0.18.0'}));
  writeFileSync(join(sdk,'package.json'),JSON.stringify({name:'@earendil-works/pi-coding-agent',version:'1.6.0'}));
  writeFileSync(join(pkg,'.next/server/app/api/sessions/route.js'),`throw Error('must not execute')`);
  await assert.rejects(startPiWeb({pkg,workspace:dir}),/Unreviewed Web adapter/);
});

test('navigation does not intercept other senders or non-owner namespaces', async () => {
  const controls=ownerControls({ownerId:7,runtime:()=>assert.fail('not authorized')});
  const message={text:'/sessions',from:{id:7,is_bot:false},chat:{type:'private',id:7}};
  for (const overrides of [{from:{id:8,is_bot:false}},{from:{id:7,is_bot:true}},{chat:{type:'group',id:7}},
    {chat:{type:'private',id:8}},{business_connection_id:'example'},{sender_chat:{id:7}},{guest_query_id:'example'}]) {
    assert.equal(await controls({message:{...message,...overrides}}),'pass');
  }
});
