import {files as policy} from '../ports/roc.mjs';
import {openedDraft} from '../notebook/edit-model.mjs';
import {projectFiles} from './project-files.mjs';
import {attachment, attachments} from './attachments.mjs';

const encoder = new TextEncoder();
// The browser validates URL authority and normalizes paths. Roc validates
// the Gist reference, selects the notebook and decides what to share.
function referenceFor(value) {
  const input = String(value ?? '').trim();
  let path = input;
  if (input.includes('/')) {
    let url;
    try { url = new URL(input); } catch { /* Reject non-URLs below. */ }
    path = url?.protocol === 'https:' && url.hostname === 'gist.github.com' && !url.port && !url.username && !url.password
      ? url.pathname.replace(/\/$/, '') : '';
  }
  const reference = policy.gist(path);
  if (!reference) throw new Error('Enter a GitHub Gist URL or Gist ID, optionally with a revision in the URL.');
  return reference;
}
export function gistReference(value) {
  const reference = referenceFor(value);
  if (!reference.startsWith('https:')) return {id:reference};
  const [, , id, revision] = new URL(reference).pathname.split('/');
  return {id, revision};
}

function gistSource(value, filename) {
  if (filename && (/[\r\n]/.test(filename) || !policy.priority(filename))) throw new Error('Choose a .roc or .md notebook filename.');
  return {reference:referenceFor(value), filename};
}

export function gistShareUrl(value, filename) {
  const source = gistSource(value, filename);
  return policy.share(source.reference, source.filename);
}

// Bound the response before JSON parsing, including metadata and escaped text.
async function gistJSON(response) {
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 40 * 1024 * 1024) throw new Error('This Gist is too large to import.');
      chunks.push(value);
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  return JSON.parse(await new Blob(chunks).text());
}

export async function loadGist(value, {filename, fetch:request = globalThis.fetch} = {}) {
  const {id, revision} = gistReference(value);
  const response = await request(`https://api.github.com/gists/${id}${revision ? `/${revision}` : ''}`, {
    credentials:'omit', headers:{Accept:'application/vnd.github+json'}, signal:AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    if (response.status === 403 || response.status === 429) throw new Error('GitHub refused the request or its API rate limit was reached. Try again later.');
    if (response.status === 404) throw new Error('Gist or revision not found. Check the link.');
    throw new Error(`GitHub could not load this Gist (HTTP ${response.status}).`);
  }
  const gist = await gistJSON(response);
  if (gist.truncated || !gist.files || typeof gist.files !== 'object' || Array.isArray(gist.files)) throw new Error('GitHub returned an incomplete Gist.');
  const files = Object.entries(gist.files).map(([path, file]) => {
    if (file?.truncated || typeof file?.content !== 'string') throw new Error(`GitHub did not return the full contents of “${path}”. Use smaller files or a Roclet bundle.`);
    return {path, source:file.content};
  });
  if (files.length > 256) throw new Error('A Gist supports up to 256 imported files.');
  const roles = policy.manifest(filename, files.map(file => file.path));
  const main = files[roles.indexOf('N')];
  if (!main) throw new Error('Choose a .roc or .md notebook using gistFile in the link, or name it notebook.roc or notebook.md.');
  if (encoder.encode(main.source).length > 256 * 1024) throw new Error('Roclet notebooks are limited to 256 KiB.');
  const record = openedDraft(main.source, main.path);
  record.gist = gistSource(value, main.path);
  record.files = projectFiles(files.filter((_, index) => roles[index] === 'P'));
  // Validate all paths and aggregate attachment size before copying their data.
  const data = files.filter((_, index) => roles[index] === 'A');
  const blobs = data.map(file => ({path:file.path, blob:new Blob([file.source], {type:'text/plain;charset=utf-8'}), sha256:'0'.repeat(64)}));
  attachments(blobs, record.files);
  record.attachments = await Promise.all(blobs.map(file => attachment(file.path, file.blob)));
  record.autoRun = false;
  return record;
}
