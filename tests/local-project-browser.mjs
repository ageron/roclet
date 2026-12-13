(async()=>{
  const assert=(condition,message)=>{if(!condition)throw new Error(message);};
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const until=async(fn,label)=>{for(let i=0;i<800;i++){if(await fn())return;await pause(25);}throw new Error('Timed out: '+label);};
  const {serverProjectReady}=await import('/web/files/server-project.mjs'),project=await serverProjectReady;
  assert(project,'Local server detected');
  assert(!new URL(location.href).searchParams.has('token'),'Login removes the token from the URL');
  assert(!document.cookie.includes(project.config.token),'Session cookie is HttpOnly');
  await until(()=>document.getElementById('project-heading'),'Signals project notebook list');
  assert(document.querySelector('[aria-labelledby="project-heading"] a[href$="file=Notebook.roc"]'),'Project notebooks link to their disk files');
  const frame=document.createElement('iframe');frame.style.cssText='width:100%;height:800px';document.body.replaceChildren(frame);
  let win,n,files;
  const load=async(url)=>{
    frame.src=url;await new Promise(r=>frame.onload=r);
    await until(()=>{
      const doc=frame.contentDocument;
      if(doc.documentElement.dataset.startup==='error') throw Error('Editor startup failed: '+doc.body.innerText);
      return doc.documentElement.dataset.startup==='ready';
    },'editor startup');
    win=frame.contentWindow;
    n=(await win.eval("import('./edit.mjs')")).workbench().left.notebook;
    files=(await win.eval("import('./files/local-files.mjs')")).localFiles;
    n.setAuto(false);
  };
  await load('/web/edit.html?file=Notebook.roc');
  assert(n.state.serverFile.path==='Notebook.roc','File identity');
  await n.run();assert(n.result?.evaluation?.values?.[0]?.text==='42.0','Local imported module: '+JSON.stringify(n.result));
  const helper=(await project.call('read','Helper.roc')).source;
  await project.call('write','Helper.roc',{source:helper.replace('42','43'),expected:helper});
  const request=n.session.request.bind(n.session), before=n.state.cells[0].source;
  let dispatched=0;
  n.session.request=(...args)=>{dispatched++;return request(...args);};
  await n.run();
  assert(dispatched===1 && before===n.state.cells[0].source,'Changed import dispatches exactly once with unchanged notebook text');
  assert(n.result?.evaluation?.values?.[0]?.text==='43.0','Imported module reread from disk');
  n.editCell(0,'import Helper\nout_1 = Helper.answer + 1');
  await files.save(n,()=>{throw new Error('Unexpected picker');});
  assert((await project.call('read','Notebook.roc')).source.includes('main! ='),'Saved runnable generated main');
  assert(files.status(n.state).startsWith('Saved to'),'Disk saved status: '+JSON.stringify({status:files.status(n.state),revision:n.state.revision,binding:files.get(n.state)}));
  await load('/web/edit.html?file=Notebook.roc');
  assert(files.get(n.state)?.handle.serverPath==='Notebook.roc','File association survives reload');
  n.editCell(0,'import Helper\nout_1 = Helper.answer + 2');await n.persist();const recoveryId=n.state.id;
  await load('/web/edit.html?file=Notebook.roc');
  assert(n.state.id===recoveryId && n.state.cells[0].source.includes('+ 2'),'Unsaved recovery survives reload');
  const disk=(await project.call('read','Notebook.roc')).source;
  await project.call('write','Notebook.roc',{source:disk+'\n# external\n',expected:disk});
  let conflict=false;try{await files.save(n,()=>null);}catch(error){conflict=/changed outside/.test(error.message);}
  assert(conflict,'External edit is preserved');
  assert((await project.call('read','Notebook.roc')).source.endsWith('# external\n'),'Conflict did not overwrite disk');
  n.editCell(0,'import Helper\nout_1 = Helper.answer + 3');
  await files.save(n,async()=>project.handle('Copy.roc'),{as:true});
  n.undo(false);
  assert(n.state.serverFile.path==='Copy.roc','Undo preserves Save as association');
  await files.save(n,()=>null);
  assert(n.state.serverFile.path==='Copy.roc','Save as rebinds file');
  assert((await project.call('read','Copy.roc')).source.includes('+ 2'),'Save as contains edits');
  const {captureExport}=await win.eval("import('./files/sharing.mjs')");
  const manifest=await (await fetch('/artifacts/manifest.json')).json();
  const capture=await captureExport(n,manifest);
  assert(capture.document.files.some(f=>f.path==='Helper.roc' && f.source.includes('43')),'Bundles include current disk modules');
  await n.open('app [main!] {}\n\n# %%\nimport Helper\nout_1 = Helper.answer + 10\n','Fresh.roc');
  await files.save(n,async()=>project.handle('Fresh.roc'));
  assert((await project.call('read','Fresh.roc')).source.includes('main! ='),'New notebook validates with target-directory imports');
  const clean=(await project.call('read','Fresh.roc')).source;
  await project.call('write','Fresh.roc',{source:clean.replace('+ 10','+ 11'),expected:clean});
  win.dispatchEvent(new win.Event('focus'));
  await until(()=>n.state.source.includes('+ 11'),'clean notebook reloads external edits on focus');
  // LocalFiles.open publishes the new source before it rebinds the disk file.
  await until(()=>n.state.serverFile,'reloaded notebook binds its disk file');
  assert(n.state.serverFile.path==='Fresh.roc','Reload keeps file identity');
  // Test the actual local file menu and accessible picker, not just transport calls.
  win.document.querySelector('#open-local').click();
  await until(()=>win.document.querySelector('.local-project-dialog[open]'),'project picker');
  const dialog=win.document.querySelector('.local-project-dialog');
  assert(dialog.textContent.includes('Notebook.roc'),'Disk notebooks listed');
  [...dialog.querySelectorAll('button')].find(b=>b.textContent==='Cancel').click();
  const {configuredPackageFetch}=await win.eval("import('./packages/package-download.mjs')");
  const requests=[];const fetchPackage=await configuredPackageFetch({configUrl:new URL('/web/package-config.json',location.href),fetch:async(url)=>{requests.push(String(url));return {ok:true,json:async()=>({endpoint:null})};}});
  await fetchPackage('https://github.com/test/test/releases/download/1/hash.tar.zst',{});
  assert(requests.at(-1).includes('/api/packages/test/test/1/hash.tar.zst'),'Local package route selected automatically');
  const download=await configuredPackageFetch();
  const packageUrl='https://github.com/test/test/releases/download/1/FPCEjLpsoY5fJ6nDBCeJQ1s6aMTQjMWUYAVQu6QdNuzr.tar.zst';
  const {BrowserPackages}=await import('/web/packages/packages.mjs');
  const {BuildCache}=await import('/web/compiler/build-cache.mjs');
  let prompted=false,downloaded=0;
  const packages=new BrowserPackages(new BuildCache('authenticated-package-test',{indexedDB:null}),{
    fetch:download,loadBundle:()=>{prompted=true;throw Error('Unexpected manual package prompt');}
  });
  const result=await packages.install({installPackage:(_url,bytes)=>{downloaded=bytes.length;return true;}},packageUrl);
  assert(result==='downloaded' && downloaded>0 && !prompted,'Package fetched through the authenticated proxy without manual upload');
  // Exercise renderer loading through the authenticated server from an opaque iframe.
  const {renderPlotly}=await import('/web/rendering/plotly-view.mjs');
  const chart=renderPlotly(JSON.stringify({data:[{x:[0,1],y:[0,1],type:'scatter'}],layout:{}}),'Test chart',document);
  const chartReady=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{window.removeEventListener('message',receive);reject(Error('Authenticated chart timed out'));},20000);
    function receive(event){if(event.source!==chart.contentWindow || !event.data?.localChart)return;clearTimeout(timer);window.removeEventListener('message',receive);resolve(event.data);}
    window.addEventListener('message',receive);
  });
  chart.srcdoc=chart.srcdoc.replace('</body>',`<script>const timer=setInterval(()=>{const chart=document.getElementById('chart');if(chart.dataset.ready!=='true' && !chart.hidden)return;clearInterval(timer);let blocked=false;try{parent.document.body;}catch{blocked=true;}parent.postMessage({localChart:true,ready:chart.dataset.ready==='true',blocked},'*');},25);</script></body>`);
  document.body.append(chart);const chartResult=await chartReady;chart.remove();
  assert(chartResult.ready && chartResult.blocked,'Chart renders without granting access to its parent');
  n.dispose();return {result:'pass',checks:'local module loading and refresh, runnable disk save, persistent binding, unsaved recovery, external conflict, Save as, file picker, package transport, bundle modules, new notebook imports and clean external reload'};
})()
