// Optional cross-engine checks against a local "zig build serve" source tree.
// Playwright and its browser binaries are test tools outside the distribution.
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {parseArgs} from 'node:util';
import {checkOffline} from './browser-offline-scenario.mjs';

const {values}=parseArgs({options:{
  'base-url':{type:'string',default:'http://127.0.0.1:4173/'},
  engines:{type:'string',default:'firefox,webkit'},
  suites:{type:'string'},
  timeout:{type:'string',default:'180000'},
}});
const base=new URL(values['base-url']);
const timeout=Number(values.timeout);
if(!Number.isSafeInteger(timeout) || timeout<1) throw Error('Expected a positive timeout in milliseconds.');
const cases={
  home:['index.html','browser-recents-probe.mjs'],
  early:['index.html','earlyFile'],
  guide:['web/install.html','browser-guide-probe.mjs',390],
  formats:['web/formats.html','browser-formats-probe.mjs'],
  gist:['web/edit.html?new=1','browser-gist-share-probe.mjs',390],
  writes:['web/document-writes.html'],
  startup:['web/startup-conformance.html'],
  editor:['web/edit-ui-conformance.html'],
  compact:['web/edit-ui-conformance.html',null,390],
  touch:['web/edit.html?new=1','touch',390],
  panels:['web/dual-conformance.html'],
  tabs:['web/dual-conformance.html?compact'],
  storage:['web/m3-conformance.html'],
  offline:['web/edit.html?new=1','offline'],
  widgets:['web/m5-conformance.html'],
  worker:['web/compiler-service-conformance.html'],
  single:['web/compiler-service-conformance.html?compiler=single'],
};
const suites=values.suites?.split(',')??Object.keys(cases);
for(const name of suites) if(!Object.hasOwn(cases,name)) throw Error('Unknown suite '+name);
const playwright=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH??'playwright');

// A v1 tab stays open across installation. A second tab under the new
// worker commits a change and must prevent rollback while it is still live.
async function checkPeer(page) {
  const fixture=await page.evaluate(async()=>{
    const {DraftStore}=await import('../tests/draft-store-v1.mjs');
    const {newDraft}=await import('./notebook/edit-model.mjs');
    const {sha256}=await import('./storage/offline-cache.mjs');
    const name=crypto.randomUUID(),store=new DraftStore(name);
    const draft=newDraft('Previous tab'),blob=new Blob(['abc']);
    draft.attachments=[{path:'data/a.txt',blob,sha256:await sha256(await blob.arrayBuffer())}];
    await store.save(draft);
    await store.removeFromRecents(draft.id);
    window.previousTab={store,draft};
    return {name,id:draft.id};
  });
  const peer=await page.context().newPage();
  try {
    await peer.goto(new URL('web/formats.html',base).href);
    await peer.evaluate(async({name,id})=>{
      if(!navigator.serviceWorker.controller) throw Error('Peer is not under worker control');
      const {DraftStore}=await import('./storage/edit-store.mjs');
      const store=new DraftStore(name),draft=await store.get(id);
      draft.title='Candidate tab';
      await store.save(draft);
      store.close();
    },fixture);
    await page.evaluate(async()=>{
      const {store,draft}=window.previousTab;
      const failure=await store.save(draft).then(()=>null,error=>error);
      if(!failure?.message.includes('Another tab')) throw Error('Stale v1 tab did not report a conflict');
      const saved=await store.get(draft.id);
      if(saved.title!=='Candidate tab' || !saved._hiddenFromRecents || await saved.attachments[0].blob.text()!=='abc') {
        throw Error('v1 tab could not reopen the candidate save');
      }
      store.close();
    });
    const blocked=await page.goto(new URL('web/edit.html?controller=previous',base).href);
    if(blocked.status()!==503 || !(await page.locator('body').innerText()).includes('Close other Roclet tabs')) {
      throw Error('Rollback was not blocked while another client was open');
    }
  } finally {await peer.close();}
}

async function run(context,[path,probe]) {
  let page=context.pages()[0]??await context.newPage();
  const errors=[];
  let timer;
  const recordError=error=>errors.push(String(error));
  page.on('pageerror',recordError);
  try {
    if(probe==='earlyFile') {
      await page.addInitScript(()=>{
        new MutationObserver((_,observer)=>{
          const picker=document.getElementById('open-notebook');
          if(!picker) return;
          observer.disconnect();
          const data=new DataTransfer();
          data.items.add(new File(['# Early upload 🌱'],'Early upload.md'));
          picker.files=data.files;
          picker.dispatchEvent(new Event('change',{bubbles:true}));
        }).observe(document,{childList:true,subtree:true});
      });
    }
    await page.goto(new URL(path,base).href,{timeout,waitUntil:probe==='earlyFile'?'commit':'load'});
    let result;
    if(probe==='earlyFile') {
      await page.waitForURL('**/web/edit.html*',{timeout});
      await page.waitForFunction(()=>document.documentElement.dataset.ready==='true',undefined,{timeout});
      result=await page.evaluate(async()=>{
        const {workbench}=await import('./edit.mjs');
        const {title,source}=workbench().active.notebook.state;
        return {result:title==='Early upload' && source==='# Early upload 🌱'?'pass':'fail'};
      });
    } else if(probe==='touch') {
      await page.waitForFunction(()=>document.documentElement.dataset.ready==='true',undefined,{timeout});
      const source='out_1 = "🙂 שלום"';
      const cells=page.getByRole('region',{name:'Notebook cells'});
      await cells.getByRole('button',{name:'Insert code cell at start'}).tap();
      await page.keyboard.insertText(source);
      await page.keyboard.press('Escape');
      const selected=cells.getByRole('article',{name:'Cell 1, Code, selected'});
      await selected.getByRole('button',{name:'Select cell 1',pressed:true}).waitFor();
      if(!await selected.evaluate(node=>node===document.activeElement)) throw Error('Escape lost cell focus');
      await page.keyboard.press('Enter');
      const editor=cells.getByRole('textbox',{name:'Cell 1 source'});
      if(!await editor.evaluate((node,text)=>node===document.activeElement && node.textContent===text,source)) {
        throw Error('Enter lost source or editor focus');
      }
      result={result:'pass',verified:'touch insertion, Unicode input, accessible names, selection and keyboard focus'};
    } else if(probe==='offline') {
      // A WebKit navigation can leave the outgoing page in clients.matchAll()
      // without exposing replacesClientId. Close every controlled tab before
      // opening the bookmark, including the blocked response itself.
      const freshTab=async()=>{
        const old=page;
        page=await context.newPage();
        page.on('pageerror',recordError);
        await old.close();
      };
      result=await checkOffline({
        base:base.href,
        beforeRollback:async()=>{await checkPeer(page);await freshTab();},
        evaluate:script=>page.evaluate(script),
        go:url=>url==='about:blank'?freshTab():page.goto(url,{timeout}),
        setOffline:offline=>context.setOffline(offline),
      });
      result.tabs='v1 conflict, hidden draft and Blob recovery, rollback blocked by a live client';
    } else if(probe) {
      if(probe==='browser-recents-probe.mjs') await page.waitForFunction(()=>document.querySelector('#recent-status')?.textContent.startsWith('No recent'),undefined,{timeout});
      const script=await readFile(new URL(probe,import.meta.url),'utf8');
      result=await Promise.race([page.evaluate(script),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('Probe timed out')),timeout);
      })]);
    } else {
      await page.waitForFunction(()=>document.documentElement.dataset.result,undefined,{timeout});
      result=await page.evaluate(()=>({
        result:document.documentElement.dataset.result,
        status:document.querySelector('#status')?.textContent,
        log:document.querySelector('#log')?.textContent,
      }));
    }
    if(errors.length) return {...result,result:'fail',errors};
    return result;
  } catch(error) {
    const body=await page.evaluate(()=>document.body?.innerText.slice(-1500)).catch(()=>null);
    return {result:'fail',failure:String(error),errors,body};
  } finally {
    clearTimeout(timer);
  }
}

for(const engine of values.engines.split(',')) {
  if(!['firefox','webkit','chromium'].includes(engine)) throw Error('Unknown engine '+engine);
  for(const suite of suites) {
    // Empty userDataDir creates a disposable on-disk profile. In private
    // contexts WebKit refuses to persist Blob attachments in IndexedDB.
    const context=await playwright[engine].launchPersistentContext('',{
      executablePath:process.env[engine.toUpperCase()+'_PATH'],
      viewport:{width:cases[suite][2]??1280,height:960},
      hasTouch:suite==='touch',
    });
    try {
      const result=await run(context,cases[suite]);
      console.log(JSON.stringify({engine,version:context.browser().version(),suite,...result}));
      if(result?.result!=='pass') process.exitCode=1;
    } finally {await context.close();}
  }
}
