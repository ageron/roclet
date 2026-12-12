import { createWasmTransport } from '../compiler-adapter/wasm.mjs';
import { BuildCache, compilerNamespace } from './build-cache.mjs';
import { mountChanges } from './workspace.mjs';
import { BrowserPackages } from './packages.mjs';
let transport, cache, packages, pendingBundle;
function loadBundle(details) {
  return new Promise(resolve=>{pendingBundle=resolve;postMessage({packageNeeded:details});});
}
async function initialize({bytes,module,compilerDigest}) {
  const instance=await createWasmTransport(module??bytes);
  if(instance.workspace) {
    const namespace=await compilerNamespace(bytes,instance.cacheIdentity(),compilerDigest);
    cache=new BuildCache(namespace);
    // Install onmessage before loading modules that await the editor WASM.
    // An early postMessage would otherwise race the worker's initial import.
    let downloader;
    const fetchPackage=async(...args)=>{
      downloader??=await (await import('./package-download.mjs')).configuredPackageFetch();
      return downloader(...args);
    };
    packages=new BrowserPackages(new BuildCache(`${namespace}:packages`),{fetch:fetchPackage,loadBundle,onDownload:waiting=>postMessage({packageDownloading:waiting}),onProgress:details=>postMessage({packageProgress:details})});
    if(!instance.importCache(await cache.load())) await cache.clear();
  }
  return instance;
}
onmessage = async ({ data }) => {
  if(data.packageBundle) {
    const pending=pendingBundle;pendingBundle=null;
    pending?.(data.packageBundle.bytes);
    return;
  }
  try {
    transport ??= await initialize(data);
    // File bytes cross into WASM only when their content changes. Blob reads
    // happen in the worker, without routing binary data through source JSON.
    for (const file of data.workspace?.put ?? []) if (file.blob) file.bytes = new Uint8Array(await file.blob.arrayBuffer());
    mountChanges(transport,data.workspace);
    const start = performance.now();
    const result = packages?await packages.evaluate(transport,data.request):await transport(data.request);
    const workerMs=performance.now()-start;
    if(cache) {try {await cache.save(transport.takeCacheUpdates());} catch {await cache.clear();}}
    postMessage({ result, workerMs, transportMetrics:{requestBytes:transport.lastRequestBytes,responseBytes:transport.lastResponseBytes,memoryBytes:transport.memoryBytes?.(),
      fileBytes:(data.workspace?.put??[]).reduce((n,file)=>n+(file.bytes?.byteLength??new TextEncoder().encode(file.source).length),0)} });
  } catch (error) { postMessage({ error: error.stack ?? error.message, errorName:error.name }); }
};
