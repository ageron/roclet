import { DocumentSession } from '../../web/compiler/document-session.mjs';
import { benchmark } from '../m4-benchmark.mjs';
let session;
try {
  session=new DocumentSession(await fetch('../artifacts/roclet.wasm').then(r=>r.arrayBuffer()));
  const result=await benchmark(session);
  document.getElementById('log').textContent=JSON.stringify(result,null,2);
  document.getElementById('status').textContent='PASS — all results match the full reference';document.documentElement.dataset.result='pass';
} catch(error){document.getElementById('log').textContent=error.stack??error.message;document.documentElement.dataset.result='fail';}
finally {session?.stop();}
