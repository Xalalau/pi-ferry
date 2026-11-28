// Opt-in qualification of the installed stock session factory, not a Web registry double.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { repo, sandbox, webArgs } from './live-pi-web-sandbox.mjs';

const fixture = fileURLToPath(new URL('live-pi-web-fixture.mjs', import.meta.url));

test('stock Pi Web: real regular sessions, exact Ferry selection, native context and follow-up', {
  skip: process.env.FERRY_TEST_LIVE_WEB !== '1' && 'opt in with FERRY_TEST_LIVE_WEB=1 and FERRY_TEST_WEB_PACKAGE',
  timeout: 60000,
}, async t => {
  const s = await sandbox(t,process.env.FERRY_TEST_WEB_PACKAGE);
  const args = webArgs(s,fixture,['ferry','host','dist','node_modules'].map(p=>join(repo,p)),[join(repo,'package.json')]);
  let result;
  try {
    result = await promisify(execFile)('/usr/bin/setpriv',args,{ cwd:s.workspace, env:s.env, timeout:50000, killSignal:'SIGKILL', maxBuffer:65536 });
  } catch (err) {
    const diagnostic = `${err.stderr ?? ''}\n${err.stdout ?? ''}`.replace(/ferry_int_[A-Za-z0-9_-]+/g,'[fixture token]');
    throw Error(`Pinned Web child failed (${err.code ?? err.signal}):\n${diagnostic.slice(-3500)}`);
  }
  assert.ok(!/ferry_int_/.test(result.stdout + result.stderr),'fixture credential leaked into output');
  assert.match(result.stdout,/^LIVE_PI_WEB_OK$/m);
  t.diagnostic('Three normal Web-visible roots; exact-ID sharing/selection, status and per-session withdrawal; stock read tool and context-preserving follow-up over in-memory HTTP.');
});
