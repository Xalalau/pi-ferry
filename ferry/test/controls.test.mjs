// Donor trace/regressions: real host picker and compiled native status/model/thinking,
// settings and new/compact callback paths, through the same claim projection as the worker.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { COMMANDS, completeBotCommands, SERVICE_HELP } from '../../host/navigation.mjs';
import { ownerControls } from '../../host/owner-controls.mjs';
import { buildStatusReplyMarkup } from '../../dist/lib/menu-status.js';
import { buildThinkingMenuReplyMarkup } from '../../dist/lib/menu-thinking.js';
import { createControls } from '../controls.mjs';
import { startModel, textOf } from './model-fixture.mjs';

const base = { busy: false, queued: 0, signal: new AbortController().signal, interrupt: assert.fail };
const cell = (v, label) => { const b = v.inline_keyboard?.flat().find(x => label.test(x.text)); assert.ok(b, `missing ${label}: ${v.text}`); assert.ok(!('prompt' in b)); return b.command; };
const secretPick = (v, label) => { const cmd = cell(v, label); assert.match(cmd, /^\/pick [0-9a-f]{32}$/); assert.ok(!v.text.includes(cmd)); return cmd; };

test('actual isolated AgentSessions: native panels, chosen settings, confirmed compact/new and session continuity', { timeout: 30000 }, async () => {
  const scratch = await mkdtemp('/tmp/ferry-controls-'), cwd = process.cwd(), env = { ...process.env }, oldFetch = globalThis.fetch;
  const model = await startModel(); let pi;
  try {
    process.chdir(scratch); for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, { HOME: scratch, PI_CODING_AGENT_DIR: scratch, TMPDIR: scratch, PI_OFFLINE: '1', PI_TELEMETRY: '0', AWS_EC2_METADATA_DISABLED: 'true' });
    globalThis.fetch = async () => { throw Error('Ambient network forbidden.'); };
    const { createLocalSession } = await import('../session.mjs');
    pi = await createLocalSession(scratch, { origin: model.origin, ids: ['fixture','plain'], reasoningIds: ['fixture'] });
    const controls = createControls(pi), cmd = async (text, ctx = {}) => controls.command(text, { ...base, ...ctx });
    const origin = pi.info().id;
    let view = await cmd('/start');
    assert.deepEqual(view.inline_keyboard.map(row => row.map(b => b.text)), buildStatusReplyMarkup({ id:'fixture', provider:'ferry-local', reasoning:true },'off',0).inline_keyboard.map(row => row.map(b => b.text)));
    assert.deepEqual(view.inline_keyboard.map(row => row.map(b => b.command)), [['/model'],['/thinking'],['/queue'],['/settings']]);
    assert.match(view.text, /Status: idle\nContext:/); assert.doesNotMatch(view.text, /<b>|<code>/);
    assert.deepEqual((await cmd('/help')).text.split('\n\n')[0].split('\n').map(line => line.split(' ')[0]), COMMANDS.map(c => '/'+c.command));
    view = await cmd('/model'); view = await cmd(secretPick(view,/plain/));
    view = await cmd(secretPick(view,/Activate/)); assert.equal(pi.info().model,'plain');
    assert.equal((await cmd('/start')).inline_keyboard.length,3,'native status omits Thinking for non-reasoning models');
    assert.ok((await cmd('/thinking high')).error); assert.ok((await cmd('/model external/surprise')).error);
    await cmd('/model fixture'); view = await cmd('/thinking');
    const allowed = pi.thinkingLevels();
    const donor = buildThinkingMenuReplyMarkup('off').inline_keyboard.flat().filter(b => b.callback_data === 'menu:back' || allowed.includes(b.callback_data.split(':').at(-1)));
    assert.deepEqual(view.inline_keyboard.flat().map(b=>b.text),donor.map(b=>b.text));
    await cmd(secretPick(view,/^high$/)); assert.equal(pi.info().thinking,'high');
    await cmd('/name First fixture'); assert.equal(pi.info().name,'First fixture');
    assert.ok((await cmd('/name a\n/stop')).error); assert.ok((await cmd('/name '+'é'.repeat(41))).error);
    view = await cmd('/settings'); assert.doesNotMatch(JSON.stringify(view), /draft preview|voice reply|thread cleanup/i);
    view = await cmd(secretPick(view,/Time injection/)); await cmd(secretPick(view,/^always$/));
    assert.match(controls.turnText('literal'), /^\[time\] .+ UTC\nliteral$/);
    let confirmed = secretPick(await cmd('/compact'), /yes/i);
    assert.match((await cmd(confirmed)).text, /Nothing to compact/); assert.equal(model.calls.length,0);
    // Force the actual SDK summary path, not a synthetic success message.
    for (let n=0;n<3;n++) { controls.beforeTurn(); await pi.run(controls.turnText(('original marker '+n+' ').repeat(500)), base.signal); }
    assert.equal(model.calls.length,3); assert.equal(model.calls[0].reasoning_effort,'high');
    confirmed = secretPick(await cmd('/compact'), /yes/i); view = await cmd(confirmed);
    assert.match(view.text,/Compaction completed/); assert.ok(model.calls.length > 3);
    assert.ok(model.calls.slice(3).some(c => /conversation/i.test(textOf(c.messages.at(-1)))));
    const afterCompact = model.calls.length; assert.ok((await cmd(confirmed)).error); assert.equal(model.calls.length,afterCompact);
    view = await cmd('/new'); const yes = secretPick(view,/yes/i), no = secretPick(view,/no/i);
    assert.match((await cmd(no)).text,/cancelled/i); assert.ok((await cmd(yes)).error); assert.equal(pi.info().id,origin);
    assert.ok((await cmd('/new',{queued:1})).error); assert.ok((await cmd('/disconnect',{busy:true})).error);
    confirmed = secretPick(await cmd('/new'), /yes/i); assert.ok(!(await cmd(confirmed)).error);
    assert.notEqual(pi.info().id,origin); assert.equal(controls.turnText('literal'),'literal'); assert.ok((await cmd(confirmed)).error);
    assert.match((await cmd('/disconnect')).text,/preserved/i); assert.equal(pi.state(),'detached');
    assert.ok((await cmd('/model')).error); assert.match((await cmd('/status')).text,/No selected/);
    view = await cmd('/sessions active'); assert.match(view.text,/First fixture/); view = await cmd(secretPick(view,/^1$/));
    assert.ok(!view.error, view.text); assert.equal(pi.info().id,origin); assert.equal(pi.info().name,'First fixture');
    assert.match(controls.turnText('restored'), / UTC\nrestored$/);
    view = await cmd('/sessions'); assert.ok(!(await cmd(secretPick(view,/Archive selected/))).error);
    assert.match((await cmd('/sessions archived')).text,/First fixture/); assert.equal(model.calls.length,afterCompact);
  } finally {
    pi?.close(); globalThis.fetch = oldFetch; process.chdir(cwd); for (const k of Object.keys(process.env)) delete process.env[k]; Object.assign(process.env,env);
    await model.close(); await rm(scratch,{recursive:true,force:true});
  }
});

test('only the live Ferry panel and catalogue describe shared Pi Web controls', async () => {
  const pi = { info: () => ({ id: 'ferry-help', model: 'fixture', thinking: 'off' }), state: () => 'idle' };
  const standalone = createControls(pi), live = createControls({ ...pi, mode: 'live-pi' });
  const help = (await live.command('/help', base)).text;
  assert.deepEqual(help.match(/^\/\w+(?= — )/gm), COMMANDS.map(c => '/' + c.command));
  assert.match(help, /^\/sessions — .*shared in this activation/m);
  assert.match(help, /^\/compact — .*manually in Pi Web.*does not start compaction/m);
  assert.match(help, /^\/queue — .*only Ferry.*not the Pi Web or Telegram queue/m);
  assert.match(help, /^\/abort — .*whatever the selected Pi session is doing; keep Ferry’s waiting turns/m);
  assert.match(help, /^\/stop — .*clear Ferry’s waiting turns/m);
  const delivery = /final text and optional follow-up buttons, not attachments, voice or tool approvals/;
  assert.match(help, delivery);
  assert.match(help, /In Pi Web only: \/ferry-unshare .*unselected session; \/ferry-disconnect stops the whole Ferry receiver/);
  const panel = await live.command('/start', base), ordinary = await standalone.command('/start', base);
  assert.match(panel.text, delivery); assert.match(panel.text, /\/help/);
  assert.deepEqual(panel.inline_keyboard, ordinary.inline_keyboard);
  assert.doesNotMatch(ordinary.text, /Live Pi Web/);
  assert.equal((await live.command('/status', base)).text, ordinary.text);
  assert.match((await standalone.command('/help', base)).text, /^\/compact — Compact context$/m);

  // Exercise the Telegram owner's own /help path, including its separate command template catalogue.
  const replies = [], native = completeBotCommands([{ command: 'review', description: 'Review a change' }]);
  const telegram = ownerControls({ ownerId: 1, runtime: () => ({ assertOwner() {},
    catalogue: () => native.map(c => `/${c.command} — ${c.description}`).join('\n') }),
    reply: async text => replies.push(text), report: assert.fail });
  await telegram({ message: { text: '/help', chat: { type: 'private', id: 1 }, from: { id: 1, is_bot: false } } }, { assertCurrent() {} });
  assert.equal(replies.length, 2); assert.equal(replies[1], SERVICE_HELP);
  assert.match(replies[0], /^\/review — Review a change$/m);
  assert.match(replies[0], /^\/compact — Compact context$/m); assert.doesNotMatch(replies.join('\n'), /Ferry/);
});

test('directory port: stable 12-item page snapshots, source/expiry/replay and missing-target fences', async () => {
  const rows = Array.from({length:16},(_,i)=>({id:'ferry-unit-'+String(i+1).padStart(2,'0'),name:'Name '+(i+1), archived:false, firstMessage:'NEVER PUBLISH TRANSCRIPT'}));
  let listed=[...rows], selected=rows[0], clock=0, writes=0;
  const pi={info:()=>({...selected, model:'mock',thinking:'off'}), state:()=> 'idle', listSessions:async()=>listed, async selectSession(id){ writes++; selected=listed.find(r=>r.id===id); }};
  const c=createControls(pi,{now:()=>clock}), cmd=(s,ctx={})=>c.command(s,{...base,...ctx});
  let v=await cmd('/sessions active'); assert.match(v.text,/page 1\/2/); assert.doesNotMatch(v.text,/13\.|TRANSCRIPT|shared with Ferry/);
  const old=secretPick(v,/^2$/); listed.reverse(); v=await cmd('/sessions page 2'); assert.match(v.text,/13\. Name 13/); assert.ok((await cmd(old)).error);
  assert.ok(!(await cmd('/sessions 13')).error); assert.equal(selected,rows[12]); assert.equal(writes,1);
  await cmd('/sessions active'); assert.ok((await cmd('/sessions ferry-unit-')).error); assert.ok((await cmd('/sessions 999')).error);
  v=await cmd('/sessions active'); let choice=secretPick(v,/^2$/); listed.splice(1,1);
  assert.ok((await cmd(choice)).error); assert.equal(writes,1);
  v=await cmd('/sessions active'); choice=secretPick(v,/^2$/); clock+=300001; assert.ok((await cmd(choice)).error); assert.ok((await cmd('/sessions 2')).error);
  assert.ok((await cmd('/sessions page 2')).error); assert.equal(writes,1);
  v=await cmd('/sessions active'); choice=secretPick(v,/^2$/); selected=rows[0]; assert.ok((await cmd(choice)).error); assert.equal(writes,1);
  v=await cmd('/sessions active'); choice=secretPick(v,/^2$/); assert.ok((await cmd(choice,{queued:1})).error); assert.ok((await cmd(choice)).error); assert.equal(writes,1);
  const c2=createControls(pi); assert.ok((await c2.command(secretPick(await cmd('/sessions active'),/^1$/),base)).error);
});
