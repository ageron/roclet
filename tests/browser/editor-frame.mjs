// Run the check in a clean editor document with the production import map,
// DOM and relative URLs. Only the notebook bootstrap is replaced.
export async function runInEditor(module, channel, width) {
  const frame = document.querySelector('iframe');
  if (width) frame.style.width = width;
  const response = await fetch('./edit.html');
  const page = new DOMParser().parseFromString(await response.text(), 'text/html');
  const bootstrap = page.getElementById('notebook-bootstrap');
  if (!bootstrap) throw new Error('Notebook bootstrap was not found');
  bootstrap.textContent = '';
  bootstrap.src = new URL(module, import.meta.url).href;
  window.addEventListener('message', event => {
    if (event.source !== frame.contentWindow || event.origin !== location.origin || !event.data?.[channel]) return;
    const {status, log, result} = event.data;
    document.getElementById('status').textContent = status;
    document.getElementById('log').textContent = log;
    if (result) document.documentElement.dataset.result = result;
  });
  frame.srcdoc = '<!doctype html>' + page.documentElement.outerHTML;
}
