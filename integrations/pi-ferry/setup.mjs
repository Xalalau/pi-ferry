// Interactive convenience front end; install.mjs remains the only snapshot/rollback owner.
import { spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const installer = fileURLToPath(new URL('install.mjs', import.meta.url));
function invoke(action, args) {
  const r = spawnSync(process.execPath, [installer, action, ...args], { encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw Error('Snapshot check refused. Run install.mjs inspect for details; do not change profile permissions.');
  return JSON.parse(r.stdout);
}
export async function setup(agentDir, { ask, print }) {
  if (!agentDir || agentDir === '/' || resolve(agentDir) !== agentDir) throw Error('Use an absolute, canonical Pi agent directory.');
  const args = ['--agent-dir', agentDir];
  const group = [agentDir, join(agentDir, 'extensions')].some(path => {
    const s = lstatSync(path, { throwIfNoEntry: false }); return s && (s.mode & 0o020);
  });
  if (group) {
    print('This profile has group-writable parents. Anyone able to replace an extension there can run code as Pi. Do not continue on an untrusted shared volume.');
    if (!await ask(`Trust ALL writers of primary group ${process.getegid()} for ${agentDir}?`)) return false;
    args.push('--trust-profile-group');
  }
  const p = invoke('inspect', args);
  if (p.occupied) throw Error('The pi-ferry sibling already exists. Nothing overwritten. See the upgrade instructions.');
  print(`Install the Ferry extension only:\n  ${p.target}\n  ${p.files} files · SHA-256 ${p.sha256}\nIf a standalone pi-ferry package or another Ferry extension path is already configured, cancel; do not install both.\nNo Telegram changes, token access, connection or service restart.`);
  if (!await ask('Install this reviewed snapshot?')) return false;
  const pinned = ['--agent-dir', agentDir, '--expect', p.sha256, ...(group ? ['--trust-profile-group'] : [])];
  invoke('install', pinned); invoke('check', pinned);
  print(`Verified. Keep this receipt digest outside the profile for removal or upgrade: ${p.sha256}\nOpen a fresh regular Pi Web session when ready, then use /ferry-connect. Nothing is connected yet.`);
  return true;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [flag, dir, ...extra] = process.argv.slice(2);
  if (flag !== '--agent-dir' || !dir || extra.length || !process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('Usage (interactive terminal): node integrations/pi-ferry/setup.mjs --agent-dir /absolute/pi/agent'); process.exitCode = 1;
  } else {
    const ui = createInterface({ input: process.stdin, output: process.stdout });
    try { if (!await setup(dir, { print: text => console.log(text), ask: async text => (await ui.question(`${text} [y/N] `)).trim().toLowerCase() === 'y' })) console.log('Cancelled; nothing installed.'); }
    catch (e) { console.error(e.code ? 'Ferry setup refused: profile unavailable.' : e.message); process.exitCode = 1; }
    finally { ui.close(); }
  }
}
