// Synthetic profile; evaluate the process policy before importing the bridge.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, symlinkSync, lstatSync, rmSync, renameSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('managed storage keeps atomic config writes off the compatibility link and scratch outside custody', async t => {
  process.env.PI_TELEGRAM_LAYOUT = 'managed';
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'layout-')));
  process.env.PI_CODING_AGENT_DIR = root;
  t.after(() => rmSync(root, { recursive: true }));
  const paths = await import('../dist/lib/paths.js');
  const telegram = join(root, 'extensions', 'telegram');
  mkdirSync(telegram, { recursive: true });
  const link = join(root, 'telegram.json');
  symlinkSync(join(telegram, 'config.json'), link);
  const config = paths.resolveTelegramConfigPath();
  assert.equal(config, join(telegram, 'config.json'));
  writeFileSync(config + '.tmp', '{}', { mode: 0o600 });
  renameSync(config + '.tmp', config);
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.equal(paths.resolveTelegramStatePath(), join(telegram, 'state', 'state.json'));
  assert.equal(paths.resolveTelegramAttachmentsDir(), join(tmpdir(), 'pi', 'telegram', 'attachments'));
  const { telegramStartupPorts } = await import('../dist/lib/lifecycle.js');
  const polling = { onSessionStart() { assert.fail('automatic lock probing in managed mode'); } };
  const connection = { prepare() { assert.fail('carried profile reconnect in managed mode'); } };
  const managed = telegramStartupPorts(paths.managedLayout, polling, connection);
  await managed.polling.onSessionStart();
  assert.equal(managed.connection, undefined);
  assert.deepEqual(telegramStartupPorts(false, polling, connection), { polling, connection });
});
