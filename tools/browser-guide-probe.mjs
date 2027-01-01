(async () => {
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const until = async predicate => {
    for (let i = 0; i < 300; i++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('Timed out waiting for ' + predicate);
  };
  // A fresh response includes all instructions before any script runs.
  const html = await (await fetch(location.href)).text();
  const page = new DOMParser().parseFromString(html, 'text/html');
  assert(page.querySelector('#app[data-roc-frame] h1')?.textContent === 'Install the Roclet server', 'Missing installation frame');
  assert(page.querySelectorAll('details tbody tr').length === 5, 'Missing manual downloads');
  assert(page.querySelector('a.wordmark')?.getAttribute('href') === '../', 'Broken home link');
  const commands = [...page.querySelectorAll('.install-command pre code')].map(node => node.textContent);
  assert(commands[0]?.includes('/install.sh') && commands[1]?.includes('/install.ps1') && commands[2] === 'roclet serve', 'Missing installer or startup commands');

  await until(() => document.querySelector('#app.guide-ready'));
  const details = document.querySelector('details');
  details.querySelector('summary').click();
  assert(details.open, 'Manual installation details did not open');
  let copied;
  Object.defineProperty(navigator, 'clipboard', {value:{writeText:async text => { copied = text; }}});
  for (const [index, id] of ['copy-unix', 'copy-windows', 'copy-serve'].entries()) {
    const button = document.getElementById(id);
    button.click();
    await until(() => !button.disabled && button.nextElementSibling.textContent === 'Copied.');
    assert(copied === commands[index], 'Clipboard differed from the displayed command for ' + id);
  }
  navigator.clipboard.writeText = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
  const retry = document.getElementById('copy-unix');
  retry.click();
  await until(() => !retry.disabled && retry.nextElementSibling.textContent.includes('manually'));
  assert(details.open, 'Copy feedback reset the manual installer disclosure');
  return {result:'pass', verified:'prerendered guide, manual installation, clipboard success and fallback'};
})()
