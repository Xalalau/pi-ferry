// Verify the operator entrypoint without granting a session, a credential or a model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
const cli = fileURLToPath(new URL('../connect.mjs', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url)));
test('offline help explains AI token setup from the joined browser through first use and revocation', () => {
  assert.equal(manifest.scripts.ferry, 'node ferry/connect.mjs');
  assert.ok(manifest.files.includes('ferry/*.mjs'));
  assert.ok(manifest.private);
  assert.ok(!manifest.pi.extensions.some(name => name.includes('/ferry/')));
  for (const flag of ['--help', '-h']) {
    const out = spawnSync(process.execPath, [cli, flag], { encoding:'utf8', cwd:'/', timeout:5000, env:{HOME:'/nonexistent',PI_OFFLINE:'1'} });
    assert.equal(out.status, 0, out.stderr); assert.equal(out.stderr, '');
    const help = out.stdout.replace(/\s+/g, ' ');
    assert.match(help, /Settings → Integrations → AI compatibility.*Generate AI token/i);
    assert.match(help, /existing local app password if a local lock is set/i);
    assert.match(help, /AI token is shown only once.*owner-only file.*0600.*0700.*--token-file/i);
    assert.match(help, /API tokens \(Read only or Read and write\) cannot replace an AI token/i);
    assert.match(help, /Connector online.*\/start.*\/help/i);
    assert.match(help, /Manage AI token.*issuing device.*regenerate.*revoke/i);
    for (const label of ['--ferry-origin', '--model-origin', '--model-id', '--reasoning-model-id', 'No Telegram']) assert.ok(help.includes(label), label);
    assert.doesNotMatch(help, /device[\s_-]*ids?\b|FERRY_AI_OPERATOR|\benvironment variables?\b|\.env\b|\bdocker compose\b|\brestart\b.{0,40}\b(?:Ferry|server|container)\b/i);
  }
});
