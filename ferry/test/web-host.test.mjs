import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

// Both modes use a fake Web factory/registry. The optional unmodified Web image
// additionally supplies real header lookup + locked UI-state archive operations.
for (const mode of ['source','packaged']) test(`Named-port Web host on real SDK (${mode === 'packaged' ? 'pinned passive directory' : 'disposable directory'})`, { skip: mode === 'packaged' && !process.env.FERRY_TEST_WEB_PACKAGE }, async t => {
  const root = await mkdtemp('/tmp/ferry-web-test-'), workspace = join(root,'project'), agentDir = join(root,'agent');
  t.after(() => rm(root,{recursive:true,force:true}));
  await mkdir(workspace); await mkdir(agentDir);
  const result = await promisify(execFile)(process.execPath,[fileURLToPath(new URL('web-host-fixture.mjs',import.meta.url)),mode,process.env.FERRY_TEST_WEB_PACKAGE ?? ''], {
    cwd: workspace, timeout: 30000, env: { HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin', PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE:'1', PI_TELEMETRY:'0',
      AWS_EC2_METADATA_DISABLED:'true', OTEL_SDK_DISABLED:'true', OPENAI_API_KEY:'should-never-be-sent', NODE_ENV:'production' },
  });
  assert.doesNotMatch(result.stdout+result.stderr,/should-never-be-sent|ferry_int_/);
});
