// Per-prompt scratch space and immutable result custody. No shared cache, workspace
// discovery, historical path grants or post-turn re-reads. POSIX like the installer.
import { constants as F } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { artifactName, manifest, maxBatch, maxFile, maxFiles, mediaCheck as check, raster } from './media.mjs';

const same = (a,b) => a.dev === b.dev && a.ino === b.ino;
async function tempParent() {
  check(typeof process.geteuid === 'function' && F.O_NOFOLLOW && F.O_NONBLOCK && F.O_DIRECTORY && !(process.umask() & 0o700));
  const parent = tmpdir(), uid = process.geteuid();
  check(parent === resolve(parent) && parent === await realpath(parent));
  for (let path = parent; ; path = dirname(path)) {
    const st = await lstat(path);
    check(st.isDirectory() && [uid,0].includes(st.uid) && (!(st.mode & 0o022) || (st.uid === 0 && (st.mode & 0o1000))));
    if (path === dirname(path)) return parent;
  }
}
// Never fall back to a pathname if descriptor-relative reads are unavailable.
const childOf = (handle,name) => `${process.platform === 'linux' ? '/proc/self/fd' : '/dev/fd'}/${handle.fd}/${name}`;

// Once per explicit live activation, BEFORE advertising v1. TMPDIR can be
// unsafe, read-only, or sandboxed even on a nominally supported POSIX host.
export async function canStageMedia() {
  let root, identity, handle;
  try {
    try {
      root = await mkdtemp(join(await tempParent(),'pi-ferry-probe-'));
      identity = await lstat(root); check(identity.isDirectory() && (identity.mode & 0o777) === 0o700);
      handle = await open(root,F.O_DIRECTORY | F.O_NOFOLLOW);
      check(same(identity,await handle.stat()));
      const path = join(root,'probe'); await writeFile(path,'',{mode:0o600,flag:'wx'});
      const st = await lstat(path); check(st.isFile() && (st.mode & 0o777) === 0o600);
      const pinned = await open(childOf(handle,'probe'),F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
      try { check(same(st,await pinned.stat())); } finally { await pinned.close(); }
    } finally {
      try { await handle?.close(); }
      finally { if (identity && same(identity,await lstat(root))) await rm(root,{recursive:true,force:true}); }
    }
    return true;
  } catch { return false; }
}
const types = new Map(Object.entries({'.txt':'text/plain','.csv':'text/csv','.json':'application/json','.pdf':'application/pdf','.zip':'application/zip',
  '.md':'text/markdown','.mp3':'audio/mpeg','.wav':'audio/wav','.mp4':'video/mp4'}));

// Bind the output directory once. The file must be one canonical direct child,
// not a symlink, hard link, FIFO, device or tree. Never read via an arbitrary
// parent path supplied by the model. Keep the native descriptor anchor for
// lookup even if the original directory is renamed during this call.
async function snapshot(dir, handle, path, left, guard) {
  guard();
  const name = basename(path);
  check(artifactName(name) && path === join(dir,name) && F.O_NOFOLLOW && F.O_NONBLOCK);
  const directory = await handle.stat();
  async function intact() { guard(); check(same(directory,await lstat(dir)) && dir === await realpath(dir)); guard(); }
  await intact();
  const child = childOf(handle,name);
  const before = await lstat(child,{bigint:true});
  const regular = s => s.isFile() && s.nlink === 1n && s.size <= BigInt(Math.min(left,maxFile));
  check(regular(before)); guard();
  const file = await open(child,F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
  try {
    const stable = s => regular(s) && same(before,s) && before.size === s.size && before.ctimeNs === s.ctimeNs && before.mtimeNs === s.mtimeNs;
    check(stable(await file.stat({bigint:true}))); await intact();
    const bytes = Buffer.alloc(Number(before.size));
    for (let at = 0; at < bytes.length;) {
      guard(); const { bytesRead } = await file.read(bytes,at,Math.min(bytes.length-at,256*1024),at);
      check(bytesRead > 0); at += bytesRead;
    }
    guard(); check(stable(await file.stat({bigint:true})) && stable(await lstat(child,{bigint:true}))); await intact();
    return Object.freeze({name, blob:new Blob([bytes],{type:raster(bytes) ?? types.get(extname(name).toLowerCase()) ?? 'application/octet-stream'})});
  } finally { await file.close(); }
}

export class TranscriptionUnavailable extends Error {}

export async function stageMedia({ attachments, read, authorize }, caption, inline, output, guard, voice) {
  const rows = attachments === undefined ? [] : manifest(attachments);
  guard(); const parent = await tempParent(); guard();
  const root = await mkdtemp(join(parent,'pi-ferry-turn-'));
  const dir = join(root,'out'), files = [], records = [], images = [], audio = [];
  let handle, writing = false, closed = false, identity, used = 0;
  async function close() {
    if (closed) return;
    closed = true;
    try { await handle?.close(); }
    finally {
      const remaining = await lstat(root).catch(e => { if (e.code !== 'ENOENT') throw e; });
      if (remaining && identity && same(identity,remaining)) await rm(root,{recursive:true,force:true});
    }
  }
  try {
    identity = await lstat(root); check(identity.isDirectory() && !(identity.mode & 0o077));
    for (const {id,name,media_type,size} of rows) {
      guard(); const bytes = await read(id,size); guard(); check(Buffer.isBuffer(bytes) && bytes.length === size);
      const sub = join(root,String(records.length+1)), path = join(sub,name);
      await mkdir(sub,{mode:0o700}); guard(); await writeFile(path,bytes,{mode:0o600,flag:'wx'}); guard();
      const record = {name,media_type,size,path}; records.push(record);
      if (voice && media_type.toLowerCase().startsWith('audio/')) audio.push({record,bytes});
      if (inline && raster(bytes) === media_type.toLowerCase()) images.push({type:'image',mimeType:media_type.toLowerCase(),data:bytes.toString('base64')});
    }
    if (output) { guard(); await mkdir(dir,{mode:0o700}); guard(); handle = await open(dir,F.O_DIRECTORY | F.O_NOFOLLOW); }
    // Don't call a speech extension on a partial/unverified attachment set. No
    // second path read; transcripts are untrusted, ordinal-bound attachment data.
    for (const {record,bytes} of audio) {
      // The download's descriptor was valid at open, not necessarily now.
      // Each slow provider call is a distinct disclosure (a previous one may
      // already have received bytes); do not reuse a sibling's positive check.
      guard(); check(await authorize() === true); guard(); let transcript;
      try { transcript = await voice.transcribe({media_type:record.media_type,bytes}); }
      catch { guard(); throw new TranscriptionUnavailable(); }
      guard();
      if (transcript !== undefined) record.transcript = transcript;
    }
    audio.length = 0; guard();
    const content = rows.length ? [{type:'text',text:caption+'\n\n[attachments]\n'+JSON.stringify(records)},...images] : caption;
    if (voice && rows.length) check(Buffer.byteLength(content[0].text) <= 64 * 1024);
    if (Array.isArray(content)) { content.forEach(Object.freeze); Object.freeze(content); }
    return { content, outputDir:output ? dir : undefined, close,
      async record(paths, authorized) {
        const current = () => { check(!closed && output); authorized(); };
        current(); check(!writing && Array.isArray(paths) && paths.length > 0 && paths.length + files.length <= maxFiles &&
          paths.every(p => typeof p === 'string' && artifactName(basename(p)) && p === join(dir,basename(p))) && new Set(paths).size === paths.length);
        writing = true;
        try {
          const batch = []; let total = used;
          for (const p of paths) { const file = await snapshot(dir,handle,p,maxBatch-total,current); batch.push(file); total += file.blob.size; }
          current(); files.push(...batch); used = total;
        } finally { writing = false; }
      },
      files: () => Object.freeze([...files]),
    };
  } catch (e) { await close(); throw e; }
}
