import test from 'node:test';
import assert from 'node:assert/strict';
import { createAlertLedger, uniqueSessionPrefix } from '../core.mjs';
const id = '11111111-1111-4111-8111-111111111111';
const request = { id: 'alert-one', sourceId: id, text: 'Hello, operator!' };
function fixture({ selected = true, records = [], send, save } = {}) {
  const sent = [];
  const ledger = createAlertLedger({ getSelection: () => selected, loadAlerts: () => records,
    saveAlerts: value => { records = value; save?.(value); },
    send: async text => { sent.push(text); return send ? send(text) : { ok: true }; },
  });
  return { ledger, sent, records: () => records };
}
test('UUIDv7 sessions sharing their first eight characters get distinct navigable prefixes', () => {
  const ids = ['abcdefab-1111-7777-8888-111111111111', 'abcdefab-2222-7777-8888-222222222222'];
  assert.notEqual(uniqueSessionPrefix(ids[0], ids), uniqueSessionPrefix(ids[1], ids));
  assert.equal(ids.filter(id => id.startsWith(uniqueSessionPrefix(ids[0], ids))).length, 1);
});
test('an already unique prefix stays short', () => { assert.equal(uniqueSessionPrefix(id,[id]),id.slice(0,8)); });
test('alert needs an explicitly selected live destination', async () => {
  const f = fixture({ selected: false }); await assert.rejects(f.ledger.alert(request), /not attached/); assert.equal(f.sent.length, 0);
});
test('Unicode alert uses bridge-confirmed result and fixed source label', async () => {
  const f = fixture(); assert.deepEqual(await f.ledger.alert(request), { delivered: true, duplicate: false });
  assert.match(f.sent[0], /Hello, operator/); assert.match(f.sent[0], /11111111/); assert.equal(f.records()[0][1].status, 'delivered');
});
test('async source labels include the session code and name without duplicate delivery', async () => {
  const sent = [];
  const ledger = createAlertLedger({ getSelection: () => true, loadAlerts: () => [], saveAlerts: () => {},
    sourceLabel: async source => `${source.slice(0,13)} — Named session`, send: async text => { sent.push(text); return {ok:true}; } });
  await Promise.all([ledger.alert(request), ledger.alert(request)]);
  assert.equal(sent.length,1); assert.match(sent[0], /11111111-1111 — Named session/);
});
test('delivered alert ID is not resent', async () => {
  const f = fixture(); await f.ledger.alert(request); assert.equal((await f.ledger.alert(request)).duplicate, true); assert.equal(f.sent.length, 1);
});
test('same ID and different payload is rejected', async () => {
  const f = fixture(); await f.ledger.alert(request); await assert.rejects(f.ledger.alert({ ...request, text: 'different' }), /different content/);
});
test('concurrent duplicates share one transport operation', async () => {
  let finish; const f = fixture({ send: () => new Promise(resolve => { finish = resolve; }) });
  const a = f.ledger.alert(request), b = f.ledger.alert(request); finish({ ok: true });
  assert.deepEqual(await a, await b); assert.equal(f.sent.length, 1);
});
test('unknown delivery is journaled and never blindly retried after restart', async () => {
  const f = fixture({ send: () => ({ ok: false, reason: 'commit-unknown' }) });
  await assert.rejects(f.ledger.alert(request), /Do not retry/);
  const restored = fixture({ records: f.records() });
  await assert.rejects(restored.ledger.alert(request), /unknown/); assert.equal(restored.sent.length, 0);
});
test('pending crash receipt prevents a send', async () => {
  let snapshot; const f = fixture({ save: value => { snapshot ||= structuredClone(value); } }); await f.ledger.alert(request);
  const restored = fixture({ records: snapshot }); await assert.rejects(restored.ledger.alert(request), /unknown/); assert.equal(restored.sent.length, 0);
});
test('persist failure before admission has no external effect', async () => {
  const f = fixture({ save: () => { throw Error('disk unavailable'); } }); await assert.rejects(f.ledger.alert(request), /disk/); assert.equal(f.sent.length, 0);
});
for (const [label, invalid] of [['empty text',{ text: '' }], ['oversized text',{ text: 'x'.repeat(4001) }], ['invalid source',{ sourceId: '../bad' }], ['title type',{ title: 1 }], ['oversized title',{ title:'x'.repeat(121) }], ['empty ID',{ id:'' }]]) {
  test(`invalid ${label} is rejected before sending`, async () => { const f=fixture(); await assert.rejects(f.ledger.alert({...request,...invalid}),/Invalid/); assert.equal(f.sent.length,0); });
}
test('receipt retention is bounded', async () => {
  const f = fixture(); for (let index=0;index<280;index++) await f.ledger.alert({...request,id:'alert-'+index}); assert.equal(f.records().length,256);
});
test('stopped receiver cannot alert', async () => { const f=fixture(); f.ledger.stop(); await assert.rejects(f.ledger.alert(request), /not attached/); });
