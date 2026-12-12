// Run from the repository root after zig build test. The same compiled
// adapter, package, editor Wasm and browser driver serve every JS revision.
import {execFile,execFileSync,spawn} from 'node:child_process';
import {copyFile,mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {cpus,platform,release,tmpdir,totalmem} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const sessions = Number(process.argv[2] ?? 5);
const rounds = Number(process.argv[3] ?? 20);
if (![sessions,rounds].every(n=>Number.isInteger(n) && n>=1 && n<=100)) throw Error('Choose 1 to 100 sessions and rounds');
const baselines = ['8476cc56ea48b160e9b98fbcab7f3e1998a81532','ff07f6d55ae4b712e7d80f24b276ad118cb5bf70'];
const modes = [...baselines,'panels','single'];
const git = (...args) => execFileSync('git',args,{maxBuffer:16*1024*1024});
const temp = await mkdtemp(join(tmpdir(),'roclet-compiler-'));
const runs = [];

async function archive(ref) {
  const root = join(temp,ref);
  await mkdir(root);
  execFileSync('tar',['-xf','-','-C',root],{input:git('archive',ref,'--','web/*.mjs')});
  const test = 'web/compiler-service-conformance.mjs';
  await copyFile(test,join(root,test));
}

// Linux PSS shares the cost of mapped pages across processes. Include the
// entire isolated Chrome tree. This is separate from compiler Wasm capacity.
async function browserKiB(driver) {
  const {stdout} = await promisify(execFile)('ps',['-e','-o','pid=,ppid=']);
  const rows = stdout.trim().split('\n').map(row=>row.trim().split(/\s+/).map(Number));
  const tree = new Set([driver]);
  let size;
  do {
    size = tree.size;
    for (const [pid,parent] of rows) if (tree.has(parent)) tree.add(pid);
  } while (tree.size>size);
  tree.delete(driver);
  const sizes = await Promise.all([...tree].map(async pid=>{
    const usage = await readFile('/proc/'+pid+'/smaps_rollup','utf8').catch(()=>'');
    return Number(usage.match(/^Pss:\s+(\d+)/m)?.[1]??0);
  }));
  return sizes.reduce((sum,n)=>sum+n,0);
}

async function run(mode) {
  const legacy = baselines.includes(mode);
  const page = 'web/compiler-service-conformance.html?measure='+rounds+(legacy?'&base=':'&compiler=')+mode;
  const args = ['tools/browser-check.mjs','--page',page,'--timeout','300000'];
  if (legacy) args.push('--editor-root',join(temp,mode));
  const child = spawn(process.execPath,args);
  let output = '', error = '';
  child.stdout.on('data',chunk=>output+=chunk);
  child.stderr.on('data',chunk=>error+=chunk);
  const memory = [];
  let sampling = false;
  const timer = platform()==='linux' && setInterval(async()=>{
    if (sampling) return;
    sampling = true;
    const at = Date.now();
    const pssKiB = await browserKiB(child.pid).catch(()=>null);
    if (pssKiB) memory.push({at,pssKiB});
    sampling = false;
  },250);
  try {
    const code = await new Promise((resolve,reject)=>child.on('close',resolve).on('error',reject));
    if (code) throw Error(output+'\n'+error);
    const summary = JSON.parse(JSON.parse(output).summary);
    if (summary.mode!==mode || summary.samples.length!==2*(rounds+1)) throw Error('Missing samples');
    const closed = memory.filter(m=>m.at>=summary.closedAt+300 && m.at<=summary.closedAt+1000);
    if (memory.length && !closed.length) throw Error('Missing browser sample after closing sessions');
    return {...summary,memory,afterCloseKiB:closed.at(-1)?.pssKiB};
  } finally { clearInterval(timer); }
}

function percentiles(xs) {
  const values = xs.toSorted((a,b)=>a-b);
  const at = p => values[Math.ceil(values.length*p)-1];
  return {n:xs.length,p50:at(.5),p95:at(.95)};
}

try {
  const candidate = git('rev-parse','HEAD').toString().trim();
  const editor = createHash('sha256').update(await readFile('web/editor.wasm')).digest('hex');
  for (const ref of baselines) await archive(ref);
  for (let i=0;i<sessions;i++) {
    for (const mode of i%2 ? modes.toReversed() : modes) {
      console.error('Session',i+1,mode);
      runs.push(await run(mode));
    }
  }
  const summary = modes.map(mode=>{
    const rows = runs.filter(r=>r.mode===mode);
    const warm = rows.flatMap(r=>r.samples.slice(2));
    return {mode,
      coldMs:percentiles(rows.flatMap(r=>r.samples.slice(0,2).map(s=>s.roundTripMs))),
      automaticMs:percentiles(warm.filter(s=>!s.panel).map(s=>s.roundTripMs)),
      manualMs:percentiles(warm.filter(s=>s.panel).map(s=>s.roundTripMs)),
      queueMs:percentiles(warm.map(s=>s.queueMs)),
      packageImportMs:percentiles(rows.map(r=>r.imports[0].ms)),
      packageRestoreMs:percentiles(rows.flatMap(r=>r.imports.slice(1).map(s=>s.ms))),
      peakBrowserKiB:percentiles(rows.filter(r=>r.memory.length).map(r=>Math.max(...r.memory.map(m=>m.pssKiB)))),
      afterCloseKiB:percentiles(rows.filter(r=>r.afterCloseKiB).map(r=>r.afterCloseKiB)),
      mountedBytes:percentiles(rows.map(r=>r.capacity.mounted)),
      retainedBytes:percentiles(rows.map(r=>r.capacity.removed)),
      switches:rows.map(r=>r.switches)};
  });
  if (git('rev-parse','HEAD').toString().trim()!==candidate ||
      createHash('sha256').update(await readFile('web/editor.wasm')).digest('hex')!==editor ||
      !runs.every(r=>r.compiler===runs[0].compiler)) throw Error('Build changed during comparison');
  console.log(JSON.stringify({candidate,editor,
    host:[platform(),release(),cpus()[0].model,totalmem()],
    chrome:execFileSync(process.env.CHROME_PATH??'google-chrome',['--version'],{encoding:'utf8'}).trim(),
    sessions,rounds,summary,runs},null,2));
} finally { await rm(temp,{recursive:true,force:true}); }
