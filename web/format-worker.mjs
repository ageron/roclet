import {createWasmTransport} from '../compiler-adapter/wasm.mjs';
import {BuildCache, compilerNamespace} from './build-cache.mjs';
import {checkPatch, matchesBundle} from './compiler-wire.mjs';
import {mountChanges} from './workspace.mjs';
import {sha256} from './offline-cache.mjs';
import {BrowserPackages} from './packages.mjs';

let transport, cache, packages, previous, active, failed = false;
function reply(payload) {
  postMessage({ticket:active.ticket, ...payload});
}

function loadBundle(details) {
  return new Promise(resolve => {
    const token = crypto.randomUUID();
    // A rejected archive may have partially mutated the compiler. Issue
    // only a cold continuation. The parent retires us before prompting.
    if (details.discard) failed = true;
    else active.pending = {url:details.url, token, resolve};
    reply({packageNeeded:{...details, token}});
  });
}

async function initialize({module, compilerDigest}) {
  const instance = await createWasmTransport(module);
  if (instance.workspace) {
    const namespace = await compilerNamespace(null, instance.cacheIdentity(), compilerDigest);
    cache = new BuildCache(namespace);
    // Install onmessage before loading modules that await the editor WASM.
    let downloader;
    packages = new BrowserPackages(new BuildCache(`${namespace}:packages`), {
      fetch:async (...args) => {
        downloader ??= await (await import('./package-download.mjs')).configuredPackageFetch();
        return downloader(...args);
      },
      loadBundle,
      onDownload:waiting => reply({packageDownloading:waiting}),
      onProgress:details => reply({packageProgress:details}),
    });
    if (!instance.importCache(await cache.load())) {
      await cache.clear();
      throw new Error('Cannot restore compiler cache. Run again to rebuild it.');
    }
  }
  return instance;
}

async function applyWorkspace(patch) {
  let fileBytes = 0;
  for (const file of patch?.put ?? []) {
    if (file.blob) {
      file.bytes = new Uint8Array(await file.blob.arrayBuffer());
      if (file.sha256 !== await sha256(file.bytes)) throw new Error('Attachment hash mismatch');
      fileBytes += file.bytes.length;
    } else fileBytes += new TextEncoder().encode(file.source).length;
  }
  mountChanges(transport,patch);
  return fileBytes;
}

onmessage = async ({data}) => {
  if (data.packageBundle) {
    const pending = active?.pending;
    if (pending && matchesBundle(active.ticket,data.packageBundle,pending) &&
        matchesBundle(data.ticket,data.packageBundle,pending)) {
      active.pending = null;
      pending.resolve(data.packageBundle.bytes);
    }
    return;
  }
  if (failed || active) {
    postMessage({ticket:data.ticket, error:'Compiler worker unavailable', compilerLost:true});
    return;
  }
  const {ticket, request, bundle} = data;
  active = {ticket};
  try {
    checkPatch(data,previous);
    if (bundle && (previous || !matchesBundle(ticket,bundle))) throw new Error('Invalid package continuation');
    transport ??= await initialize(data);
    const fileBytes = await applyWorkspace(data.workspace);
    const start = performance.now();
    const result = packages ? await packages.evaluate(transport,request,bundle) : transport(request);
    const workerMs = performance.now() - start;
    if (cache) {
      const updates = transport.takeCacheUpdates();
      try { await cache.save(updates); } catch { await cache.clear(); }
    }
    reply({result, workerMs, transportMetrics:{
      requestBytes:transport.lastRequestBytes, responseBytes:transport.lastResponseBytes,
      memoryBytes:transport.memoryBytes(), fileBytes,
    }});
    previous = ticket;
  } catch (error) {
    // A failed drop, put or compiler call can leave the Wasm heap partially
    // mutated. Never acknowledge that base or accept another job on it.
    failed = true;
    reply({error:error.message || String(error), errorName:error.name, compilerLost:true});
  } finally { active = null; }
};
