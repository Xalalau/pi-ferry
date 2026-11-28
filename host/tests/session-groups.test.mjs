import test from 'node:test';
import assert from 'node:assert/strict';
import { filterSessionGroup, sessionGroup, createSessionPicker, SESSION_GROUP_MENU } from '../navigation.mjs';
const a = { id: '11111111-1111-4111-8111-111111111111' };
const b = { id: '22222222-2222-4222-8222-222222222222' };
test('Web archivedAt including zero partitions saved sessions without writes', () => {
  for (const archivedAt of [0, 12345]) {
    const state = { sessions: { [b.id]: { archivedAt } } };
    const original = JSON.stringify(state);
    assert.deepEqual(filterSessionGroup([a,b], state, 'active'), [a]);
    assert.deepEqual(filterSessionGroup([a,b], state, 'archived'), [b]);
    assert.equal(JSON.stringify(state), original);
  }
});
test('missing and invalid metadata are not archived; empty groups work', () => {
  for (const value of [undefined, null, '123', -1, Infinity, NaN]) {
    const state = { sessions: { [a.id]: { archivedAt: value } } };
    assert.deepEqual(filterSessionGroup([a], state, 'active'), [a]);
    assert.deepEqual(filterSessionGroup([a], state, 'archived'), []);
  }
  assert.deepEqual(filterSessionGroup([], {}, 'archived'), []);
  assert.throws(() => filterSessionGroup([], {}, 'all'));
});
test('category commands have explicit aliases and no prototype lookup', () => {
  for (const value of ['active','Ativas']) assert.equal(sessionGroup(value), 'active');
  for (const value of ['archived','Arquivadas']) assert.equal(sessionGroup(value), 'archived');
  for (const value of ['constructor','__proto__','page 2','1']) assert.equal(sessionGroup(value), null);
  assert.ok(SESSION_GROUP_MENU.includes('/sessions active'));
  assert.ok(SESSION_GROUP_MENU.includes('/sessions archived'));
});
test('archival change cannot remap a previously displayed numbered choice', () => {
  const picker = createSessionPicker(); picker.show([a,b]);
  const current = filterSessionGroup([a,b], { sessions: { [a.id]: { archivedAt: 1 } } }, 'active');
  assert.ok(picker.resolve('1', current).error);
  assert.equal(picker.resolve('2', current).info.id, b.id);
});
