import { mount } from './joy-runtime.mjs';

const root = document.getElementById('app');
const wasmUrl = document.querySelector('script[data-wasm]').dataset.wasm;
try {
  await mount({ root, wasm: wasmUrl, flags: '', hydrate: root.hasChildNodes() });
  root.classList.add('guide-ready');
} catch (error) {
  // The prerendered commands and manual installation instructions still work.
  console.error(error);
}
