// Real UI, Go admissions/receipts and the stock Web connector. No route fulfill,
// synthetic keyboards, direct control POSTs or cleanup commands. The Web peer
// changes catalogue availability and holds external writers, never picks a model.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { answer, names, waiting } from './packaged-controls-fixture.mjs';

async function shot(p,row,name) {
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal viewport overflow');
  const dir = process.env.FERRY_TEST_CONTROL_SHOTS;
  if (dir) {
    assert.ok(isAbsolute(dir));
    // Desktop/phone both have fixed overlays. Center the reply in the reading
    // area rather than merely scrolling until its keyboard is behind the composer.
    await row.evaluate(el=>{
      const areaTop=60, areaEnd=document.getElementById('interaction-bar').getBoundingClientRect().top;
      const rect=el.getBoundingClientRect(); window.scrollBy({top:rect.top-Math.max(areaTop,(areaTop+areaEnd-rect.height)/2),behavior:'instant'});
    });
    await writeFile(join(dir,name+'.png'),await p.screenshot(),{flag:'wx',mode:0o600});
  }
}

export async function controlsBrowser({phone,openDesktop,room,api,writerStep}) {
  const path = '/api/v1'+room+'/interactions', sent = [], observed = [], revisions = new Set();
  const receipt = async id=>(await (await api(room+'/interactions/'+id)).json()).state;
  const button = (row,name)=>row.locator('.reply-keyboard').getByRole('button',{name,exact:typeof name==='string'});
  function device(p) {
    // Record *all* writes, not just successful interactions. No inferred retry,
    // delete, user message fallback, interruption or queue clear is allowed.
    p.on('request',r=>{if (!['GET','HEAD','OPTIONS'].includes(r.method())) observed.push([r.method(),new URL(r.url()).pathname,r.postDataJSON()?.id]);});
    const input = p.locator('#text'), send = p.locator('#send');
    async function submit(gesture,kind,text,expected=201) {
      const [r] = await Promise.all([p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===path),gesture()]);
      const body = r.request().postDataJSON(), json = await r.json();
      assert.equal(r.status(),expected,`${kind} ${text??'(button)'}: ${json.error?.code??r.status()}`);
      assert.equal(body.kind,kind); assert.match(body.id,/^[a-f0-9]{32}$/); sent.push(body.id); revisions.add(body.revision);
      if (kind==='action') {assert.match(body.callback_data,/^[a-f0-9]{32}$/); assert.equal(body.text,undefined);}
      else assert.equal(body.text,text);
      if (expected===201) assert.equal(json.id,body.id); else assert.equal(json.error.code,'ai_session_busy');
      return body.id;
    }
    const command = async (text,expected)=>{
      await input.fill(text); return submit(()=>send.click(),'command',text,expected);
    };
    const action = (b,rapid=false)=>submit(()=>rapid?b.dblclick():b.click(),'action');
    const prompt = async text=>{await input.fill(text); return submit(()=>send.click(),'prompt',text);};
    async function view(perform,expected='completed') {
      // Exclude every already mounted answer, not just the last matching string:
      // successful (and refused) clicks must receive a new real connector reply.
      const prefix = '#messages article:has(ferry-agent-text)';
      const known = await p.locator(prefix).evaluateAll(rows=>rows.map(r=>r.dataset.messageId));
      const id = await perform(), row = p.locator(prefix+known.map(k=>`:not([data-message-id="${k}"])`).join('')).first();
      await row.waitFor(); const state=await receipt(id);
      assert.equal(state,expected,`control result: ${await row.locator('.message-text').innerText()}`);
      // Pin the physical reply, even after the menu is spent or another reply arrives.
      return p.locator(`#messages article[data-message-id="${await row.getAttribute('data-message-id')}"]`);
    }
    return {command,action,prompt,view,input};
  }
  function choice(text,selected,to) {
    assert.ok(text.includes('Active sessions') && text.includes('→ '+selected));
    assert.ok(text.includes(names.primary) && text.includes(names.other) && !text.includes(names.private));
    const other = to===names.primary ? names.other : names.primary;
    return text.indexOf(to)<text.indexOf(other)?'1':'2';
  }
  const mobile = device(phone), cmd = mobile.command, act = mobile.action, view = mobile.view;
  const local = 'llama.cpp/stock-web-test', cloud = 'fixture-cloud/stock-web-test';
  let row = await view(()=>cmd('/model stock-web-test'),'failed'); assert.match(await row.innerText(),/ambigu/i);
  row = await view(()=>cmd('/model'));
  assert.ok(await button(row,local).isVisible()); assert.ok(await button(row,'🟢 '+cloud).isVisible());
  await shot(phone,row,'model-phone');
  row = await view(()=>act(button(row,local))); assert.ok((await row.innerText()).includes(local));
  row = await view(()=>act(button(row,/Activate/))); assert.ok(await button(row,'🟢 '+local).isVisible());
  // Both IDs are minted in the Web child, after baseline was rendered. Every
  // view/activation below goes through the same Chromium tab and connector.
  const labels = async row=>(await row.locator('.reply-keyboard button').allTextContents()).sort();
  const baseline=await labels(row), hot=await writerStep('addModel'); assert.ok(!baseline.includes(hot));
  row=await view(()=>cmd('/model')); assert.deepEqual(await labels(row),[...baseline,hot].sort());
  await shot(phone,row,'hot-model-phone');
  const open = name=>view(()=>act(button(row,name)));
  row=await open(hot); row=await open(/Activate/); assert.ok(await button(row,'🟢 '+hot).isVisible());
  row=await open(local); row=await open(/Activate/); assert.ok(await button(row,'🟢 '+local).isVisible());
  row=await open(hot); const stale=button(row,/Activate/); assert.ok(await stale.isVisible());
  // No intervening /model or navigation: redemption itself must re-read SDK
  // availability. A new entry even occupies the removed model's provider slot.
  const replacement=await writerStep('replaceModel'); assert.notEqual(replacement,hot);
  row=await view(()=>act(stale),'failed'); assert.match(await row.innerText(),/models changed.*\/model/i);
  row=await view(()=>cmd('/model')); assert.deepEqual(await labels(row),[...baseline,replacement].sort());
  await writerStep('removeModel'); row=await view(()=>cmd('/model')); assert.deepEqual(await labels(row),baseline);

  row = await view(()=>cmd('/sessions')); row = await view(()=>act(button(row,'Active')));
  assert.deepEqual(await row.locator('.reply-keyboard button').allTextContents().then(labels=>labels.filter(x=>/^\d+$/.test(x))),['1','2']);
  await shot(phone,row,'shared-sessions-phone');
  let num = choice(await row.innerText(),names.primary,names.other);
  row = await view(()=>act(button(row,num),true)); assert.ok((await row.innerText()).includes('Connected to '+names.other));
  row = await view(()=>cmd('/sessions active'));
  num = choice(await row.innerText(),names.other,names.primary);
  const back = button(row,num);
  await writerStep('holdSwitch');
  // The genuine external writer prevents an idle claim. This read is also a
  // claim barrier before exercising the previously offered switch ticket.
  let empty = await view(()=>cmd('/queue')); assert.match(await empty.innerText(),/Queue is empty/i);
  const pending = await act(back); assert.equal(await receipt(pending),'queued');
  empty = await view(()=>cmd('/queue')); assert.match(await empty.innerText(),/session change.*waiting|pending.*session change/is);
  assert.equal(await receipt(pending),'queued','/queue neither applied nor cancelled the switch');
  const refused = '/name MUST NOT APPLY', rejectedID = await cmd(refused,409);
  await api(room+'/interactions/'+rejectedID,404); // Definite refusal: no job to poll or clean up.
  await phone.locator('#interaction-feedback').filter({hasText:/Not submitted/i}).waitFor(); assert.equal(await mobile.input.inputValue(),refused);
  await mobile.input.fill(''); assert.doesNotMatch(await phone.locator('#interaction-feedback').innerText(),/Not submitted/i);
  await writerStep('releaseSwitch');
  const returned = phone.locator('#messages ferry-agent-text').filter({hasText:'Connected to '+names.primary}); await returned.waitFor();
  assert.equal(await receipt(pending),'completed');

  const p = await openDesktop(), desktop = device(p);
  await p.locator('#messages ferry-agent-text').filter({hasText:'Connected to '+names.primary}).waitFor();
  await writerStep('hold');
  row = await desktop.view(()=>desktop.command('/status')); assert.match(await row.innerText(),/Pi busy; no active Ferry turn/i);
  const job = await desktop.prompt(waiting);
  row = await desktop.view(()=>desktop.command('/queue')); assert.match(await row.innerText(),/Waiting turns: 1/);
  assert.equal(await receipt(job),'queued'); await shot(p,row,'waiting-queue-desktop');
  row = await desktop.view(()=>desktop.action(button(row,/One waiting browser turn/))); assert.match(await row.innerText(),/Steer is unavailable/);
  row = await desktop.view(()=>desktop.command('/model')); assert.match(await row.innerText(),/Browsing only/);
  // With a real waiting turn an opaque write would get a 409. A read-only
  // model-detail click still works; it offers no model activation.
  row = await desktop.view(()=>desktop.action(button(row,cloud))); assert.ok((await row.innerText()).includes(cloud));
  assert.match(await row.innerText(),/Browsing only/); assert.equal(await button(row,/Activate/).count(),0);
  row = await desktop.view(()=>desktop.command('/model '+cloud),'failed'); assert.match(await row.innerText(),/idle session and empty queue/i);
  assert.equal(await receipt(job),'queued'); await writerStep('release');
  await p.locator('#messages ferry-agent-text').filter({hasText:answer}).waitFor(); assert.equal(await receipt(job),'completed');
  row = await desktop.view(()=>desktop.command('/queue')); assert.match(await row.innerText(),/Queue is empty/i);
  const {messages} = await (await api(room+'/messages?limit=200')).json(); assert.ok(messages.length<200);
  assert.equal(messages.filter(m=>!m.agent && m.text===waiting).length,1); assert.equal(messages.filter(m=>m.agent && m.text===answer).length,1);
  assert.ok(!messages.some(m=>m.text?.includes('MUST NOT APPLY'))); assert.equal(new Set(sent).size,sent.length);
  assert.equal(revisions.size,1,'same connector activation throughout browser controls');
  assert.deepEqual(observed,sent.map(id=>['POST',path,id]),'extra write, implicit retry or cleanup');
}
