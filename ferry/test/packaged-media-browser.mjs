// Disposable Chromium device. This parent owns the challenge; the model fixture never sees the expected answer.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { createRequire } from 'node:module';
import { voiceBrowser } from './packaged-media-voice.mjs';
import { controlsBrowser } from './packaged-controls-browser.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZqUAAAAAASUVORK5CYII=', 'base64');
// A valid one-page PDF. Include a binary-distinct challenge independent of the text part.
function document(proof) {
  const stream = `BT /F1 12 Tf 24 60 Td (${proof}) Tj ET\n`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let data='%PDF-1.4\n'; const offsets=[];
  for (const obj of objects) { offsets.push(data.length); data+=`${offsets.length} 0 obj\n${obj}\nendobj\n`; }
  const xref=data.length; data+=`xref\n0 6\n0000000000 65535 f \n`+offsets.map(n=>`${String(n).padStart(10,'0')} 00000 n \n`).join('');
  return Buffer.from(data+`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}
export async function mediaBrowser(origin, tag, env, scratch, writerStep) {
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/); assert.match(tag,/^[a-f0-9]{32}$/);
  const {chromium}=createRequire(import.meta.url)(process.env.FERRY_BROWSER_DRIVER);
  const proof=randomBytes(12).toString('hex'), pdfProof=randomBytes(12).toString('hex');
  const browser=await chromium.launch({executablePath:process.env.FERRY_CHROMIUM,headless:true,env,
    args:['--disable-background-networking','--disable-component-update','--disable-quic','--dns-prefetch-disable','--proxy-server=http://127.0.0.1:1','--proxy-bypass-list=127.0.0.1','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  try {
    const join=await fetch(origin+'/api/v1/access/join',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({device_name:'Media browser fixture',password:''})});
    assert.equal(join.status,201); const {token}=await join.json();
    const external=[], errors=[];
    async function openPage(options) {
      const ctx=await browser.newContext({...options,serviceWorkers:'block',acceptDownloads:true});
      await ctx.route(url=>url.origin!==origin && url.protocol!=='blob:' && url.protocol!=='data:',r=>{external.push('non-fixture destination');return r.abort();});
      await ctx.addInitScript(({origin,token})=>{if(location.origin===origin)localStorage.setItem('ferry_device_token',token);},{origin,token});
      const page=await ctx.newPage(); page.on('pageerror',()=>errors.push('Web script error')); page.setDefaultTimeout(14000);
      await page.goto(`${origin}/?timeline=${tag}`); await page.locator('#composer').waitFor(); return page;
    }
    const p=await openPage({viewport:{width:390,height:820},isMobile:true,hasTouch:true});
    const posts=[]; p.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/interactions')) posts.push(r.postDataJSON());});
    const note=`Ferry browser marker: ${proof}\n`, payload=[{name:'note.txt',mimeType:'text/plain',buffer:Buffer.from(note)},
      {name:'image.png',mimeType:'image/png',buffer:png},{name:'leaf.pdf',mimeType:'application/pdf',buffer:document(pdfProof)}];
    await p.locator('#file').setInputFiles(payload);
    const caption='Read the note and return a file containing its marker.';
    await p.locator('#text').fill(caption); assert.equal(posts.length,0,'choosing files does not admit an AI turn');
    const observed=[]; p.on('response',r=>{ if(r.request().method()==='POST') observed.push([new URL(r.url()).pathname,r.status()]); });
    const waitAdmission=async()=>{
      try {return await p.waitForResponse(r=>r.url().endsWith('/interactions') && r.request().method()==='POST');}
      catch { throw Error(`No interaction ACK. ${JSON.stringify({observed,errors,notice:await p.locator('#interaction-feedback').textContent(),state:await p.locator('#interaction-state').textContent(),disabled:await p.locator('#send').isDisabled()})}`); }
    };
    const [response]=await Promise.all([waitAdmission(),p.locator('#send').click()]); assert.ok(response.ok(),`browser media submission: ${response.status()}`);
    assert.equal(posts.length,1); assert.equal(posts[0].text,caption); assert.equal(posts[0].file_ids.length,3); assert.equal(new Set(posts[0].file_ids).size,3);
    const card=p.locator('#messages .file-card').filter({hasText:'returned.txt'}); await card.waitFor();
    await p.locator('#turn-toggle').click(); await p.locator('#turn-check').click();
    await p.locator('#turn-status').filter({hasText:'Completed'}).waitFor(); await p.locator('#turn-toggle').click();
    if (process.env.FERRY_TEST_MEDIA_SHOT) {
      assert.ok(isAbsolute(process.env.FERRY_TEST_MEDIA_SHOT)); await card.scrollIntoViewIfNeeded();
      await writeFile(process.env.FERRY_TEST_MEDIA_SHOT,await p.screenshot(),{flag:'wx',mode:0o600});
    }
    const downloaded=p.waitForEvent('download'); await card.click(); const artifact=await downloaded;
    assert.equal(artifact.suggestedFilename(),'returned.txt'); const dest=scratch+'/browser-result.txt'; await artifact.saveAs(dest);
    assert.equal(await readFile(dest,'utf8'),`Received ${proof}\nPDF ${pdfProof}\nPNG ${createHash('sha256').update(png).digest('hex')}\n`);
    // Cross-check the same real browser send against the issuer's server receipt and stored original bytes.
    const api=async (path,status=200)=>{const r=await fetch(origin+'/api/v1'+path,{redirect:'error',headers:{Authorization:`Bearer ${token}`}});assert.equal(r.status,status);return r;};
    const room=`/timelines/${tag}`, {id}=await response.json(); assert.equal((await (await api(room+'/interactions/'+id)).json()).state,'completed');
    const {messages}=await (await api(room+'/messages')).json(); const named=messages.filter(m=>posts[0].file_ids.includes(m.id));
    assert.equal(named.length,3); assert.ok(named.every(m=>!m.agent)); assert.ok(named[0].batch_id && named.every(m=>m.batch_id===named[0].batch_id));
    assert.deepEqual(posts[0].file_ids.map(id=>named.find(m=>m.id===id)?.file?.name),payload.map(f=>f.name));
    const returned=messages.filter(m=>m.agent&&m.file?.name==='returned.txt');assert.equal(returned.length,1);
    const original=await api(room+'/files/'+posts[0].file_ids[2]);assert.deepEqual(Buffer.from(await original.arrayBuffer()),payload[2].buffer);
    // A separate file-only gesture is a second turn, never merged into the preceding group.
    await p.locator('#file').setInputFiles([{name:'single.txt',mimeType:'text/plain',buffer:Buffer.from('Independent file-only fixture.')}]);
    const single=p.waitForResponse(r=>r.url().endsWith('/interactions')&&r.request().method()==='POST'); await p.locator('#send').click();
    assert.ok((await single).ok()); await p.locator('#messages .message-text').filter({hasText:'Single file received separately.'}).waitFor();
    assert.equal(posts.length,2);assert.equal(posts[1].text,'');assert.equal(posts[1].file_ids.length,1);
    // A real native menu round trip, not a model interpretation of a slash string.
    await p.locator('#interaction-commands').click(); const catalogue=p.locator('#interaction-menu button'); assert.equal(await catalogue.count(),16);
    await catalogue.filter({hasText:/^\/start/}).click(); assert.equal(await p.locator('#text').inputValue(),'/start'); assert.equal(posts.length,2);
    const ackClick=async b=>{const [r]=await Promise.all([waitAdmission(),b.click()]); assert.ok(r.ok(),`native control admission ${r.status()}`);};
    await ackClick(p.locator('#send')); const keys=p.locator('#messages .reply-keyboard');
    await ackClick(keys.getByRole('button',{name:/Settings/i}).last());
    await ackClick(keys.getByRole('button',{name:/Follow-up buttons: on/i}).last());
    await ackClick(keys.getByRole('button',{name:/Hide answer buttons/i}).last());
    await p.locator('#messages .message-text').filter({hasText:'Follow-up buttons: off.'}).last().waitFor();
    assert.deepEqual(posts.slice(2).map(x=>x.kind),['command','action','action','action']);
    await voiceBrowser({p,keys,posts,ackClick,waitAdmission,api,room,scratch});
    await controlsBrowser({phone:p,openDesktop:()=>openPage({viewport:{width:1280,height:900}}),api,room,writerStep});
    assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  } finally {await browser.close();}
}
