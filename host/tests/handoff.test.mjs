import test from 'node:test';
import assert from 'node:assert/strict';
import { createServiceReceiver, handoffQueuedPrompts } from '../../dist/lib/service-host.js';
import { submitSessionPacket } from '../handoff.mjs';
import { sessionLabel } from '../navigation.mjs';
const prompt = (text, n) => ({ kind: 'prompt', queueLane: 'default', queueOrder: n, chatId: 1, content: [{ type:'text', text }], admissionReceipts: [{ id:n }] });
function fixture(items) {
  let queue = items, publication = [], commits = [], current = true;
  const ports = { getItems: () => queue, setItems: items => { queue = items; }, current: () => current,
    hasPendingDispatch: () => false, ready: () => true,
    submit: async content => { publication.push(content); }, commit: items => { commits.push(items); return true; } };
  return { ports, publication, commits, get queue() { return queue; }, invalidate: () => { current = false; } };
}
test('navigation requires exact journal removal and stays fenced until deferred execution', () => {
  let port, authorized=true, calls=0, deferred;
  const receiver=createServiceReceiver({ownerId:7,bind(p){port=p;}},{setQueuedItems(){}});
  receiver.bind({getContext:()=>({}),getProfile:()=> 'default',getOwner:()=>7,
    polling:{captureCurrentTransportAuthority:()=>()=>authorized},admission:{getActive:()=>({getJournalBindingKey:()=> 'source'})}});
  port.afterRemoval({updateId:4,assertCurrent(){}},guard=>{calls++; deferred=guard;});
  receiver.completed(4,'other'); receiver.completed(5,'source'); assert.equal(calls,0);
  receiver.completed(4,'source'); receiver.completed(4,'source'); assert.equal(calls,1);
  deferred(); authorized=false; assert.throws(deferred,/expired/);
});
test('ordered text and images publish once before native receipt settlement/removal', async () => {
  const items = [prompt('first',1), prompt('second',2)]; items[0].content.push({ type:'image', data:'fixture', mimeType:'image/png' });
  const f = fixture(items); f.ports.commit = packet => { assert.equal(f.publication.length,1); assert.deepEqual(f.queue,items); return true; };
  assert.equal(await handoffQueuedPrompts(f.ports),2);
  assert.deepEqual(f.queue,[]); assert.equal(f.publication.length,1);
  assert.ok(JSON.stringify(f.publication[0]).indexOf('first') < JSON.stringify(f.publication[0]).indexOf('second'));
  assert.ok(f.publication[0].some(part => part.type === 'image'));
});
test('empty queue has no publication', async () => {
  const f = fixture([]); assert.equal(await handoffQueuedPrompts(f.ports),0); assert.equal(f.publication.length,0);
});
test('unready, controls, guests, suppressions, namespaces and already attempted items refuse without publication', async () => {
  for (const extra of [{kind:'control'}, {queueLane:'control'}, {steerAttempted:true}, {guestQueryId:'guest'}, {reactionSuppressionEmoji:'x'}, {chatId:2}]) {
    const f = fixture([prompt('one',1), {...prompt('two',2),...extra}]);
    await assert.rejects(handoffQueuedPrompts(f.ports)); assert.equal(f.publication.length,0); assert.equal(f.queue.length,2);
  }
  const f = fixture([prompt('one',1)]); f.ports.ready = () => false;
  await assert.rejects(handoffQueuedPrompts(f.ports)); assert.equal(f.publication.length,0);
});
test('pending dispatch, stale generation and bounded payload fail closed', async () => {
  for (const mode of ['pending','stale','large']) {
    const f = fixture([prompt(mode === 'large' ? 'x'.repeat(262145) : 'one',1)]);
    if(mode === 'pending') f.ports.hasPendingDispatch=()=>true;
    if(mode === 'stale') f.invalidate();
    await assert.rejects(handoffQueuedPrompts(f.ports)); assert.equal(f.publication.length,0);
  }
});
test('uncertain SDK acceptance or native settlement never removes/replays the packet', async () => {
  for (const mode of ['submit','commit']) {
    const f=fixture([prompt('one',1)]);
    if(mode==='submit')f.ports.submit=async()=>{throw Error('unknown');}; else f.ports.commit=()=>false;
    await assert.rejects(handoffQueuedPrompts(f.ports)); assert.equal(f.queue.length,1); assert.equal(f.queue[0].steerAttempted,true);
    await assert.rejects(handoffQueuedPrompts(f.ports)); assert.ok(f.publication.length<=1);
  }
});
test('arrivals during acceptance stay queued and prevent departure without replaying accepted items', async () => {
  const f=fixture([prompt('one',1)]); const added=prompt('two',2);
  f.ports.submit=async()=>{f.queue.push(added);};
  await assert.rejects(handoffQueuedPrompts(f.ports),/New items/);
  assert.deepEqual(f.queue,[added]); assert.equal(added.steerAttempted,undefined);
});
test('SDK streaming packets are queued without awaiting model completion', async () => {
  let off=false, published;
  const session={inner:{isStreaming:true,subscribe:()=>()=>{off=true;},sendCustomMessage:async(message,options)=>{published={message,options};}}};
  await submitSessionPacket(session,[{type:'text',text:'fixture'}]);
  assert.equal(published.options.deliverAs,'steer'); assert.equal(published.options.triggerTurn,true); assert.equal(off,true);
});
test('SDK idle publication waits for exact message acknowledgement, not the whole run', async () => {
  let listener, off=false;
  const session={inner:{isStreaming:false,subscribe:fn=>{listener=fn;return()=>{off=true;};},sendCustomMessage:(message)=>{queueMicrotask(()=>listener({type:'message_start',message}));return new Promise(()=>{});}}};
  await submitSessionPacket(session,[{type:'text',text:'fixture'}]); assert.equal(off,true);
});
test('SDK unknown acceptance times out without resending', async () => {
  let count=0,off=false;
  const session={inner:{isStreaming:false,subscribe:()=>()=>{off=true;},sendCustomMessage:()=>{count++;return new Promise(()=>{});}}};
  await assert.rejects(submitSessionPacket(session,[],{timeoutMs:5}),/unconfirmed/); assert.equal(count,1);assert.equal(off,true);
});
test('session labels combine current name and code with sanitized fallback', () => {
  assert.equal(sessionLabel({id:'12345678-aaaa-bbbb',name:'Saved'}),'12345678-aaaa — Saved');
  assert.equal(sessionLabel({id:'12345678-aaaa-bbbb',name:'Old'},{sessionId:'12345678-aaaa-bbbb',inner:{sessionManager:{getSessionName:()=> 'Current\nname'}}}),'12345678-aaaa — Current name');
  assert.ok(sessionLabel({id:'12345678-aaaa-bbbb'}).endsWith('— Untitled'));
});
