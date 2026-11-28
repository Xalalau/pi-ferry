// Media v1 value boundaries. No URL, file path or capability inferred from model text.
import { randomBytes } from 'node:crypto';
import { credentialLike } from './local.mjs';

export const maxFile = 50 * 1024 * 1024, maxBatch = 64 * 1024 * 1024, maxFiles = 16;
export const mediaCheck = ok => { if (!ok) throw Error('Invalid or unavailable Ferry media.'); };
export const mediaId = s => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s) && s.length === 32;
export const safeName = s => typeof s === 'string' && s.isWellFormed() && s.trim() && s !== '.' && s !== '..' &&
  !/[\\/\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s) && Buffer.byteLength(s) <= 255 && !credentialLike(s);
// Inbound filenames are private POSIX path components. Returned filenames must
// also be portable save targets (the Go aiArtifactName contract).
const reserved = /^(?:con|conin\$|conout\$|prn|aux|nul|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i;
export const artifactName = s => safeName(s) && s.trim() === s && !s.endsWith('.') && !/[<>:"|?*]/.test(s) && !reserved.test(s);
const mediaType = s => typeof s === 'string' && s.length <= 255 && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(s) && !/\s/.test(s);
export function manifest(rows) {
  mediaCheck(Array.isArray(rows) && rows.length > 0 && rows.length <= maxFiles);
  const ids = new Set(); let total = 0;
  return rows.map(({id,name,media_type,size}) => {
    mediaCheck(mediaId(id) && !ids.has(id) && safeName(name) && mediaType(media_type) &&
      Number.isSafeInteger(size) && size >= 0 && size <= maxFile && (total += size) <= maxBatch);
    ids.add(id); return Object.freeze({id,name,media_type,size});
  });
}

// Do not decode, execute or unpack an attachment. Native vision blocks use a
// conservative raster allowlist and signature, never just the filename or MIME.
export function raster(bytes) {
  if (bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) return 'image/png';
  if (bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))) return 'image/jpeg';
  if (['GIF87a','GIF89a'].includes(bytes.toString('latin1',0,6))) return 'image/gif';
  if (bytes.toString('latin1',0,4) === 'RIFF' && bytes.toString('latin1',8,12) === 'WEBP') return 'image/webp';
}

export function multipart(result, files) {
  const scope = ['client_id','generation','id','lease'];
  mediaCheck(Array.isArray(files) && files.length && files.length <= maxFiles && result &&
    scope.every(k => Object.hasOwn(result,k) && mediaId(result[k])) &&
    Object.keys(result).every(k => scope.includes(k) || k === 'text' || k === 'inline_keyboard') &&
    typeof result.text === 'string' && result.text.isWellFormed() && !credentialLike(result.text) && Buffer.byteLength(result.text) <= 64*1024);
  const boundary = 'pi-ferry-' + randomBytes(24).toString('hex');
  const json = JSON.stringify(result); mediaCheck(Buffer.byteLength(json) <= 512 * 1024);
  const parts = [`--${boundary}\r\nContent-Disposition: form-data; name="result"\r\n\r\n${json}\r\n`];
  let total = 0;
  for (const { name, blob } of files) {
    mediaCheck(artifactName(name) && blob instanceof Blob && mediaType(blob.type) && blob.size <= maxFile && (total += blob.size) <= maxBatch);
    parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name.replaceAll('"','\\"')}"\r\nContent-Type: ${blob.type}\r\n\r\n`, blob, '\r\n');
  }
  parts.push(`--${boundary}--\r\n`);
  return new Blob(parts, { type: `multipart/form-data; boundary=${boundary}` });
}
