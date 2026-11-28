// Opt-in qualification of the installed stock session factory, not a Web registry double.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, realpath, rm, symlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const pkg = process.env.FERRY_TEST_WEB_PACKAGE;
const repo = fileURLToPath(new URL('../../', import.meta.url));
const fixture = fileURLToPath(new URL('live-pi-web-fixture.mjs', import.meta.url));

test('stock Pi Web: real regular sessions, exact Ferry selection, native context and follow-up', {
  skip: process.env.FERRY_TEST_LIVE_WEB !== '1' && 'opt in with FERRY_TEST_LIVE_WEB=1 and FERRY_TEST_WEB_PACKAGE',
  timeout: 60000,
}, async t => {
  assert.ok(pkg && isAbsolute(pkg), 'an absolute Web package path is required');
  // Fail closed rather than run ambient Web discovery on an unqualified machine.
  assert.ok(process.platform === 'linux' && process.allowedNodeEnvironmentFlags.has('--allow-net'),
    'the opt-in harness requires Linux Landlock/setpriv and Node with network permissions');
  const root = await mkdtemp('/tmp/ferry-live-pi-');
  t.after(() => rm(root, { force: true, recursive: true }));
  const workspace = join(root, 'project'), agentDir = join(root, 'agent');
  for (const dir of ['project','agent','tmp','config','data','cache','state','bin']) await mkdir(join(root, dir));
  const stock = await realpath(pkg), deps = dirname(dirname(stock));
  assert.ok(basename(deps) === 'node_modules' && stock === join(deps,'@agegr','pi-web'),
    'refusing to grant the child read access outside the pinned node_modules layout');
  await symlink(deps,join(root,'node_modules'),'dir'); // Stock Web resolves its SDK relative to the process cwd.
  // Node's permission model denies network/child processes. Landlock independently
  // confines actual file opens (also native modules) without allowing reads of a
  // host home, /tmp siblings or the workspace's parent. Walk-up stat probes by
  // stock Web/SDK and private-token intake do not require reading those folders.
  const read = 'read-file,read-dir';
  const rw = `${read},write-file,remove-dir,remove-file,make-dir,make-reg,make-fifo,make-sock,make-sym,refer,truncate`;
  const rule = (access, path) => ['--landlock-rule', `path-beneath:${access}:${path}`];
  const dirs = ['/usr/lib','/usr/lib64','/usr/share/zoneinfo',deps,...['ferry','host','dist','node_modules'].map(p => join(repo,p))];
  const files = [process.execPath,'/etc/ld.so.cache','/dev/urandom','/dev/null',join(repo,'package.json')];
  const args = ['--nnp','--landlock-access',`fs:${rw}`, ...rule(rw,root),
    ...dirs.filter(existsSync).flatMap(path => rule(read,path)), ...files.filter(existsSync).flatMap(path => rule('read-file',path)),
    process.execPath,'--permission','--allow-fs-read=*',`--allow-fs-write=${root}`,fixture,stock];
  const env = { HOME:root, TMPDIR:join(root,'tmp'), PI_CODING_AGENT_DIR:agentDir, PATH:join(root,'bin'), NODE_PATH:deps,
    XDG_CONFIG_HOME:join(root,'config'), XDG_DATA_HOME:join(root,'data'), XDG_CACHE_HOME:join(root,'cache'), XDG_STATE_HOME:join(root,'state'),
    PI_OFFLINE:'1', PI_TELEMETRY:'0', OTEL_SDK_DISABLED:'true', NEXT_TELEMETRY_DISABLED:'1', AWS_EC2_METADATA_DISABLED:'true', NODE_ENV:'production', OPENSSL_CONF:'/dev/null' };
  let result;
  try {
    result = await promisify(execFile)('/usr/bin/setpriv',args,{ cwd:workspace, env, timeout:50000, killSignal:'SIGKILL', maxBuffer:65536 });
  } catch (err) {
    const diagnostic = `${err.stderr ?? ''}\n${err.stdout ?? ''}`.replace(/ferry_int_[A-Za-z0-9_-]+/g,'[fixture token]');
    throw Error(`Pinned Web child failed (${err.code ?? err.signal}):\n${diagnostic.slice(-3500)}`);
  }
  assert.ok(!/ferry_int_/.test(result.stdout + result.stderr),'fixture credential leaked into output');
  assert.match(result.stdout,/^LIVE_PI_WEB_OK$/m);
  t.diagnostic('Three normal Web-visible roots; exact-ID sharing/selection; stock read tool and context-preserving follow-up over in-memory HTTP.');
});
