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

async function run(browser,[path,probe,width=1280]) {
  const page=await browser.newPage({viewport:{width,height:960}});
  const errors=[];
  let timer;
  page.on('pageerror',error=>errors.push(String(error)));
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
    } else if(probe==='offline') {
      result=await checkOffline({
        base:base.href,
        evaluate:script=>page.evaluate(script),
        go:url=>page.goto(url,{timeout}),
        setOffline:offline=>page.context().setOffline(offline),
      });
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
    await page.close();
  }
}

for(const engine of values.engines.split(',')) {
  if(!['firefox','webkit','chromium'].includes(engine)) throw Error('Unknown engine '+engine);
  const browser=await playwright[engine].launch({executablePath:process.env[engine.toUpperCase()+'_PATH']});
  try {
    for(const suite of suites) {
      const result=await run(browser,cases[suite]);
      console.log(JSON.stringify({engine,version:browser.version(),suite,...result}));
      if(result?.result!=='pass') process.exitCode=1;
    }
  } finally {await browser.close();}
}
