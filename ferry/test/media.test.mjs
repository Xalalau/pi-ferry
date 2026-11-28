import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { link, lstat, mkdtemp, readFile, rm, symlink, truncate, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { manifest, maxFile, multipart } from '../media.mjs';
import { canStageMedia, stageMedia } from '../media-stage.mjs';
import { liveBridgeTransport } from '../live-transport.mjs';
import { runWorker } from '../worker.mjs';

const id = () => randomBytes(16).toString('hex');
const grant = () => ({client_id:id(),generation:id(),id:id(),lease:id(),file_id:id()});
const row = (size, extra) => ({id:id(),name:'Résumé.png',media_type:'image/png',size,...extra});
const guard = () => {}, signal = () => new AbortController().signal;
const ok = {message_id:id()};

async function server(t,handler) {
  const s = http.createServer(handler); s.listen(0,'127.0.0.1'); await once(s,'listening');
  t.after(() => new Promise(done => {s.close(done); s.closeAllConnections();}));
  return liveBridgeTransport('http://127.0.0.1:'+s.address().port,'ferry_int_'+randomBytes(32).toString('base64url'));
}

test('reject malformed, duplicated, unsafe and over-budget manifests before reading any source', async () => {
  const r = row(0);
  assert.equal(manifest([r])[0].size,0);
  for (const invalid of [[],[r,r],Array.from({length:17},() => row(0)),[row(50*1024*1024),row(14*1024*1024+1)],
    ...[row(1.5),row(-1),row(NaN),row(maxFile+1),row(1,{id:'short'}),row(1,{media_type:'text/plain\nX: y'}),
      ...['.','..','/abs','../relative','a\\b','n\nx','\u202econfusing','x'.repeat(256)].map(name => row(2,{name}))].map(r=>[r])]) {
    let reads = 0;
    await assert.rejects(stageMedia({attachments:invalid,read:() => reads++},'',true,false,guard));
    assert.equal(reads,0);
  }
});

test('ordered identical filenames, admitted bytes, native raster only under image policy, empty file and private cleanup', async () => {
  const image = Buffer.from('89504e470d0a1a0ab1c26858','hex'), other = Buffer.from('not an image');
  const files = [image,other,Buffer.alloc(0)], rows = files.map(b => row(b.length));
  for (const inline of [true,false]) {
    const reads = [];
    const stage = await stageMedia({attachments:rows,read:async (id,size) => {
      const b = files[reads.length]; reads.push(id); assert.equal(b.length,size); return b;
    }},'Caption',inline,false,guard);
    let root;
    try {
      const [text,...images] = stage.content;
      const [caption,data] = text.text.split('\n\n[attachments]\n'); assert.equal(caption,'Caption');
      const list = JSON.parse(data); root = dirname(dirname(list[0].path));
      assert.equal((await lstat(root)).mode & 0o777,0o700);
      assert.deepEqual(reads,rows.map(r => r.id)); assert.equal(new Set(list.map(r => r.path)).size,3);
      for (const [i,r] of list.entries()) {
        assert.deepEqual([r.name,r.size,r.media_type],[rows[i].name,files[i].length,rows[i].media_type]);
        assert.deepEqual(await readFile(r.path),files[i]); assert.equal((await lstat(r.path)).mode & 0o777,0o600);
      }
      assert.deepEqual(images,inline ? [{type:'image',mimeType:'image/png',data:image.toString('base64')}] : []);
      assert.equal(stage.outputDir,undefined); await assert.rejects(stage.record([list[0].path],guard));
    } finally { await stage.close(); }
    await assert.rejects(lstat(root),{code:'ENOENT'});
  }
});

test('snapshot is atomic per call, anchored to direct children, size/count bounded, ordered, independent of later file writes or deletion', async () => {
  const stage = await stageMedia({},'question',false,true,guard), dir = stage.outputDir;
  const a = join(dir,'Résumé.pdf'), b = join(dir,'notes.txt'), sym = join(dir,'symlink'), hard = join(dir,'hardlink');
  const external = join(dirname(dir),'outside.txt'); await writeFile(external,'not an output');
  try {
    await writeFile(a,Buffer.from([1,0,3])); await writeFile(b,'first'); await symlink(external,sym); await link(external,hard);
    for (const wrong of [sym,hard,external,dir,'notes.txt',dir+'/../out/notes.txt']) {
      await assert.rejects(stage.record([a,wrong],guard)); assert.equal(stage.files().length,0);
    }
    const {file_id,...scope} = grant();
    for (const name of ['LPT2.log','con .pdf','AUX','COM³.txt','CONIN$.png','conout$','name.',' tab','why?','a:b','a*b','a|b','a"b','a<b','b>c']) {
      const bad = join(dir,name); await writeFile(bad,'exists');
      await assert.rejects(stage.record([bad],guard)); assert.equal(stage.files().length,0);
      assert.throws(() => multipart({...scope,text:'x'},[{name,blob:new Blob(['x'],{type:'text/plain'})}]));
    }
    await truncate(b,maxFile+1); await assert.rejects(stage.record([b],guard));
    await writeFile(b,'at invocation');
    await stage.record([b,a],guard); await unlink(b); await writeFile(a,'different');
    const files = stage.files(); assert.deepEqual(files.map(f => [f.name,f.blob.type]),[['notes.txt','text/plain'],['Résumé.pdf','application/pdf']]);
    assert.equal(await files[0].blob.text(),'at invocation'); assert.deepEqual(Buffer.from(await files[1].blob.arrayBuffer()),Buffer.from([1,0,3]));
    await assert.rejects(stage.record([a,a],guard));
    for (let i=0;i<14;i++) await stage.record([a],guard);
    await assert.rejects(stage.record([a],guard)); assert.equal(stage.files().length,16);
  } finally { await stage.close(); }
  await assert.rejects(stage.record([a],guard)); await assert.rejects(lstat(dir),{code:'ENOENT'});
});

test('transport: header negotiation only on V2, exact fixed POST and arbitrary binary bytes, no redirects/encoded, truncated or oversized reads', async t => {
  const calls = [], bytes = Buffer.from([255,0,3]), fence = grant(); let response;
  const bridge = await server(t,async (req,res) => {
    const chunks=[]; for await (const c of req) chunks.push(c);
    calls.push({url:req.url,h:req.headers,body:JSON.parse(Buffer.concat(chunks)),method:req.method});
    if (req.url.endsWith('/claim')) return res.writeHead(200,{'content-type':'application/json'}).end('{}');
    res.setHeader('content-type','application/octet-stream'); response(res);
  });
  for (const [v,offer] of [[1,true],[2,false],[2,true]]) {
    await bridge.claim({controls_version:v},signal(),offer);
    assert.equal(calls.at(-1).h['x-ferry-ai-views'],v===2 ? '1' : undefined);
    assert.equal(calls.at(-1).h['x-ferry-ai-media'],offer && v===2 ? '1' : undefined); assert.deepEqual(calls.at(-1).body,{controls_version:v});
  }
  for (const bad of [{...fence,extra:1},{...fence,id:'bad-id'},{...fence,file_id:'f'.repeat(33)}]) await assert.rejects(bridge.attachment(bad,3,signal()));
  for (const size of [-1,maxFile+1,1.1,undefined]) await assert.rejects(bridge.attachment(fence,size,signal()));
  assert.equal(calls.length,3);
  response = res => res.end(bytes); assert.deepEqual(await bridge.attachment(fence,3,signal()),bytes);
  assert.deepEqual([calls.at(-1).url,calls.at(-1).method,calls.at(-1).body],['/api/v1/ai/attachment','POST',fence]);
  assert.match(calls.at(-1).h.authorization,/^Bearer ferry_int_/);
  for (response of [res => res.end('ab'),res => {res.write('abc');res.end('x');},res => res.writeHead(302,{location:'/elsewhere'}).end(),
    res => res.writeHead(200,{'content-type':'application/json'}).end('[1]'),res => res.writeHead(200,{'content-encoding':'gzip'}).end(bytes)]) {
    await assert.rejects(bridge.attachment(fence,3,signal()),{message:'Ferry request failed.'});
  }
  assert.equal(calls.length,9);
});

test('fixed final admission POST: only the exact grant and a bounded 200 positive JSON acknowledgement; never retry a redirect, denial or lost response', async t => {
  const {file_id,...scope} = grant(), calls=[]; let reply;
  const bridge = await server(t,async (req,res) => {
    const chunks=[]; for await (const c of req) chunks.push(c);
    calls.push([req.method,req.url,req.headers.authorization,JSON.parse(Buffer.concat(chunks))]); res.setHeader('content-type','application/json'); reply(res);
  });
  for (const wrong of [{...scope,file_id},{...scope,id:undefined},{...scope,lease:'not a lease'},null]) await assert.rejects(bridge.attachmentCheck(wrong,signal()));
  assert.equal(calls.length,0);
  reply = res => res.end(' { "authorized" : true }\n'); assert.equal(await bridge.attachmentCheck(scope,signal()),true);
  for (reply of [res => res.writeHead(201).end('{"authorized":true}'),res => res.writeHead(307,{Location:'/elsewhere'}).end(),res => res.destroy(),
    ...['{}','true','{"authorized":1}','{"authorized":false}','{"authorized":true,"scope":"all"}','{"authorized":false,"authorized":true}',
      '{"authorized":true}'+' '.repeat(256)].map(body => res => res.end(body))]) {
    const n = calls.length; await assert.rejects(bridge.attachmentCheck(scope,signal()),{message:'Ferry request failed.'}); assert.equal(calls.length,n+1);
  }
  for (const [method,url,bearer,data] of calls) { assert.equal(method,'POST'); assert.equal(url,'/api/v1/ai/attachment/check'); assert.match(bearer,/^Bearer ferry_int_/); assert.deepEqual(data,scope); }
});

test('unusable secure staging means no media offer, while a normal live text prompt still runs once', async t => {
  const old = process.env.TMPDIR, root = await mkdtemp(join(tmpdir(),'ferry-media-parent-'));
  t.after(async () => { if (old === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = old; await rm(root,{recursive:true,force:true}); });
  const alias = join(root,'alias'); await symlink(root,alias); process.env.TMPDIR = alias;
  assert.equal(await canStageMedia(),false);
  const stop = new AbortController(); let polls = 0, turns = 0, posts = 0;
  await runWorker({pi:{mode:'live-pi',mediaVersion:1,state:()=>'idle',async run(text,_sig,media) { turns++; assert.equal(text,'ordinary'); assert.equal(media,undefined); return {text:'answer'}; }},
    transport:{async claim(_data,_sig,offer) { polls++; assert.equal(offer,false); return {generation:'test',queue_count:0,job:{kind:'prompt',text:'ordinary',id:id(),lease:id()}}; },
      attachment:assert.fail,attachmentCheck:assert.fail,async result(body) { assert.equal(body.text,'answer'); posts++; stop.abort(); return ok; }},signal:stop.signal});
  assert.deepEqual([polls,turns,posts],[1,1,1]);
});

test('multipart wire: result part first, ordered UTF-8 names, binary+empty parts, no paths in JSON or fallback on lost ACK', async t => {
  const got = [], bytes = Buffer.from([0,255,2]), {file_id,...fence} = grant(), json = {...fence,text:''};
  const files = [{name:'Résumé.bin',blob:new Blob([bytes],{type:'application/octet-stream'})},{name:'second.txt',blob:new Blob([],{type:'text/plain'})}];
  const bridge = await server(t,async (req,res) => {
    const chunks=[]; for await (const c of req) chunks.push(c); const body = Buffer.concat(chunks);
    got.push({h:req.headers,body,url:req.url});
    if (got.length === 2) return res.destroy();
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(ok));
  });
  assert.deepEqual(await bridge.result(json,signal(),files),ok);
  const {body,h,url} = got[0]; assert.equal(url,'/api/v1/ai/result'); assert.equal(h['content-length'],String(body.length));
  const form = await new Response(body,{headers:{'content-type':h['content-type']}}).formData();
  assert.deepEqual([...form.keys()],['result','file','file']); assert.deepEqual(JSON.parse(form.get('result')),json);
  const sent = form.getAll('file'); assert.deepEqual(sent.map(f => [f.name,f.type]),files.map(f => [f.name,f.blob.type]));
  assert.deepEqual(Buffer.from(await sent[0].arrayBuffer()),bytes); assert.equal(sent[1].size,0);
  assert.throws(() => multipart(json,[{name:'../bad',blob:files[0].blob}]));
  const mb = new Blob([Buffer.alloc(1024*1024)]);
  const large = n => ({name:'test.bin',blob:new Blob(Array(n).fill(mb),{type:'application/octet-stream'})});
  assert.throws(() => multipart(json,[large(51)])); assert.throws(() => multipart(json,[large(50),large(15)]));
  assert.throws(() => multipart(json,Array(17).fill(files[0]))); assert.throws(() => multipart(json,[]));
  await assert.rejects(bridge.result(json,signal(),files),{message:'Ferry request failed.'}); assert.equal(got.length,2);
});

test('file read capability is ordered and single-use; retained callback, selection loss or mismatched source cannot read another job', async () => {
  for (const fault of ['none','selection','id','size']) {
    const stop = new AbortController(), generation = id(), item = row(3), job = {id:id(),lease:id(),kind:'prompt',text:'',attachments:[item]};
    let selected = 'shared-owner', callback, offered = false, fetches = 0, pubs = 0;
    const pi = {mode:'live-pi',mediaVersion:1,state:()=>'idle',info:()=>({id:selected}),async run(text,sig,media) {
      assert.equal(text,''); callback = media.read;
      if (fault === 'selection') selected = 'another-session';
      if (fault !== 'none') {
        assert.throws(() => callback(fault === 'id' ? id() : item.id,fault === 'size' ? 4 : 3,sig));
        return {text:'not authorized',error:true};
      }
      await assert.rejects(media.authorize(sig)); const pending = callback(item.id,3,sig);
      await assert.rejects(media.authorize(sig)); const data = await pending;
      assert.equal(data.toString(),'ABC'); assert.throws(()=>callback(item.id,3,sig)); assert.equal(await media.authorize(sig),true);
      return {text:'',files:[{name:'example.txt',blob:new Blob([data],{type:'text/plain'})}]};
    }};
    await runWorker({pi,signal:stop.signal,interval:1,transport:{
      async claim(data,_signal,offer) { assert.equal(offer,true); assert.deepEqual(Object.keys(data).sort(),['busy','client_id','controls_version']);
        const send = !offered; offered = true; return {generation,queue_count:0,media_version:1,job:send ? job : null}; },
      async attachment(fence,size,sig) { assert.deepEqual(fence,{client_id:fence.client_id,generation,id:job.id,lease:job.lease,file_id:item.id});
        assert.equal(size,3); assert.equal(sig.aborted,false); fetches++; return Buffer.from('ABC'); },
      async attachmentCheck(fence,sig) { assert.deepEqual(Object.keys(fence).sort(),['client_id','generation','id','lease']); assert.equal(fence.id,job.id); assert.equal(sig.aborted,false); return true; },
      async result(body,_sig,files) { pubs++; assert.equal(body.id,job.id); assert.equal(body.lease,job.lease); assert.equal(body.files,undefined);
        if (fault === 'none') { assert.equal(body.text,''); assert.equal(await files[0].blob.text(),'ABC'); }
        else { assert.equal(body.error,true); assert.equal(files,undefined); }
        stop.abort(); return ok; },
    }});
    assert.equal(pubs,1); assert.equal(fetches,fault === 'none' ? 1 : 0); assert.throws(()=>callback(item.id,3,signal()));
  }
});

test('an attachment claim without v1, a mismatched adapter, duplicate source, or media on a control is never executed as text', async () => {
  for (const [mode,cap,ack,kind,duplicate] of [['live-pi',1,undefined,'prompt'],['live-pi',undefined,1,'prompt'],['restricted',1,1,'prompt'],
    ['standalone',undefined,undefined,'prompt'],['live-pi',1,1,'command'],['live-pi',1,1,'action'],['live-pi',1,1,'prompt',true]]) {
    let runs = 0, reads = 0, posts = 0, polls = 0;
    const pi={mode,mediaVersion:cap,state:()=>'idle',run:async () => runs++}; const r=row(1), gen=id();
    await assert.rejects(runWorker({pi,signal:signal(),interval:1,transport:{
      claim:async (body,_signal,offer) => { polls++; assert.equal(offer,mode==='live-pi' && cap===1); assert.equal(body.media_version,undefined);
        return {generation:gen,media_version:ack,queue_count:0,job:{id:id(),lease:id(),kind,text:'caption',attachments:duplicate?[r,r]:[r]}}; },
      attachment:() => reads++, attachmentCheck:assert.fail, result:() => posts++,
    }}));
    assert.deepEqual([polls,runs,reads,posts],[1,0,0,0]);
  }
});
