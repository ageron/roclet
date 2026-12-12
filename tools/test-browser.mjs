// Browser checks use local fixtures and the production static package mirror.
// Each driver owns a fresh Chrome profile/server.
import {spawn} from 'node:child_process';
import {appendFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import {fileURLToPath,pathToFileURL} from 'node:url';
const driver=fileURLToPath(new URL('./browser-check.mjs',import.meta.url));
const suites=[
  // Full parity plus a new worker per execution fixture outgrows the usual
  // three-minute budget on shared CI runners. Keep other suites bounded as before.
  ['Document parity','document-conformance',null,null,300000],
  ['Reactive evaluation','m4-conformance'],
  ['Notebook lifecycle','edit-conformance'],
  ['Document transactions','document-writes'],
  ['Home recent notebooks','../index','browser-recents-probe.mjs'],
  ['Home recent notebooks, mobile','../index','browser-recents-probe.mjs','390x960'],
  ['Homepage and file picker under a Pages prefix','../index','browser-home-scenario.mjs',null,30000,'/roclet/'],
  ['Document formats','formats','browser-formats-probe.mjs',null,120000,'/roclet/'],
  ['Installation guide','install','browser-guide-probe.mjs','390x960',30000,'/roclet/'],
  ['Notebook startup','startup-conformance'],
  ['Desktop notebook UI','edit-ui-conformance'],
  ['Compact notebook UI','edit-ui-conformance',null,'390x960'],
  ['Sharing and offline','m3-conformance'],
  ['Offline editor across updates','edit?new=1','browser-offline-scenario.mjs',null,180000,'/roclet/'],
  ['Gist sharing','edit?new=1','browser-gist-share-probe.mjs','390x960'],
  ['Rich outputs','m5-conformance'],
  ['Plotly charts','plotly-conformance'],
  ['Responsive controls','edit?new=1','browser-responsive-scenario.mjs'],
  ['Insert picker','edit?new=1','browser-snippets-scenario.mjs'],
  ['Insert picker, mobile','edit?new=1','browser-snippets-scenario.mjs','390x960'],
  ['Math','math-conformance'],
  ['Workspace and packages','workspace-conformance'],
  ['Wall Area memory and module transfers','workspace-benchmark'],
  ['Compiler service, per panel','compiler-service-conformance'],
  ['Compiler service, shared slot','compiler-service-conformance?compiler=single'],
  ['Static package mirror','package-mirror-conformance',null,null,300000],
  ['Package sharing across tabs','edit?new=1','browser-package-sharing-scenario.mjs'],
  ['Package retries and progress','package-loading-conformance'],
  ['Side-by-side notebooks','dual-conformance'],
  ['Side-by-side notebooks, medium width','dual-conformance?medium'],
  ['Side-by-side notebooks as tabs','dual-conformance?compact'],
  ['Demos','demos-conformance'],
  ['Desktop assertions','edit','browser-expect-probe.mjs'],
  ['Compact assertions','edit','browser-expect-probe.mjs','390x960'],
  ['Desktop attachments','edit?new=1','browser-attachments-probe.mjs'],
  ['Compact attachments','edit?new=1','browser-attachments-probe.mjs','390x960'],
  ['CSV demo startup','edit?example=csv-attachments&verify-demo-startup=1','browser-attachments-probe.mjs'],
  ['CSV demo evaluation','edit?new=1&parser-demo=1','browser-attachments-probe.mjs'],
  ['Plume demo and offline reuse','edit?example=plume-charts','browser-plume-probe.mjs'],
  ['Meeting scheduler and offline reuse','edit?example=meeting-windows','browser-time-probe.mjs'],
];
// Each worker owns a complete driver process, including Chrome/profile/server.
// Buffer its log so parallel suites still produce readable GitHub log groups.
function runSuite([label,page,script,viewport,timeout=180000,sitePrefix]) {
  const [name,query]=page.split('?');
  const args=[driver,'--page',`web/${name}.html${query===undefined?'':'?'+query}`,'--timeout',String(timeout)];
  if(script)args.push(script.endsWith('-scenario.mjs')?'--scenario':'--script',fileURLToPath(new URL(script,import.meta.url)));
  if(viewport)args.push('--viewport',viewport);
  if(sitePrefix)args.push('--site-prefix',sitePrefix);
  if(script==='browser-home-scenario.mjs')args.push('--cache-pages');
  return new Promise(resolve=>{
    const child=spawn(process.execPath,args,{stdio:['ignore','pipe','pipe']});
    const chunks=[];
    child.stdout.on('data',chunk=>chunks.push(chunk));
    child.stderr.on('data',chunk=>chunks.push(chunk));
    child.on('error',error=>chunks.push(Buffer.from(error.stack+'\n')));
    child.on('close',code=>resolve({code:code??1,log:Buffer.concat(chunks).toString()}));
  });
}

export async function runSuites(items,{jobs=2,run=runSuite,report=()=>{}}={}) {
  if(!Number.isInteger(jobs)||jobs<1)throw new Error('Browser jobs must be a positive integer');
  const results=new Array(items.length);
  let next=0;
  await Promise.all(Array.from({length:Math.min(jobs,items.length)},async()=>{
    while(next<items.length) {
      const index=next++,start=performance.now();
      let result;
      try {result=await run(items[index]);}
      catch(error) {result={code:1,log:String(error.stack??error)};}
      results[index]={...result,label:items[index][0],seconds:(performance.now()-start)/1000};
      report(results[index]);
    }
  }));
  return results;
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const jobs=Number(process.env.ROCLET_BROWSER_JOBS??2),start=performance.now();
  const results=await runSuites(suites,{jobs,report:result=>{
    console.log(`::group::${result.label} (${result.seconds.toFixed(1)}s)`);
    process.stdout.write(result.log);
    console.log('::endgroup::');
  }});
  const summary=[
    `Browser suites: ${((performance.now()-start)/1000).toFixed(1)}s elapsed, ${jobs} workers.`,
    '', '| Suite | Time | Result |', '| --- | ---: | --- |',
    ...[...results].sort((a,b)=>b.seconds-a.seconds).map(r=>`| ${r.label} | ${r.seconds.toFixed(1)}s | ${r.code===0?'PASS':'FAIL'} |`),
    '',
    ...results.flatMap(r=>{try{const t=JSON.parse(r.log).interaction;return t?[`${r.label}: ${(t.drawnAt-t.receivedAt).toFixed(1)} ms input to drawn; ${(t.paintOpportunityAt-t.drawnAt).toFixed(1)} ms to subsequent paint opportunity (non-gating).`]:[];}catch{return [];}}),
  ].join('\n');
  console.log(summary);
  if(process.env.GITHUB_STEP_SUMMARY)await appendFile(process.env.GITHUB_STEP_SUMMARY,summary+'\n');
  if(results.some(result=>result.code!==0))process.exitCode=1;
}
