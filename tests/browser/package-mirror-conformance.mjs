const log=document.querySelector('#log');log.textContent='';
try {
  const manifest=await fetch('./vendor/roc-packages/manifest.json').then(r=>r.json());
  const bytes=await fetch('../artifacts/roclet.wasm').then(r=>r.arrayBuffer());
  const module=path=>JSON.stringify(new URL(path,location.href).href);
  const workerSource=`
    import {createWasmTransport} from ${module('../compiler-adapter/wasm.mjs')};
    import {BrowserPackages} from ${module('./packages/packages.mjs')};
    import {BuildCache} from ${module('./compiler/build-cache.mjs')};
    onmessage=async({data})=>{try {
      const {configuredPackageFetch}=await import(${module('./packages/package-download.mjs')});
      const requests=[];
      const download=await configuredPackageFetch({fetch:(url,options)=>{
        if(new URL(url).origin!==data.origin)throw Error('External request: '+url);
        requests.push(String(url));return fetch(url,options);
      }});
      const raw=await createWasmTransport(data.bytes);
      const packages=new BrowserPackages(new BuildCache('mirror-conformance',{indexedDB:null}),{fetch:download});
      const result=await packages.evaluate(raw,{operation:'document',action:'evaluate',format:'roc',source:data.source});
      postMessage({result,requests});
    } catch(error) {postMessage({error:error.stack});}};
  `;
  const cases={
    'ageron/roc-ascii':['Ascii','Ascii.from_str("hello").map_ok(Ascii.to_str) == Ok("hello")'],
    'ageron/roc-isodate':['Date','Date.from_ymd(2026, 11, 5).add_days(1).to_iso_str() == "2026-11-06"'],
    'kili-ilo/roc-random':['Random','Random.step(Random.seed(1234), Random.list(Random.bounded_u32(25, 75), 10)).value.len() == 10'],
    'lukewilliamboswell/roc-parser':['Utf8','Utf8.parse_str(Utf8.digits, "12345") == Ok(12345)'],
    'lukewilliamboswell/roc-time':['PosixDelta','PosixDelta.from_microseconds(-42).to_microseconds() == -42'],
    'lukewilliamboswell/roc-graph-layout':['Geom','Geom.hypot(3, 4) == 5'],
    'niclas-ahden/roc-base64':['Base64','Base64.encode("hi".to_utf8()) == "aGk="'],
    'roc-lang/path':['Path','Str.inspect(Path.unix("abc")) == "<opaque>"'],
    'roc-lang/unicode':['Scalar','Scalar.from_u32(65).is_ok()'],
  };
  let failed=false;
  for(const entry of manifest.packages) {
    const sample=cases[entry.package];if(!sample)continue; // Other packages have full demo probes.
    const [name,expression]=entry.package==='lukewilliamboswell/roc-parser' && entry.version==='6.0.0-rc.5'
      ? ['CSV','CSV.parse_str("name\\nAda\\n", {}).is_ok()']
      : sample;
    const source=`app [] { pkg: "${entry.url}" }\n\nimport pkg.${name}\nout_ok = ${expression}\n`;
    const blob=URL.createObjectURL(new Blob([workerSource],{type:'text/javascript'}));
    const worker=new Worker(blob,{type:'module'});
    try {
      const response=await new Promise((resolve,reject)=>{
        worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data);
        worker.onerror=reject;worker.postMessage({bytes,source,origin:location.origin});
      });
      if(!response.requests.some(url=>url.includes('/archives/')))throw Error('No static package download');
      const legacyUnicode=entry.package==='roc-lang/unicode' && ['4.2.0','4.3.0','4.3.1'].includes(entry.version);
      if(legacyUnicode) {
        // Keep the original URLs downloadable for older Roc compilers.
        const incompatible=response.result.evaluation.diagnostics?.some(d=>d.title==='Type Mismatch' && d.message.includes('Iter.custom'));
        if(response.result.status!=='diagnostic' || !incompatible)throw Error(entry.url+' did not report the expected legacy iterator API mismatch');
        log.textContent+=`PASS ${entry.package} ${entry.version} (archival download and compatibility diagnostic)\n`;
        continue;
      }
      if(response.result.status!=='ok' || response.result.evaluation.values[0]?.text!=='True')throw Error(entry.url+'\n'+JSON.stringify({status:response.result.status,diagnostics:response.result.diagnostics,evaluation:response.result.evaluation}));
      log.textContent+=`PASS ${entry.package} ${entry.version}\n`;
    } catch(error) {failed=true;log.textContent+=error.stack+'\n';}
    finally {worker.terminate();URL.revokeObjectURL(blob);}
  }
  document.documentElement.dataset.result=failed?'fail':'pass';
} catch(error) {log.textContent+=error.stack;document.documentElement.dataset.result='fail';}
