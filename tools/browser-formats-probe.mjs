(async () => {
  const $ = id => document.getElementById(id);
  const status = () => $('status')?.textContent || $('startup')?.textContent;
  const assert = (ok, message) => { if (!ok) throw new Error(message + ' · ' + status()); };
  const wait = async (test, label) => {
    const limit = Date.now() + 30000;
    while (!test()) {
      if (Date.now() > limit || status()?.includes('failed')) throw new Error(label + ' · ' + status());
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  const click = action => document.querySelector('[data-action="' + action + '"]').click();
  const result = async action => {
    click(action);
    await wait(() => $('model').textContent !== '', action);
    const reply = JSON.parse($('model').textContent);
    assert(reply.status === 'ok', action + ' failed ' + $('output').textContent);
    return reply;
  };

  await wait(() => status()?.startsWith('Ready.'), 'compiler startup');
  const initial = $('source').value;
  const parsed = await result('parse');
  assert(parsed.model.cells.length >= 4, 'Inspect must show the document model');
  await result('convert');
  assert($('format').value === 'markdown', 'Convert must change the editing view');
  const markdown = $('source').value;
  click('convert');
  await wait(() => $('source').value === initial && $('format').value === 'roc', 'exact source restoration');
  click('convert');
  await wait(() => $('source').value === markdown, 'Markdown restoration');
  $('source').value = '# Edited 🌱\n\n' + markdown;
  $('source').dispatchEvent(new Event('input',{bubbles:true}));
  await result('convert');
  assert($('source').value.includes('Edited 🌱'), 'A stale source view replaced edited Markdown');
  await result('export');
  assert($('generated-details').open && $('generated').textContent.includes('main!'), 'Runnable preview missing');

  const upload = file => {
    const transfer = new DataTransfer();
    transfer.items.add(file);
    $('open').files = transfer.files;
    $('open').dispatchEvent(new Event('change',{bubbles:true}));
  };
  const sample = 'app [main!] {}\n\n# %%\nout_1 = 42\n';
  upload(new File([sample], 'check.roc'));
  await wait(() => status()?.startsWith('Opened check.roc'), 'file open');
  assert($('source').value === sample && $('format').value === 'roc' && !$('generated').textContent, 'Open must replace both views');
  await result('check');
  click('run');
  $('stop').click();
  await wait(() => status() === 'Stopped.', 'cancel');
  assert(!$('model').textContent && !$('output').textContent, 'Stop must clear results');
  await result('run');

  const original = HTMLAnchorElement.prototype.click;
  let download;
  try {
    HTMLAnchorElement.prototype.click = function () { download = {name:this.download, text:fetch(this.href).then(r => r.text())}; };
    $('download').click();
    await wait(() => download, 'source download');
    assert(download.name === 'notebook.roc' && (await download.text).includes('42'), 'Wrong download');
  } finally { HTMLAnchorElement.prototype.click = original; }
  return {result:'pass', verified:'inspect, conversion history, edit invalidation, preview, file open, check, stop, run and download'};
})()
