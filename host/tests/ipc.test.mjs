import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import net from 'node:net';
import { listenAlerts } from '../ipc.mjs';
import { requestAlert } from '../client.mjs';
import authorizedAlerts from '../alerts.mjs';
import serviceClient from '../extension.mjs';
const temp = () => mkdtempSync(join(tmpdir(), 'telegram-ipc-'));

test('real Unix IPC sends Unicode and returns confirmed delivery, mode 0600', async () => {
  const folder = temp(), path = join(folder, 'alert.sock');
  const seen = [];
  const close = await listenAlerts(path, async request => { seen.push(request); return { delivered: true, duplicate: false }; });
  try {
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const request = { id: 'test', sourceId: 'abcdefgh', text: 'Hello, operator! 🔔' };
    const result = await requestAlert(request, { path }); assert.equal(result.delivered, true); assert.deepEqual(seen, [request]);
    await assert.rejects(listenAlerts(path, async () => ({})), /Another/);
  } finally { await close(); rmSync(folder, { recursive: true }); }
});
test('receiver does not replace unrelated files', async () => {
  const folder = temp(), path = join(folder, 'alert.sock'); writeFileSync(path, 'keep');
  try { await assert.rejects(listenAlerts(path, async () => ({})), /non-socket/); assert.equal(readFileSync(path, 'utf8'), 'keep'); }
  finally { rmSync(folder, { recursive: true }); }
});
test('malformed IPC is rejected without alert effects', async () => {
  const folder = temp(), path = join(folder, 'alert.sock'); let calls = 0;
  const close = await listenAlerts(path, async () => { calls++; });
  try {
    const result = await new Promise((resolve, reject) => { let data = ''; const socket = net.createConnection(path); socket.on('error', reject); socket.on('connect', () => socket.write('not json\n')); socket.on('data', chunk => { data += chunk; }); socket.on('end', () => resolve(JSON.parse(data))); });
    assert.equal(result.ok, false); assert.equal(calls, 0);
  } finally { await close(); rmSync(folder, { recursive: true }); }
});
test('receiver failure is not reported as delivery', async () => {
  const folder = temp(), path = join(folder, 'alert.sock'); const close = await listenAlerts(path, async () => { throw Error('Outcome unknown.'); });
  try { await assert.rejects(requestAlert({ text: 'x' }, { path }), /Outcome unknown/); }
  finally { await close(); rmSync(folder, { recursive: true }); }
});
test('unavailable receiver is an explicit error', async () => {
  await assert.rejects(requestAlert({ text: 'x' }, { path: join(import.meta.dirname, 'nonexistent.sock') }), /unavailable/);
});
test('already-aborted alert does not open a connection', async () => {
  const controller = new AbortController(); controller.abort(); await assert.rejects(requestAlert({}, { signal: controller.signal }), /before delivery/);
});
test('only the explicit alert resource registers the tool, without choosing a destination', () => {
  let tool;
  const pi = { registerTool(value) { tool = value; }, registerCommand() {}, on() {} };
  serviceClient(pi); assert.equal(tool, undefined);
  authorizedAlerts(pi);
  assert.equal(tool.name, 'alert_user_telegram'); assert.deepEqual(Object.keys(tool.parameters.properties), ['text', 'title']);
});
