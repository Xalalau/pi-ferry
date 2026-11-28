// Deterministic model only. Reads an uploaded file through the real SDK tool and returns a new file via real write/ferry_attach tools.
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { voiceModelAnswer } from './packaged-media-voice.mjs';
import { lastInput } from './live-pi-web-session-fixture.mjs';

export async function mediaModel({pkg,w}) {
  const ai=await import(pathToFileURL(join(dirname(dirname(pkg)),'@earendil-works/pi-ai/dist/index.js')));
  let proof, pdfPath, imageDigest, output, next='group', selected=0;
  const events=[]; const off=w.onEvent(e=>{if (e.type==='tool_execution_end') events.push([e.toolName,!!e.isError]);});
  const previous=w.inner.agent.streamFunction;
  w.inner.agent.streamFunction=(model,ctx)=>{
    const words=c=>typeof c==='string'?c:c.filter(x=>x.type==='text').map(x=>x.text).join('\n');
    // A Ferry prompt's hidden turn context (routing, output directory) follows its input.
    const last=lastInput(ctx.messages), note=last===ctx.messages.at(-1)?'':words(ctx.messages.at(-1).content), content=last.content, text=words(content);
    let block;
    const say=s=>({type:'text',text:s}), tool=(name,args)=>({type:'toolCall',id:'media-'+next,name,arguments:args});
    if (last.role==='user') {
      selected++; const at=text.lastIndexOf('[attachments]\n'); assert.ok(at>=0,'missing ordered manifest');
      const files=JSON.parse(text.slice(at+'[attachments]\n'.length));
      if(next==='group') {
        assert.match(text,/Read the note and return a file containing its marker/);assert.deepEqual(files.map(f=>f.name),['note.txt','image.png','leaf.pdf']);
        assert.equal(content.filter(b=>b.type==='image'&&b.mimeType==='image/png').length,1,'actual native image block required');
        const png=Buffer.from(content.find(b=>b.type==='image').data,'base64'); assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
        imageDigest=createHash('sha256').update(png).digest('hex'); pdfPath=files[2].path;
        assert.doesNotMatch(ai.getCurrentSystemPrompt(ctx.messages),/ferry_output_directory/);const dir=note.match(/\/[^\s"'`<>\[\]]*\/pi-ferry-turn-[\w-]+\/out\b/);
        assert.ok(dir,'the model must be told where an outgoing artifact can be written');output=join(dir[0],'returned.txt');
        assert.ok(ai.getCurrentTools(ctx.messages).some(t=>t.name==='ferry_attach'));
        block=tool('read',{path:files[0].path}); next='read';
      } else if (next==='single') { assert.deepEqual(files.map(f=>f.name),['single.txt']);block=say('Single file received separately.');next='voice'; }
      else { assert.equal(next,'voice'); block=say(voiceModelAnswer(text,files)); next='finished'; }
    } else {
      assert.equal(last.role,'toolResult');assert.ok(!last.isError, `SDK tool failed: ${last.toolName}`);
      if(next==='read') { assert.equal(last.toolName,'read'); const m=text.match(/Ferry browser marker: ([a-f0-9]{24})/);assert.ok(m);proof=m[1];block=tool('read',{path:pdfPath});next='pdf'; }
      else if(next==='pdf') {assert.equal(last.toolName,'read'); const m=text.match(/\(([a-f0-9]{24})\) Tj/); assert.ok(m,'independent challenge from the uploaded PDF'); block=tool('write',{path:output,content:`Received ${proof}\nPDF ${m[1]}\nPNG ${imageDigest}\n`});next='write';}
      else if(next==='write') { assert.equal(last.toolName,'write');block=tool('ferry_attach',{paths:[output]});next='attach'; }
      else { assert.equal(next,'attach');assert.equal(last.toolName,'ferry_attach');block=say('Here is the verified file.');next='single'; }
    }
    const reason=block.type==='toolCall'?'toolUse':'stop';const msg={role:'assistant',api:model.api,provider:model.provider,model:model.id,timestamp:Date.now(),content:[block],stopReason:reason,usage:{input:2,output:1,totalTokens:3,cacheRead:0,cacheWrite:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
    const stream=ai.createAssistantMessageEventStream();stream.push({type:'start',partial:{...msg,content:[]}});stream.push({type:'done',reason,message:msg});stream.end();return stream;
  };
  return {check(){assert.equal(next,'finished');assert.equal(selected,3,'no partial group, hidden extra turn or replay');assert.deepEqual(events,[['read',false],['read',false],['write',false],['ferry_attach',false]]);},close(){ w.inner.agent.streamFunction=previous;if(typeof off==='function')off(); }};
}
