// Test vocabulary and stock-Web half of the joined controls gate. No Ferry port or fake controls.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { lastInput, until, web } from './live-pi-web-session-fixture.mjs';

export const names = {primary:'Shared original', other:'Shared comparison', private:'Never shared canary'};
export const outside = 'Local-only held Web writer.';
export const waiting = 'One waiting browser turn.';
export const answer = 'Ran the waiting turn on llama.cpp once.';
const privateHistory = 'Unpublished stock session private history.';

// The public ModelRuntime is the one already owned by the selected stock Web
// session. No models.json edits, replacement runtime, forced reload or snapshot stub.
function hotModels(w) {
  const runtime=w.inner.modelRuntime, provider='hot-fixture';
  const available=()=>runtime.getAvailableSnapshot().filter(m=>m.provider===provider).map(m=>m.id);
  const changes=()=>w.inner.sessionManager.getEntries().filter(e=>e.type==='model_change').map(e=>`${e.provider}/${e.modelId}`);
  const local='llama.cpp/stock-web-test';
  let registered=false, original, journal, restored;
  function add() {
    assert.equal(w.inner.modelRuntime,runtime); assert.equal(runtime.getProvider(provider),undefined); assert.deepEqual(available(),[]);
    const id='sample-'+randomBytes(12).toString('hex');
    runtime.registerProvider(provider,{api:'openai-completions',baseUrl:'http://127.0.0.1:1/v1',apiKey:'fixture-only',
      models:[{id,name:id,reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:8192,maxTokens:256}]});
    registered=true; assert.deepEqual(available(),[id]); return provider+'/'+id;
  }
  function remove() {
    if (!registered) return;
    runtime.unregisterProvider(provider); registered=false; assert.deepEqual(available(),[]);
  }
  return {
    addModel() { journal=changes(); assert.equal(journal.at(-1),local); return original=add(); },
    replaceModel() {
      // Authority for these two writes came from the browser. Validate the real
      // SDK transcript, not just the highlight drawn by /model.
      assert.deepEqual(changes(),[...journal,original,local]); journal=changes(); restored=w.inner.model;
      remove(); const replacement=add(); assert.notEqual(replacement,original); return replacement;
    },
    removeModel() {
      // Equal-size catalogue, different id in the same provider/ordinal: clicking
      // its predecessor's activation must not select either model, even briefly.
      assert.equal(w.inner.modelRuntime,runtime); assert.equal(w.inner.model,restored); assert.deepEqual(changes(),journal); remove();
    }, close:remove,
  };
}

export async function controlsPeer(h) {
  const {first,second,native,calls,fakeInference,status} = h;
  const privateWeb = await native.createRegular(second.cwd), gate = Promise.withResolvers(), switchGate = Promise.withResolvers();
  let writer, switchWriter, switchEntered = false, entered = false, runs = 0, before;
  const selected = () => `${second.inner.model.provider}/${second.inner.model.id}`;
  const hot=hotModels(second), prior = second.inner.agent.streamFunction, otherPrior = first.inner.agent.streamFunction;
  const close = async () => {
    hot.close(); gate.resolve(); switchGate.resolve(); await Promise.all([writer,switchWriter]);
    second.inner.agent.streamFunction = prior; first.inner.agent.streamFunction = otherPrior; await privateWeb.shutdown();
  };
  try {
    await privateWeb.waitUntilReady(); privateWeb.inner.agent.streamFunction = (m,c)=>fakeInference(privateWeb,m,c);
    await web(privateWeb,privateHistory); privateWeb.inner.setSessionName(names.private);
    first.inner.setSessionName(names.other); second.inner.setSessionName(names.primary);
    await web(first,'/ferry-share'); await status(first,/shared but not selected/); await status(second,/shared and selected/);
    assert.ok(readFileSync(privateWeb.sessionFile,'utf8').includes(privateHistory));
    assert.equal(selected(),'fixture-cloud/stock-web-test');
    const choices = second.inner.modelRuntime.getAvailableSnapshot().filter(m=>m.id==='stock-web-test');
    assert.deepEqual(choices.map(m=>m.provider).sort(),['fixture-cloud','llama.cpp']);
    before = calls.length;
  } catch (error) {await close(); throw error;}
  return {
    addModel:hot.addModel, replaceModel:hot.replaceModel, removeModel:hot.removeModel,
    async holdSwitch() {
      assert.equal(calls.length,before,'model/session controls must not use inference');
      await status(first,/shared and selected/); await status(second,/shared but not selected/);
      first.inner.agent.streamFunction = async (m,c)=>{
        assert.ok(!switchEntered && JSON.stringify(c.messages.at(-1).content).includes(outside));
        switchEntered = true; await switchGate.promise; return fakeInference(first,m,c,'Private switch-window answer.');
      };
      switchWriter = first.send({type:'prompt',message:outside});
      await until(()=>switchEntered && first.isRunning(),'external writer before return switch');
    },
    async releaseSwitch() {assert.ok(switchEntered && first.isRunning()); switchGate.resolve(); await switchWriter;},
    async hold() {
      assert.equal(calls.length,before+1);
      assert.equal(selected(),'llama.cpp/stock-web-test','actual SDK provider changed despite equal model ids');
      assert.equal(first.inner.model.provider,'fixture-cloud');
      await status(first,/shared but not selected/); await status(second,/shared and selected/);
      second.inner.agent.streamFunction = async (m,c)=>{
        const input = JSON.stringify(lastInput(c.messages).content);
        assert.equal(m.provider,'llama.cpp'); assert.equal(m.id,'stock-web-test');
        if (input.includes(outside)) {
          assert.ok(!entered); entered = true; await gate.promise;
          return fakeInference(second,m,c,'Finished the ordinary Web turn privately.');
        }
        assert.ok(input.includes(waiting)); assert.equal(++runs,1);
        return fakeInference(second,m,c,answer);
      };
      writer = second.send({type:'prompt',message:outside});
      // Await provider entry rather than hoping to hit the busy window with a sleep.
      await until(()=>entered && second.isRunning(),'external stock Web prompt running');
    },
    async release() {
      assert.ok(entered && second.isRunning()); assert.equal(runs,0,'Ferry did not run behind the external writer');
      assert.equal(second.inner.sessionName,names.primary); assert.equal(selected(),'llama.cpp/stock-web-test');
      gate.resolve(); await writer;
    },
    check(messages) {
      assert.equal(runs,1); assert.equal(calls.length,before+3);
      // Routing travels in the Ferry turn's hidden context, never in the system prompt.
      assert.ok(calls.at(-1).context && !calls.at(-2).context && calls.slice(-2).every(c=>!c.system.includes('shared Ferry Agent timeline')));
      // Stock Web uses time-ordered UUIDs: the first 8 characters are commonly
      // IDENTICAL for every fixture session. Check the shortest unique directory prefix.
      let n=8; while ([first,second].some(w=>w.sessionId.startsWith(privateWeb.sessionId.slice(0,n)))) n++;
      const feed=JSON.stringify(messages);
      for (const secret of [names.private,privateHistory,privateWeb.sessionId.slice(0,n),outside,'Private switch-window answer.','Finished the ordinary Web turn privately.']) {
        assert.ok(!feed.includes(secret),`unpublished session or Web-only fixture marker leaked: ${secret}`);
      }
      assert.equal(second.inner.sessionName,names.primary); assert.equal(first.inner.sessionName,names.other);
      assert.equal(selected(),'llama.cpp/stock-web-test'); assert.equal(first.inner.model.provider,'fixture-cloud');
    }, close,
  };
}
