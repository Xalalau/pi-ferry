// Verify the operator entrypoint without granting a session, a credential or a model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
const cli = fileURLToPath(new URL('../connect.mjs', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url)));
test('Ferry package entrypoint provides offline help and never needs Telegram pairing', () => {
  assert.equal(manifest.scripts.ferry, 'node ferry/connect.mjs');
  assert.ok(manifest.files.includes('ferry/*.mjs'));
  assert.ok(manifest.private);
  assert.ok(!manifest.pi.extensions.some(name => name.includes('/ferry/')));
  for (const flag of ['--help', '-h']) {
    const out = spawnSync(process.execPath, [cli, flag], { encoding:'utf8', cwd:'/', timeout:5000, env:{HOME:'/nonexistent',PI_OFFLINE:'1'} });
    assert.equal(out.status, 0, out.stderr); assert.equal(out.stderr, '');
    for (const label of ['--token-file', '--model-id', 'FERRY_AI_OPERATOR_DEVICE_IDS', '/start', 'No Telegram']) assert.ok(out.stdout.includes(label));
  }
});
