export default async function ({ evaluate, send }) {
  await evaluate(`(async () => {
    const html = await (await fetch(location.href)).text();
    const page = new DOMParser().parseFromString(html, 'text/html');
    const hero = page.querySelector('h1');
    if (!hero?.textContent.includes('Reactive notebooks') || !page.querySelector('[data-roc-frame]')) {
      throw new Error('Landing content and binding annotations must be present before JavaScript runs');
    }
    const demo = page.querySelector('a[href$="example=reactivity"]');
    if (!demo || !(await fetch(new URL(demo.getAttribute('href'), location.href))).ok) {
      throw new Error('Prerendered demo links must resolve under the site prefix');
    }
    const load = async () => {
      for (let i=0; i<200; i++) {
        if (document.querySelector('#recent-status')?.textContent.startsWith('No recent')) return;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error('Signals homepage did not mount');
    };
    await load();
  })()`);
  const upload = (name, source) => evaluate(`(() => {
    const input = document.getElementById('open-notebook');
    const transfer = new DataTransfer();
    transfer.items.add(new File([${JSON.stringify(source)}], ${JSON.stringify(name)}));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', {bubbles: true}));
  })()`);
  // Select a file as soon as the prerendered input exists, before hydration.
  const early = await send('Page.addScriptToEvaluateOnNewDocument', {source: `
    new MutationObserver((_, observer) => {
      const input = document.getElementById('open-notebook');
      if (!input) return;
      observer.disconnect();
      const transfer = new DataTransfer();
      transfer.items.add(new File(['This is not a notebook.'], 'invalid.txt'));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', {bubbles:true}));
      window.earlySelection = true;
    }).observe(document, {childList:true, subtree:true});
  `});
  await send('Page.reload', {ignoreCache:true});
  for (let i = 0; i < 200; i++) {
    try { if (await evaluate('window.earlySelection === true')) break; }
    catch (error) { if (!/context|navigat/i.test(error.message)) throw error; }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  await send('Page.removeScriptToEvaluateOnNewDocument', {identifier:early.identifier});
  await evaluate(`(async () => {
    for (let i=0; i<200; i++) {
      const input = document.getElementById('open-notebook');
      if (!input.disabled && !input.value && document.getElementById('open-status').textContent.includes('Choose a .roc')) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('File-open failure must be visible and the picker must be ready to retry');
  })()`);
  await send('Page.addScriptToEvaluateOnNewDocument', {source: "sessionStorage.setItem('lastNavigation', location.href)"});
  await evaluate("addEventListener('pageshow', event => { window.restored = event.persisted; })");
  let source = '# Uploaded from the homepage';
  await upload('Homepage upload.md', source);
  let redirected = false, returned = false, restored = false;
  for (let i=0; i<500; i++) {
    try {
      const ready = await evaluate(`(async () => {
        if (!location.pathname.endsWith('/web/edit.html') || document.documentElement.dataset.startup !== 'ready') return false;
        const url = new URL(sessionStorage.getItem('lastNavigation'));
        const id = url.searchParams.get('notebook');
        if (!id) throw new Error('Homepage must navigate to the saved draft');
        const { DraftStore } = await import('./storage/edit-store.mjs');
        const store = new DraftStore();
        const record = await store.get(id);
        store.close();
        return record?.source === ${JSON.stringify(source)};
      })()`);
      if (ready && !returned) {
        await evaluate('history.back()');
        for (let j=0; j<200; j++) {
          await new Promise(resolve => setTimeout(resolve, 25));
          const home = await evaluate(`(() => {
            const input = document.getElementById('open-notebook');
            if (!input || input.disabled || document.getElementById('open-status').textContent) return null;
            return {restored: !!window.restored};
          })()`).catch(() => null);
          if (home) {
            restored = home.restored;
            returned = true;
            break;
          }
        }
        if (!returned) throw new Error('File picker still busy after Back');
        source = '# Second notebook after Back';
        await upload('Another notebook.md', source);
      } else if (ready && !redirected) {
        const legacy = await evaluate(`(() => {
          const url = new URL(sessionStorage.getItem('lastNavigation'));
          url.pathname = url.pathname.replace(/edit[.]html$/, 'studio.html');
          url.hash = 'legacy';
          return url.href;
        })()`);
        redirected = true;
        await send('Page.navigate', {url:legacy});
      } else if (ready && await evaluate("location.hash === '#legacy'")) {
        return {result: 'pass', restored, verified: 'prerender, prefixed links, failed open, file picker recovery, persisted drafts, Back, second upload and legacy Studio redirect'};
      }
    } catch (error) {
      if (!/context|navigat/i.test(error.message)) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('Opening a notebook from the homepage did not reach the editor');
}
