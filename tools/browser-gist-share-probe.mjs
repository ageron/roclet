(async () => {
  const $ = id => document.getElementById(id);
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const wait = async predicate => {
    for (let i = 0; i < 500; i++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('Timed out waiting for ' + predicate + ' ' + $('gist-status').textContent);
  };
  await wait(() => document.documentElement.dataset.startup === 'ready');
  $('share').click();
  assert($('share-gist').hidden, 'Unrelated drafts must not offer a Gist link');
  $('share-dialog').close();
  const id = 'abcdef12345', revision = 'a'.repeat(40), filename = 'my notes.md';
  const pinned = 'https://gist.github.com/user/' + id + '/' + revision;
  let copied, requests = 0;
  const fetch = window.fetch.bind(window);
  window.fetch = async (url, options) => {
    if (url !== 'https://api.github.com/gists/' + id + '/' + revision) return fetch(url, options);
    requests++;
    return Response.json({files:{[filename]:{content:'# Notes'}}});
  };
  Object.defineProperty(navigator, 'clipboard', {value:{writeText:async text => { copied = text; }}});
  $('open-gist').click();
  $('gist-url').value = pinned + '?token=secret';
  $('gist-file').value = filename;
  $('gist-copy').click();
  await wait(() => $('gist-status').textContent.includes('copied'));
  const url = new URL(copied);
  assert(url.searchParams.get('gist') === pinned && url.searchParams.get('gistFile') === filename, 'Wrong Gist link');
  assert(!requests && !copied.includes('secret') && !copied.includes('notebook='), 'Copying should only construct the public URL');
  $('gist-file').value = '';
  $('gist-file').dispatchEvent(new Event('input', {bubbles:true}));
  assert($('gist-link').hidden && !$('gist-status').textContent, 'Stale link after changing the filename');
  $('gist-submit').click();
  await wait(() => !$('gist-dialog').open);
  assert(requests === 1, 'Gist import failed');
  const {workbench} = await import('./edit.mjs');
  const notebook = workbench().active.notebook;
  await notebook.saveChain;
  const saved = await notebook.store.get(notebook.state.id);
  assert(saved.gist.reference === pinned && saved.gist.filename === filename && !saved.autoRun, 'Saved draft lost the original Gist or enabled automatic execution');
  $('share').click();
  assert(!$('share-gist').hidden && $('share-gist-description').textContent.includes('pinned revision'), 'Missing pinned Gist details');
  navigator.clipboard.writeText = async () => { throw new Error('Denied'); };
  $('share-gist-copy').click();
  await wait(() => $('share-gist-status').textContent.includes('manually'));
  const link = $('share-gist-link');
  assert(!link.hidden && link.value === copied && link.selectionStart === 0 && link.selectionEnd === copied.length, 'Expected the same link selected for manual copy');
  $('share-dialog').close();
  $('open-gist').click();
  const before=notebook.captureGuard();
  window.fetch=async()=>Response.json({files:{'a.roc':{content:'a'},'b.roc':{content:'b'}}});
  $('gist-submit').click();
  await wait(()=>$('gist-status').textContent.includes('gistFile'));
  assert(notebook.isCurrent(before), 'Ambiguous import changed the active draft');
  let release;
  window.fetch=()=>new Promise(resolve=>{ release=resolve; });
  const submit=$('gist-form').onsubmit(new Event('submit',{cancelable:true}));
  await wait(()=>release);
  $('gist-dialog').close();
  $('open-gist').click();
  release(Response.json({files:{'new.roc':{content:'out_1 = 4'}}}));
  await submit;
  assert(notebook.isCurrent(before) && $('gist-dialog').open, 'A canceled import changed the new dialog or draft');
  return {result:'pass', verified:'Gist copy, revision, entry file, import, clipboard fallback, ambiguity and cancellation'};
})()
