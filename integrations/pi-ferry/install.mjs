// Offline POSIX snapshot installer. Neither inspect nor install evaluates checkout code.
import { createHash } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const checkout = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const format = 'pi-ferry-offline-snapshot-v1', receiptName = 'ferry-install.json';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const refuse = message => { throw Error(message); };
const hex = /^[a-f0-9]{64}$/;
const safeName = /^[a-zA-Z0-9_@-][a-zA-Z0-9._@-]*$/;
const optionalStat = path => lstatSync(path, { throwIfNoEntry: false });

// Live Pi Web adapter only. Deliberately omit CLI, isolated provider, Web
// service/Telegram entrypoints, config, native binaries, and the root manifest.
const ferry = `controls live-connection live-pi-session live-pi-turn live-pi-web live-progress live-templates live-transport local media media-stage media-tool pi-extension queue-controls views voice voice-provider voice-settings web-host worker`;
const host = `core navigation owner-controls pi-web web-directory`;
const helpers = `bus-transport channel-posts commands config delivery generative-apps journal keyboard locks loop-lag machine media menu-model menu-queue menu-settings menu-status menu-thinking model outbound-attachments outbound-buttons outbound-markup paths pi polling process-identity prompts queue rendering replies sections status target telegram-api time-injection turns updates voice wire workspace-admission`;
const box = 'node_modules/@sinclair/typebox';
// 0.34.49 MIT: sorted [package-relative path, SHA-256(bytes)] for license
// and build/esm/**/*.mjs, not an arbitrary checkout node_modules subtree.
const boxDigest = 'f85a868bc45bc0e46d9a3bacedfd4049005f1c5d40bcbbffa4dfd31c92f2f8fe';

function fileBytes(path, installed = false) {
  const s = lstatSync(path);
  if (!s.isFile() || s.nlink !== 1 || realpathSync(path) !== path || s.size > 8 * 1024 * 1024 ||
      (installed && (s.uid !== process.geteuid() || (s.mode & 0o7777) !== 0o600))) refuse('Expected an unlinked regular snapshot file with trusted permissions.');
  return readFileSync(path);
}
// Only trusted, literal allowlist paths (or entries checked by the TypeBox subtree digest).
export function sourceBytes(relative) { return fileBytes(join(checkout, relative)); }
function sortedEntries(map) { return [...map.keys()].sort().map(name => [name, digest(map.get(name))]); }
export function snapshot() {
  const files = new Map();
  const copy = (src, dest = `runtime/${src}`) => files.set(dest, sourceBytes(src));
  copy('integrations/pi-ferry/index.ts', 'index.ts');
  copy('LICENSE'); copy('ferry/NOTICE');
  for (const [dir, list, suffix] of [['ferry', ferry, 'mjs'], ['host', host, 'mjs'], ['dist/lib', helpers, 'js']]) {
    for (const name of list.split(' ')) copy(`${dir}/${name}.${suffix}`);
  }
  files.set('runtime/package.json', Buffer.from('{"private":true,"type":"module"}\n'));

  const es = new Map();
  const add = name => es.set(name, sourceBytes(`${box}/${name}`));
  function walk(dir) {
    const path = join(checkout, box, dir);
    if (realpathSync(path) !== path) refuse('Indirect TypeBox distribution.');
    for (const e of readdirSync(path, { withFileTypes: true })) {
      if (!safeName.test(e.name) || e.isSymbolicLink()) refuse('Unexpected TypeBox distribution.');
      if (e.isDirectory()) walk(`${dir}/${e.name}`);
      else if (e.name.endsWith('.mjs')) add(`${dir}/${e.name}`);
    }
  }
  walk('build/esm'); add('license');
  if (digest(JSON.stringify(sortedEntries(es))) !== boxDigest) refuse('Prepared TypeBox ESM distribution does not match the reviewed dependency.');
  for (const [name, bytes] of es) files.set(`runtime/${box}/${name}`, bytes);
  files.set(`runtime/${box}/package.json`, Buffer.from('{"name":"@sinclair/typebox","version":"0.34.49","private":true,"exports":"./build/esm/index.mjs"}\n'));
  const receipt = Buffer.from(JSON.stringify({ format, files: sortedEntries(files) }) + '\n');
  return { files, receipt, sha256: digest(receipt) };
}

function directory(path, privateMode = false, trustGroup = false) {
  const s = lstatSync(path), mode = s.mode & 0o7777;
  // A writer to either parent can replace the entire private leaf. This is
  // explicit trust in the effective primary group, not inferred membership.
  const groupOK = trustGroup && s.gid === process.getegid() && [0o770, 0o775].includes(mode);
  if (!s.isDirectory() || realpathSync(path) !== path || s.uid !== process.geteuid() ||
      !(privateMode ? mode === 0o700 : [0o700, 0o750, 0o755].includes(mode) || groupOK)) refuse('Expected a canonical owner-controlled directory with an allowed mode/group.');
}
function layout(agentDir, trustGroup) {
  if (!agentDir || agentDir === '/' || resolve(agentDir) !== agentDir || agentDir.split('/').includes('extensions')) refuse('Specify an existing canonical absolute --agent-dir outside extension trees.');
  directory(agentDir, false, trustGroup);
  const parent = join(agentDir, 'extensions');
  if (optionalStat(parent)) directory(parent, false, trustGroup);
  return { parent, target: join(parent, 'pi-ferry'), trustGroup };
}
function directories(paths) {
  const dirs = new Set();
  for (const file of paths) for (let dir = dirname(file); dir !== '.'; dir = dirname(dir)) dirs.add(dir);
  return [...dirs].sort(); // a parent precedes its descendants
}
function install({ parent, target, trustGroup }, { files, receipt }) {
  if (process.umask() & 0o700) refuse('The current umask masks required owner permissions.');
  if (!optionalStat(parent)) mkdirSync(parent, { mode: 0o700 });
  directory(parent, false, trustGroup);
  // Exclusive reservation: never replace even an empty directory or dangling link.
  mkdirSync(target, { mode: 0o700 });
  for (const dir of directories(files.keys())) mkdirSync(join(target, dir), { mode: 0o700 });
  const put = (name, bytes) => writeFileSync(join(target, name), bytes, { mode: 0o600, flag: 'wx' });
  for (const [name, bytes] of files) if (name !== 'index.ts') put(name, bytes);
  put(receiptName, receipt);
  // Publish the complete discovery entry last, atomically and without clobbering.
  put('entry.pending', files.get('index.ts'));
  linkSync(join(target, 'entry.pending'), join(target, 'index.ts'));
  unlinkSync(join(target, 'entry.pending'));
}
function verify(target, expected) {
  directory(target, true);
  const receipt = fileBytes(join(target, receiptName), true);
  if (digest(receipt) !== expected) refuse('Receipt does not match the retained inspect digest.');
  const record = JSON.parse(receipt);
  if (record.format !== format || !Array.isArray(record.files)) refuse('Not a Ferry installation receipt.');
  const names = new Map();
  for (const [name, hash] of record.files) {
    if (typeof name !== 'string' || !name.split('/').every(s => safeName.test(s)) || names.has(name) ||
        (name !== 'index.ts' && !name.startsWith('runtime/')) || !hex.test(hash)) refuse('Invalid receipt inventory.');
    names.set(name, hash);
  }
  if (!names.has('index.ts') || !names.has('runtime/ferry/pi-extension.mjs')) refuse('Incomplete receipt.');
  const dirs = directories(names.keys());
  const children = new Map(['.', ...dirs].map(dir => [dir, []]));
  for (const name of [...dirs, ...names.keys(), receiptName]) children.get(dirname(name)).push(name.split('/').at(-1));
  // Complete census BEFORE the first unlink. No following unexpected entries,
  // no untrusted receipt-supplied deletion outside this exact sibling.
  for (const [dir, entries] of children) {
    const path = join(target, dir); directory(path, true);
    if (JSON.stringify(readdirSync(path).sort()) !== JSON.stringify(entries.sort())) refuse('Extra or missing snapshot entry; nothing removed.');
  }
  for (const [name, hash] of names) if (digest(fileBytes(join(target, name), true)) !== hash) refuse('Changed snapshot file; nothing removed.');
  return { dirs, names };
}

function main(args) {
  const trustGroup = args.at(-1) === '--trust-profile-group';
  if (trustGroup) args = args.slice(0, -1);
  const [action, flag, agentDir, expectFlag, expected] = args;
  if (!['inspect', 'install', 'check', 'remove'].includes(action) || flag !== '--agent-dir' ||
      (action === 'inspect' ? args.length !== 3 : args.length !== 5 || expectFlag !== '--expect' || !hex.test(expected))) {
    refuse('Usage: node integrations/pi-ferry/install.mjs inspect|install|check|remove --agent-dir ABSOLUTE [--expect INSPECT_SHA256] [--trust-profile-group]');
  }
  const dest = layout(agentDir, trustGroup);
  if (action === 'inspect' || action === 'install') {
    const plan = snapshot();
    if (action === 'install') {
      if (plan.sha256 !== expected) refuse('Snapshot changed since inspection. Inspect again.');
      install(dest, plan);
    }
    console.log(JSON.stringify({ action, target: dest.target, occupied: !!optionalStat(dest.target), files: plan.files.size, sha256: plan.sha256 }));
    return;
  }
  const { dirs, names } = verify(dest.target, expected);
  if (action === 'remove') {
    unlinkSync(join(dest.target, 'index.ts'));
    for (const name of names.keys()) if (name !== 'index.ts') unlinkSync(join(dest.target, name));
    unlinkSync(join(dest.target, receiptName));
    for (const dir of dirs.reverse()) rmdirSync(join(dest.target, dir));
    rmdirSync(dest.target); // leave extensions/, agentDir, and ALL siblings alone
  }
  console.log(JSON.stringify({ action, target: dest.target, sha256: expected }));
}
if (import.meta.main) {
  try { main(process.argv.slice(2)); }
  catch (e) {
    // Never echo argv (including accidental credentials), source text or receipt contents.
    console.error('Ferry installer refused:', e.code || (e.constructor === Error ? e.message : 'Invalid installation.'));
    process.exitCode = 1;
  }
}
