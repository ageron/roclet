// A fresh profile and a real service worker under the Pages deployment prefix.
// The previous build imports a module URL that no longer exists on the server.
export default async function ({evaluate,send,base}) {
  await send('Network.enable');
  await send('Network.setCacheDisabled',{cacheDisabled:true});
  return checkOffline({
    base,evaluate,
    setOffline:offline=>send('Network.emulateNetworkConditions',{offline,latency:0,downloadThroughput:-1,uploadThroughput:-1}),
    async go(url) {
      const result=await send('Page.navigate',{url});
      if(result.errorText) throw Error('Navigation failed: '+result.errorText);
    },
  });
}

export async function checkOffline({evaluate,go,setOffline,base,beforeRollback}) {
  const wait=async (condition,label)=>{
    for(let attempt=0;attempt<600;attempt++) {
      try {if(await evaluate(condition)) return;}
      catch(error) {if(!/context|navigat/i.test(error.message)) throw error;}
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw Error(label+': '+await evaluate("location.href+' '+document.body.innerText.slice(0,500)"));
  };
  const ready="document.documentElement.dataset.ready==='true'";
  await wait(ready,'Initial editor');
  const oldName=await evaluate(`(async()=>{
    const {activateRelease,prepareRelease,sha256}=await import('./storage/offline-cache.mjs');
    const base=new URL('./',location.href).href;
    if(navigator.serviceWorker.controller) throw Error('Profile already controlled');
    const release=await (await fetch('./offline-release.json')).json();
    const html=await (await fetch('./edit.html')).text();
    const previous=new TextEncoder().encode(html.replace('./edit.mjs','./previous-editor.mjs')+'<!--previous editor-->');
    release.assets.find(asset=>asset.path==='edit.mjs').path='previous-editor.mjs';
    Object.assign(release.assets.find(asset=>asset.path==='edit.html'),{
      bytes:previous.length,sha256:await sha256(previous),
    });
    release.version=await sha256(new TextEncoder().encode(JSON.stringify(release.assets)));
    const fetcher=(url,options)=>{
      if(url.endsWith('/edit.html')) return new Response(previous,{headers:{'Content-Type':'text/html'}});
      if(url.endsWith('/previous-editor.mjs')) return fetch('./edit.mjs',options);
      return fetch(url,options);
    };
    await prepareRelease(release,base,{fetcher});
    return (await activateRelease(release,base)).name;
  })()`);
  const install=async()=> {
    await evaluate(`(async()=>{
      await (await import('./storage/offline.mjs')).prepareOffline();
      await navigator.serviceWorker.ready;
    })()`);
    await wait(`(async()=>{
      const {readCatalog}=await import('./storage/offline-cache.mjs');
      const state=await readCatalog(new URL('./',location.href).href);
      return state.previous?.name===${JSON.stringify(oldName)} && await caches.has(state.previous.name);
    })()`,'Verified release retained after activation');
  };
  const navigate=async (query,offline)=>{
    await setOffline(offline);
    await go(new URL('web/edit.html?'+query,base).href);
    await wait(ready+' && location.search.includes('+JSON.stringify(query.split('&')[0])+')','Startup '+query);
  };
  await install();
  await beforeRollback?.();
  await navigate('test=rollback&controller=previous#editor',true);
  await wait(`navigator.serviceWorker.controller && !location.search.includes('controller') &&
    location.hash==='#editor' && document.lastChild.nodeValue==='previous editor'`,'Whole-release rollback and redirect');
  // Explicit preparation while the previous app is running stages a retry.
  // The same service worker remains registered and serves the old client.
  await setOffline(false);
  const staged=await evaluate(`(async()=>{
    const {prepareOffline}=await import('./storage/offline.mjs');
    const result=await prepareOffline();
    return result.waiting && (await (await fetch('./edit.html')).text()).endsWith('<!--previous editor-->');
  })()`);
  if(!staged) throw Error('Retry switched a running client');
  await go('about:blank');
  await wait("location.href==='about:blank'",'Release the last controlled page');
  await navigate('test=candidate&example=reactivity',true);
  await wait(`(async()=>{
    const {readCatalog}=await import('./storage/offline-cache.mjs');
    const state=await readCatalog(new URL('./',location.href).href);
    return navigator.serviceWorker.controller && !state.previous && state.confirmed===state.active.name &&
      !await caches.has(${JSON.stringify(oldName)}) && !!document.querySelector('#cells .result-block.value');
  })()`,'Compiler-backed boot and retirement');
  return {result:'pass',base,offline:'controller rollback, redirect, compiler-backed candidate boot and evaluation'};
}
