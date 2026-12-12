import {projectPath} from './project-files.mjs';
import {sha256} from './offline-cache.mjs';
import {cells as cellPlan} from './roc.mjs';

const LIMITS = 20, PATHS = 21, METADATA = 22, RETAIN = 23;
const [maxAttachments, attachmentLimit, bundleLimit, attachmentHistoryLimit] = cellPlan(LIMITS);
export {attachmentLimit, bundleLimit, attachmentHistoryLimit};

function validateCount(files) {
  if (!Array.isArray(files) || files.length > maxAttachments) throw new Error(`A notebook supports up to ${maxAttachments} attachments.`);
}
export function attachmentRelativePath(path) {
  projectPath(path);
  // File import paths in the pinned compiler are literal StringPart tokens;
  // escaped quotes and interpolation cannot identify the original filename.
  if(path.includes('"') || path.includes('${')) throw new Error('Choose an attachment path without double quotes or ${.');
  return path;
}
// Validate names, sizes and hashes before a bundle importer allocates Blobs or
// reads their contents. Untrusted metadata may repeat a large member many times.
export function attachmentMetadata(files = [], sources = []) {
  validateCount(files);
  if (!files.length) return [];

  // Intern path components once. Attachments.paths checks the complete tree
  // including source files, with zero terminating each sequence of IDs.
  const parts = new Map(), paths = [PATHS, sources.length], fields = [METADATA];
  function add(path) {
    for (const part of path.split('/')) {
      if (!parts.has(part)) parts.set(part, parts.size + 1);
      paths.push(parts.get(part));
    }
    paths.push(0);
  }
  for (const source of sources) add(source.path);
  const metadata = Array.from(files, file => {
    const path = attachmentRelativePath(file?.path);
    add(path);
    const {size, mime, sha256} = file;
    const valid = Number.isSafeInteger(size) && size >= 0 && typeof mime === 'string'
      && typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256);
    // Do not let a forged size above 4 GiB wrap into a plausible small file.
    fields.push(valid ? Math.min(size, 0xffffffff) : 0, valid ? mime.length : 0, +valid);
    return {path, size, mime, sha256};
  });
  const [conflict, index] = cellPlan(paths);
  if (conflict === 1) throw new Error(`“${metadata[index].path}” is already used. Choose a different attachment path.`);
  if (conflict === 2) throw new Error(`“${metadata[index].path}” overlaps another file path. Choose a different path.`);
  const [issue] = cellPlan(fields);
  if (issue === 1) throw new Error('Malformed attachment.');
  if (issue === 2) throw new Error('Attachments exceed the 16 MiB limit for this notebook.');
  return metadata;
}
// Blobs are immutable: cloning a draft or undo entry keeps the file data out of
// source JSON and does not duplicate a mutable byte array on every keystroke.
export function attachments(files = [], sources = []) {
  validateCount(files);
  attachmentMetadata(files.map(file=>{
    if (!(file?.blob instanceof Blob)) throw new Error('Malformed attachment.');
    return {path:file.path,size:file.blob.size,mime:file.blob.type,sha256:file.sha256};
  }),sources);
  return files.map(({path,blob,sha256})=>({path,blob,sha256}));
}
// Reuse immutable backing data when the same contents are imported again,
// including contents still reachable through undo/redo. A MIME change only
// needs a new Blob view, not another copy of the bytes.
export function shareAttachmentBlobs(files, records) {
  const blobs=new Map();
  for(const record of records) for(const file of record.attachments??[]) if(!blobs.has(file.sha256)) blobs.set(file.sha256,file.blob);
  return files.map(file=>{
    const existing=blobs.get(file.sha256);
    if(!existing) {blobs.set(file.sha256,file.blob);return file;}
    return {...file,blob:existing.type===file.blob.type?existing:existing.slice(0,existing.size,file.blob.type)};
  });
}
// JSON history bounds cannot see Blob contents. Keep the newest undo entries
// whose distinct attachment data, together with the current revision, fits.
export function trimAttachmentHistory(history, current, limit=attachmentHistoryLimit) {
  if (!history.length) return;
  const seen = new Set();
  function retainedBytes(record) {
    let bytes = 0;
    for (const file of record.attachments ?? []) {
      if (seen.has(file.sha256)) continue;
      seen.add(file.sha256);
      bytes += file.blob.size;
    }
    return bytes;
  }
  // The normal 100-entry history cap and 16 MiB per revision keep total
  // retained bytes below U32.highest, even with no shared blobs.
  const costs = [RETAIN, Math.max(0, Math.min(limit, 0xffffffff)), retainedBytes(current)];
  for (let index = history.length - 1; index >= 0; index--) costs.push(retainedBytes(history[index]));
  const [drop] = cellPlan(costs);
  if (drop) history.splice(0, drop);
}
export async function attachment(path, blob) {
  if (!(blob instanceof Blob)) throw new Error('Choose a file to attach.');
  attachmentMetadata([{path,size:blob.size,mime:blob.type,sha256:'0'.repeat(64)}]);
  // Copy the selected File into a Blob snapshot; future changes to the file on
  // disk never change the notebook's data implicitly.
  const bytes = await blob.arrayBuffer();
  return {path, blob: new Blob([bytes], {type: blob.type}), sha256: await sha256(bytes)};
}
export const attachmentPath = file => `data/${file.webkitRelativePath || file.name}`.replaceAll('"','_').replaceAll('${','_');
export const fileSize = size => size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KiB` : `${(size / (1024 * 1024)).toFixed(1)} MiB`;
export async function attachmentPreview(file) {
  const bytes = new Uint8Array(await file.blob.slice(0, 4096).arrayBuffer());
  try {
    // stream:true tolerates a UTF-8 character split by the preview boundary.
    const text = new TextDecoder('utf-8', {fatal:true}).decode(bytes, {stream:file.blob.size > bytes.length});
    if (!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text)) return {kind:'text', text, truncated:file.blob.size > bytes.length};
  } catch { /* Binary data gets a bounded hex preview. */ }
  const lines=[];
  for(let offset=0;offset<Math.min(bytes.length,256);offset+=16) lines.push(`${offset.toString(16).padStart(4,'0')}  ${[...bytes.slice(offset,offset+16)].map(byte=>byte.toString(16).padStart(2,'0')).join(' ')}`);
  return {kind:'bytes', text:lines.join('\n'), truncated:file.blob.size > 256};
}
