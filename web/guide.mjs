import {mountRocEngineApp} from './signals.mjs';

const root = document.getElementById('app');
const wasmUrl = document.querySelector('script[data-wasm]').dataset.wasm;
try {
  await mountRocEngineApp({root, wasmUrl});
  root.classList.add('guide-ready');
} catch (error) {
  // The prerendered commands and manual installation instructions still work.
  console.error(error);
}
