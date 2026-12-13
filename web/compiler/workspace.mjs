import {sha256} from '../storage/offline-cache.mjs';

const encoder = new TextEncoder();
function workspacePath(path) {
  if (typeof path !== 'string' || !path.startsWith('/workspace/') || path.length > 4096 ||
      /[\\\u0000-\u001f\u007f]/u.test(path) || path.split('/').slice(1).some(p=>!p || p==='..' || p==='.'))
    throw new Error('Project files require an absolute /workspace/ path');
  if (path === '/workspace/Main.roc' || path === '/workspace/main.roc')
    throw new Error('Main.roc is generated from the notebook');
  return path;
}

// The editor owns a desired file set. A matching digest lets us omit a put,
// but a new Blob claiming a resident digest must first prove its contents.
export function fileChanges(previous, files, verified) {
  const next = new Map(), put = [], drop = [], unchecked = [];
  for (const file of files) {
    const path = workspacePath(file.path);
    const binary = file.blob instanceof Blob && /^[a-f0-9]{64}$/.test(file.sha256);
    if (next.has(path) || (!binary && typeof file.source !== 'string'))
      throw new Error('Invalid or duplicate workspace file');
    const identity = binary ? `blob:${file.sha256}` : `text:${file.source}`;
    next.set(path,identity);
    if (previous?.get(path) !== identity) {
      put.push(binary ? {path,blob:file.blob,sha256:file.sha256} : {path,source:file.source});
    } else if (binary && verified?.get(file.blob) !== file.sha256) {
      unchecked.push(file);
    }
  }
  for (const path of previous?.keys() ?? []) if (!next.has(path)) drop.push(path);
  return {next,patch:{put,drop},unchecked};
}

export async function readAttachment({blob,sha256:digest}) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (await sha256(bytes) !== digest) throw new Error('Attachment hash mismatch');
  return bytes;
}

// In the worker, verify all incoming attachments before mutating the
// compiler. Encode source once for both transport and byte accounting.
export async function mountChanges(transport,patch) {
  if (!patch || (!patch.put.length && !patch.drop.length)) return 0;
  if (!transport.workspace) throw new Error('Rebuild the compiler adapter to enable workspace modules');
  let total = 0;
  for (const file of patch.put) {
    file.bytes = file.blob ? await readAttachment(file) : encoder.encode(file.source);
    total += file.bytes.length;
  }
  for (const path of patch.drop) transport.dropFile(workspacePath(path));
  for (const file of patch.put) transport.putFile(workspacePath(file.path),file.bytes);
  return total;
}
