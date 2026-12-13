// Optional browser test driver: Node 22+ and a locally installed Chrome.
// It uses Chrome's DevTools protocol directly and needs no npm packages.
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve,extname,sep} from 'node:path';
import {tmpdir} from 'node:os';

const args=process.argv.slice(2),option=(key,fallback)=>{const i=args.indexOf(key);return i<0?fallback:args[i+1];};
const root=resolve(import.meta.dirname,'..'),page=option('--page','web/workspace-conformance.html');
const timeout=Number(option('--timeout','120000')),startupTimeout=Number(option('--startup-timeout','60000')),profile=await mkdtemp(resolve(tmpdir(),'roclet-browser-'));
const networkLog=option('--network-log',null),requests=new Map(),networkFailures=[];
const packageEndpoint=option('--package-endpoint',null);
const sitePrefix=option('--site-prefix','/');
// A comparison run can substitute the editor modules. The
// compiler, vendor tree and other assets always come from the same build.
const editorRoot=option('--editor-root',root);
const flatEditor=editorRoot!==root && existsSync(resolve(editorRoot,'web/cell-editor.mjs'));
const cacheControl=args.includes('--cache-pages')?'public, max-age=60':'no-store';
const withoutPackageMirror=args.includes('--without-package-mirror');
const uploadPlanFile=option('--upload-plan',null),uploads=uploadPlanFile?JSON.parse(await readFile(uploadPlanFile,'utf8')):[];
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const types={'.mjs':'text/javascript','.js':'text/javascript','.wasm':'application/wasm','.html':'text/html; charset=utf-8','.json':'application/json','.css':'text/css','.svg':'image/svg+xml'};
const server=createServer(async(req,res)=>{
  try {
    if(withoutPackageMirror && new URL(req.url,'http://localhost').pathname==='/web/vendor/roc-packages/manifest.json') {
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({schema:1,packages:[]}));return;
    }
    if(packageEndpoint && new URL(req.url,'http://localhost').pathname==='/web/package-config.json') {
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({endpoint:packageEndpoint==='none'?null:packageEndpoint}));return;
    }
    const requested=new URL(req.url,'http://localhost').pathname;
    if(!requested.startsWith(sitePrefix)) {res.writeHead(404);res.end();return;}
    const pathname='/'+requested.slice(sitePrefix.length);
    const relative=decodeURIComponent(pathname==='/'?'/index.html':pathname);
    const signals=relative==='/index.html'||relative.startsWith('/assets/');
    const editorAsset=args.includes('--editor-assets') && ['/web/editor.wasm','/web/studio.wasm'].includes(relative);
    const editorHome=signals && args.includes('--editor-home');
    const modulePath=/^\/web\/(?!vendor\/|assets\/)(?:[\w-]+\/)?([\w-]+\.mjs)$/.exec(relative);
    // Current compiler scenarios import modules from both old and new trees.
    // Redirect so relative imports and worker URLs resolve in the original tree.
    if(flatEditor && modulePath && relative!=='/web/'+modulePath[1]) {
      res.writeHead(302,{Location:sitePrefix+'web/'+modulePath[1]});res.end();return;
    }
    const baseDir=editorHome || editorAsset || relative==='/web/edit.html' || modulePath?editorRoot:root;
    const classicIndex=editorHome && editorRoot!==root && !args.includes('--editor-assets');
    const path=resolve(baseDir,signals && !classicIndex?'site/dist':'','.'+relative);
    if(!path.startsWith(baseDir+sep)) {res.writeHead(403);res.end();return;}
    const bytes=await readFile(path);res.writeHead(200,{'Content-Type':types[extname(path)]??'application/octet-stream','Cache-Control':cacheControl});res.end(bytes);
  } catch {res.writeHead(404);res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base=option('--base-url',`http://127.0.0.1:${server.address().port}${sitePrefix}`);
const chrome=spawn(option('--chrome',process.env.CHROME_PATH??'google-chrome'),['--headless=new','--no-sandbox','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-dev-shm-usage','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:['ignore','ignore','pipe']});
let startupError;chrome.on('error',error=>{startupError=error;});
let stderr='';chrome.stderr.on('data',chunk=>{stderr+=chunk;});
let socket;
try {
  // A cold first launch on a CI runner that has just finished a large build
  // can take well over 15 seconds before DevToolsActivePort appears.
  const started=Date.now();let port;
  while(!port) {
    if(startupError)throw startupError;
    if(chrome.exitCode!=null)throw new Error(`Chrome exited: ${stderr}`);
    try {port=Number((await readFile(resolve(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);} catch {}
    if(Date.now()-started>startupTimeout)throw new Error(`Chrome startup timed out after ${startupTimeout}ms: ${stderr}`);
    if(!port)await sleep(100);
  }
  const pages=await fetch(`http://127.0.0.1:${port}/json/list`).then(r=>r.json());
  const target=pages.find(page=>page.type==='page');
  if(!target)throw new Error('Chrome did not create a browser page');
  socket=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
  let id=0;const pending=new Map(),exceptions=[];
  socket.addEventListener('message',({data})=>{
    const value=JSON.parse(data);
    if(value.id){const item=pending.get(value.id);pending.delete(value.id);value.error?item.reject(new Error(JSON.stringify(value.error))):item.resolve(value.result);}
    else if(value.method==='Runtime.exceptionThrown')exceptions.push(value.params.exceptionDetails.exception?.description??value.params.exceptionDetails.text);
    else if(value.method==='Page.fileChooserOpened' && uploadPlanFile) {
      const files=uploads.shift();
      if(!files) exceptions.push('Unexpected file picker: upload plan exhausted');
      else send('DOM.setFileInputFiles',{backendNodeId:value.params.backendNodeId,files:files.map(path=>resolve(path))}).catch(error=>exceptions.push(error.message));
    }
    else if(value.method==='Runtime.bindingCalled' && value.params.name==='__rocletFilePicker') {
      send('Runtime.evaluate',{expression:`document.querySelector(${JSON.stringify(value.params.payload)}).click()`,userGesture:true}).catch(error=>exceptions.push(error.message));
    }
    else if(networkLog && value.method==='Network.requestWillBeSent')requests.set(value.params.requestId,{url:value.params.request.url,type:value.params.type});
    else if(networkLog && value.method==='Network.loadingFailed')networkFailures.push({...requests.get(value.params.requestId),errorText:value.params.errorText,blockedReason:value.params.blockedReason,corsErrorStatus:value.params.corsErrorStatus});
  });
  const send=(method,params={})=>new Promise((resolve,reject)=>{pending.set(++id,{resolve,reject});socket.send(JSON.stringify({id,method,params}));});
  const evaluate=async expression=>{
    const result=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,timeout});
    if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);
    return result.result?.value;
  };
  await send('Page.enable');await send('Runtime.enable');
  if(uploadPlanFile) {await send('Page.setInterceptFileChooserDialog',{enabled:true});await send('Runtime.addBinding',{name:'__rocletFilePicker'});}
  if(networkLog)await send('Network.enable');
  // Focus emulation keeps the conformance iframe active in headless Chrome.
  // Otherwise programmatic focus can change activeElement without focus events.
  await send('Page.bringToFront');
  await send('Emulation.setFocusEmulationEnabled',{enabled:true});
  const [width,height]=option('--viewport','1280x960').split('x').map(Number);
  await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<680});
  const navigation=await send('Page.navigate',{url:new URL(page,base.endsWith('/')?base:base+'/').href});
  if(navigation.errorText)throw new Error(`Browser navigation failed: ${navigation.errorText}`);
  await sleep(250);
  const scenario=option('--scenario',null);
  const script=option('--script',null);
  if(scenario)console.log(JSON.stringify(await (await import((await import('node:url')).pathToFileURL(resolve(scenario)).href)).default({evaluate,send,base,flatEditor}),null,2));
  else if(script)console.log(JSON.stringify(await evaluate(await readFile(script,'utf8')),null,2));
  else {
    const start=Date.now();let state;
    do {
      state=await evaluate('({result:document.documentElement.dataset.result,status:document.querySelector("#status")?.textContent,log:document.querySelector("#log")?.textContent,summary:document.documentElement.dataset.summary})');
      if(!state?.result)await sleep(200);
    } while(!state?.result && Date.now()-start<timeout);
    console.log(JSON.stringify(state,null,2));
    if(state?.result!=='pass') {
      console.error(JSON.stringify(await evaluate('({url:location.href,ready:document.readyState,body:document.body?.innerText?.slice(0,3000)})'),null,2));
      throw new Error(state?.result==='fail'?'Browser conformance failed':'Browser conformance timed out');
    }
  }
  const screenshot=option('--screenshot',null);
  if(screenshot){const {data}=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:!args.includes('--viewport-screenshot')});await writeFile(screenshot,Buffer.from(data,'base64'));console.log(`Screenshot: ${screenshot}`);}
  if(networkLog)await writeFile(networkLog,JSON.stringify(networkFailures,null,2)+'\n');
  if(exceptions.length)throw new Error(exceptions.join('\n'));
  if(uploads.length)throw new Error(`${uploads.length} file selections from the upload plan were not exercised`);
} finally {
  socket?.close();chrome.kill();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  if(chrome.exitCode==null)await new Promise(resolve=>{
    // Do not keep Node alive for the full timeout after Chrome has exited.
    const finished=()=>{clearTimeout(timer);chrome.off('exit',finished);resolve();};
    const timer=setTimeout(finished,3000);
    chrome.once('exit',finished);
  });
  await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
