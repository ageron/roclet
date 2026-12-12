// The editor runs one pure Roc program per JS realm, independently from the
// user's compiler worker. Load it once so CodeMirror key handlers stay synchronous.
const url = new URL('./editor.wasm', import.meta.url);
const bytes = url.protocol === 'file:' && typeof process !== 'undefined' && process.versions?.node
  ? await (await import('node:fs/promises')).readFile(url)
  : await (async () => {
      const response = await fetch(url);
      if (!response.ok) throw new Error('Could not load the Roclet editor. Reload or update your offline installation.');
      return response.arrayBuffer();
    })();
const {instance: {exports: wasm}} = await WebAssembly.instantiate(bytes);
const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true});
function writeText(value) {
  const data = encoder.encode(value);
  const pointer = wasm.prepare(data.byteLength);
  new Uint8Array(wasm.memory.buffer, pointer, data.byteLength).set(data);
}

// Each call releases the previous call's scratch memory. Copy variable-length
// answers before returning to the caller, and refresh views after WASM grows.
export function editor(op, a=0, b=0, c=0, d=0, e=0, text='') {
  writeText(text);
  return wasm.editor(op, a, b, c, d, e) >>> 0;
}
export function utf16Positions(encoded) {
  const pointer = wasm.prepare(encoded.length);
  new Uint8Array(wasm.memory.buffer, pointer, encoded.length).set(encoded);
  const result = wasm.positions();
  return new Uint32Array(wasm.memory.buffer, result, wasm.result_len()).slice();
}
export function cells(...args) {
  const words = Array.isArray(args[0]) ? args[0] : args;
  const pointer = wasm.prepare(words.length * 4);
  new Uint32Array(wasm.memory.buffer, pointer, words.length).set(words);
  const result = wasm.cells();
  return Array.from(new Uint32Array(wasm.memory.buffer, result, wasm.result_len()));
}
export const acceptsValue = (config, value) =>
  typeof value === 'number' && wasm.accept(config.min, config.max, config.step, config.default, value) === 1;
export const session = (op, a=0, b=0, c=0) => wasm.session(op, a, b, c) >>> 0;
export const workbench = (op, a=0, b=0, c=0) => wasm.workbench(op, a, b, c) >>> 0;
export function transform(op, value) {
  writeText(value);
  const result = wasm.text(op);
  return decoder.decode(new Uint8Array(wasm.memory.buffer, result, wasm.result_len()));
}

// File-system operations stay in the browser. Use one export rule for the
// disk, download, bundle, and hosted publication paths.
export const canExport = (format, status) => !!workbench(5, format === 'roc', status === 'ok');
// The file command table corresponds to Files.transform in site/Files.roc.
// Keep numeric discriminants here so browser components work with named calls.
export const files = {
  validPath: path => transform(10, path) === 'ok',
  validInputKey: key => transform(11, key) === 'ok',
  gist: path => transform(12, path),
  kind: path => transform(13, path),
  priority: path => Number(transform(14, path)),
  gistVersion: reference => transform(15, reference),
  inputSource: entries => transform(16, entries),
  downloadName: title => transform(17, title),
  bundleMember: path => transform(18, path),
};
export const extensionFor = format => transform(19, format);
export const diskChange = (sameDraft, changed, clean) =>
  ['ignore', 'reload', 'conflict'][workbench(4, sameDraft, changed, clean)];
export const reuseFile = (as, file, format) => !!workbench(6, as, !!file, file?.format === format);
