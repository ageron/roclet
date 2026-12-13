import {mountRocEngineApp} from './signals.mjs';
import {DocumentSession} from './compiler/document-session.mjs';

async function loadCompiler() {
  const response = await fetch('../artifacts/roclet.wasm');
  if (!response.ok) throw new Error('Build the compiler adapter first.');
  return new DocumentSession(await response.arrayBuffer());
}

let engine;
// Signals owns the draft, conversion history and active job. The matching
// watch_latest abort stops the actual worker and suppresses its old reply.
async function request({action, source, format, target, context}, {signal}) {
  const started = performance.now();
  try {
    const session = await (engine ??= loadCompiler());
    signal.throwIfAborted();
    const stop = () => session.stop();
    signal.addEventListener('abort', stop, {once:true});
    try {
      const result = await session.request({
        operation:'document', action, source, format, target,
        ...(context.Saved ? {context:context.Saved} : {}),
      });
      const {model} = result;
      return {Done:{
        status:result.status, elapsed:Math.round(performance.now() - started),
        cells:model?.cells.map(cell => cell.kind) ?? [], has_model:Boolean(model),
        has_source:typeof result.source === 'string', source:result.source ?? '',
        preamble:model?.preamble ?? '', metadata:model?.metadata ?? '',
        events:(result.evaluation?.events ?? []).map(({kind, message}) => ({kind, message})),
        diagnostics:(model?.diagnostics ?? result.diagnostics ?? []).map(d => ({title:d.code ?? d.title ?? '', message:d.message ?? ''})),
        failure:result.failure ?? '', details:JSON.stringify(result, null, 2),
      }};
    } finally { signal.removeEventListener('abort', stop); }
  } catch (error) { return {Failed:error.message}; }
}

async function open(file) {
  document.getElementById('open').value = '';
  try { return {Opened:{name:file.name, source:await file.text()}}; }
  catch (error) { return {Failed:error.message}; }
}

function download({source, filename}) {
  const url = URL.createObjectURL(new Blob([source], {type:'text/plain;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const startup = document.getElementById('startup');
const fault = () => {
  startup.hidden = false;
  startup.textContent = 'The format playground could not start. Reload the page to try again.';
};
try {
  await mountRocEngineApp({
    wasmUrl:'./playground.wasm', root:document.getElementById('app'), onFault:fault,
    ports:{
      'roclet/formats/request':{call:request},
      'roclet/formats/open':{call:open},
      'roclet/formats/download':{command:download},
    },
  });
  startup.hidden = true;
} catch (error) {
  console.error(error);
  fault();
}
