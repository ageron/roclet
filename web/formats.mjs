import { defineEffect, mount, WireWriter } from './joy-runtime.mjs';
import { DocumentSession } from './compiler/document-session.mjs';

async function loadCompiler() {
  const response = await fetch('../artifacts/roclet.wasm');
  if (!response.ok) throw new Error('Build the compiler adapter first.');
  return new DocumentSession(await response.arrayBuffer());
}

function writeList(w, items, writeItem) {
  w.u32(items.length);
  for (const item of items) writeItem(w, item);
  return w;
}

let engine;
// Joy owns the draft, conversion history and active job. The matching
// Effect.with_key abort stops the actual worker and suppresses its old reply.
defineEffect('roclet/formats/request', async (args, { signal }) => {
  const action = args.str();
  const source = args.str();
  const format = args.str();
  const target = args.str();
  const contextTag = args.u8();
  const context = contextTag === 1 ? { preamble: args.str(), metadata: args.str() } : null;
  const started = performance.now();
  try {
    const session = await (engine ??= loadCompiler());
    signal.throwIfAborted();
    const stop = () => session.stop();
    signal.addEventListener('abort', stop, { once: true });
    try {
      const result = await session.request({
        operation: 'document', action, source, format, target,
        ...(context ? { context } : {}),
      });
      const { model } = result;
      const cells = model?.cells.map(cell => cell.kind) ?? [];
      const events = (result.evaluation?.events ?? []).map(({ kind, message }) => ({ kind, message }));
      const diagnostics = (model?.diagnostics ?? result.diagnostics ?? []).map(d => ({
        title: d.code ?? d.title ?? '',
        message: d.message ?? '',
      }));
      const w = new WireWriter()
        .u8(0)
        .str(result.status)
        .u32(Math.round(performance.now() - started));
      writeList(w, cells, (out, c) => out.str(c));
      w.bool(Boolean(model))
        .bool(typeof result.source === 'string')
        .str(result.source ?? '')
        .str(model?.preamble ?? '')
        .str(model?.metadata ?? '');
      writeList(w, events, (out, e) => out.str(e.kind).str(e.message));
      writeList(w, diagnostics, (out, d) => out.str(d.title).str(d.message));
      return w.str(result.failure ?? '').str(JSON.stringify(result, null, 2));
    } finally {
      signal.removeEventListener('abort', stop);
    }
  } catch (error) {
    return new WireWriter().u8(2).str(error?.message || 'Document operation failed.');
  }
});

defineEffect('roclet/formats/open', async (args, host) => {
  const fileId = args.u32();
  const file = host.file(fileId);
  document.getElementById('open').value = '';
  try {
    if (!file) throw new Error('Could not read the selected file.');
    return new WireWriter().u8(1).str(file.name).str(await file.text());
  } catch (error) {
    return new WireWriter().u8(2).str(error?.message || 'Could not open file.');
  } finally {
    host.releaseFile(fileId);
  }
});

defineEffect('roclet/formats/download', args => {
  const filename = args.str();
  const source = args.str();
  const url = URL.createObjectURL(new Blob([source], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

const startup = document.getElementById('startup');
const fault = () => {
  startup.hidden = false;
  startup.textContent = 'The format playground could not start. Reload the page to try again.';
};
try {
  await mount({
    wasm: './playground.wasm',
    root: document.getElementById('app'),
    flags: '',
  });
  startup.hidden = true;
} catch (error) {
  console.error(error);
  fault();
}
