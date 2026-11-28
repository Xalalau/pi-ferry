// Parent-only Linux gates. No host home, workspace parent, inherited provider env or fallback without Landlock.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, realpath, rm, symlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repo = fileURLToPath(new URL('../../',import.meta.url));
export async function disposable(t, prefix) {
  const root = await mkdtemp('/tmp/'+prefix);
  t.after(() => rm(root,{recursive:true,force:true}));
  return root;
}
export async function sandbox(t,pkg) {
  assert.ok(pkg && isAbsolute(pkg),'an absolute Web package path is required');
  assert.ok(process.platform === 'linux' && process.allowedNodeEnvironmentFlags.has('--allow-net'),
    'the opt-in harness requires Linux Landlock/setpriv and Node with network permissions');
  const root = await disposable(t,'ferry-live-pi-'), workspace = join(root,'project'), agentDir = join(root,'agent');
  for (const dir of ['project','agent','tmp','config','data','cache','state','bin']) await mkdir(join(root,dir),{mode:0o700});
  const stock = await realpath(pkg), deps = dirname(dirname(stock));
  assert.ok(basename(deps) === 'node_modules' && stock === join(deps,'@agegr','pi-web'),
    'refusing to grant the child read access outside the pinned node_modules layout');
  await symlink(deps,join(root,'node_modules'),'dir');
  const env = {HOME:root, TMPDIR:join(root,'tmp'), PI_CODING_AGENT_DIR:agentDir, PATH:join(root,'bin'), NODE_PATH:deps,
    XDG_CONFIG_HOME:join(root,'config'), XDG_DATA_HOME:join(root,'data'), XDG_CACHE_HOME:join(root,'cache'), XDG_STATE_HOME:join(root,'state'),
    PI_OFFLINE:'1', PI_TELEMETRY:'0', OTEL_SDK_DISABLED:'true', NEXT_TELEMETRY_DISABLED:'1', AWS_EC2_METADATA_DISABLED:'true', NODE_ENV:'production', OPENSSL_CONF:'/dev/null'};
  return {root, workspace, agentDir, stock, deps, env};
}
export function landlock(root, dirs = [], files = []) {
  const read = 'read-file,read-dir';
  const rw = `${read},write-file,remove-dir,remove-file,make-dir,make-reg,make-fifo,make-sock,make-sym,refer,truncate`;
  const rule = (access,path) => ['--landlock-rule',`path-beneath:${access}:${path}`];
  return ['--nnp','--pdeathsig','KILL','--landlock-access',`fs:${rw}`, ...rule(rw,root),
    ...['/usr/lib','/usr/lib64','/usr/share/zoneinfo',...dirs].filter(existsSync).flatMap(path=>rule(read,path)),
    ...['/etc/ld.so.cache','/dev/urandom','/dev/null',...files].filter(existsSync).flatMap(path=>rule('read-file',path))];
}
export function webArgs(s, fixture, dirs, files, ...args) {
  return [...landlock(s.root,[s.deps,...dirs],[process.execPath,...files]),process.execPath,'--permission','--allow-fs-read=*',`--allow-fs-write=${s.root}`,fixture,s.stock,...args];
}
