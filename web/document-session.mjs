import {session} from './roc.mjs';
import {fileChanges} from './workspace.mjs';
const compiledModules=new WeakMap();
function prepareCompiler(bytes) {
  let prepared=compiledModules.get(bytes);
  if(!prepared) {
    prepared=Promise.all([WebAssembly.compile(bytes),crypto.subtle.digest('SHA-256',bytes)]).then(([module,hash])=>({module,compilerDigest:[...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('')}));
    compiledModules.set(bytes,prepared);
  }
  return prepared;
}
// Owns editing views and the worker, never caches user evaluation results.
export class DocumentDraft {
  constructor(source, format = 'roc') { this.open(source, format); }
  open(source, format) {
    this.source = source;
    this.format = format;
    this.context = null;
    this.views = new Map([[format, { source, context: null }]]);
  }
  edit(source) {
    this.source = source;
    this.views = new Map([[this.format, { source, context: this.context }]]);
  }
  request(action, target = this.format) {
    return { operation: 'document', action, format: this.format, target, source: this.source,
      ...(this.format === 'markdown' && this.context ? { context: this.context } : {}) };
  }
  restore(format) {
    const view = this.views.get(format);
    if (!view) return false;
    this.format = format;
    this.source = view.source;
    this.context = view.context;
    return true;
  }
  converted(format, result) {
    if (result.status !== 'ok') return false;
    this.format = format;
    this.source = result.source;
    this.context = { preamble: result.model.preamble, metadata: result.model.metadata };
    this.views.set(format, { source: this.source, context: this.context });
    return true;
  }
}

// Wire names correspond to Session.event_for and Session.effect_code.
const event = {
  automatic:0, manual:1, stop:2, invalidate:3, clearQueue:4, expired:5,
  download:6, downloaded:7, choose:8, selected:9, finished:10, failed:11,
  progress:12, prepared:13, delay:20,
};
const effects = [
  'ignore','dispatch','restart','enqueue','terminate','drop','preempt','pause',
  'resume','prompt','submit','publish','drain','reject','report','send',
];
const micros = ms => Math.min(0xffffffff, Math.max(0, Math.round(ms * 1000)));

function workerEvent(data) {
  if (data.packageProgress) return event.progress;
  if (typeof data.packageDownloading === 'boolean') return data.packageDownloading ? event.download : event.downloaded;
  if (data.packageNeeded) return event.choose;
  return data.error ? event.failed : event.finished;
}

// Roc owns the scheduling state. The host resolves each promise once and
// keeps the worker, callbacks and owned snapshots out of WASM memory.
export class DocumentSession {
  #state = 0;
  constructor(bytes, WorkerType = Worker) { this.bytes = bytes; this.WorkerType = WorkerType; }
  get waiting() { return Boolean(this.#state & 2); }

  #step(op, owner) {
    // Each promise has a distinct identity, including on a reused worker.
    const result = session(op, this.#state, Number(owner === this.pending));
    this.#state = result & 7;
    return effects[result >>> 3];
  }
  #drop() {
    clearTimeout(this.budgetTimer);
    this.queued?.reject(new DOMException('Superseded', 'AbortError'));
    this.queued = null;
  }
  #terminate(error = new DOMException('Stopped', 'AbortError')) {
    this.#drop();
    this.worker?.terminate();
    this.worker = null;
    this.files = null;
    const pending = this.pending;
    this.pending = null;
    pending?.controller.abort();
    pending?.reject(error);
  }
  clearQueued() { if (this.#step(event.clearQueue) === 'drop') this.#drop(); }
  stop() { if (this.#step(event.stop) === 'terminate') this.#terminate(); }
  invalidate() { if (this.#step(event.invalidate) === 'terminate') this.#terminate(); }

  request(request, options = {}) {
    // Snapshot before either queueing or asynchronously compiling the worker.
    const snapshot = structuredClone(request);
    return new Promise((resolve, reject) => {
      const job = {request:snapshot, options, resolve, reject};
      const effect = this.#step(options.queue ? event.automatic : event.manual);
      if (effect === 'restart') this.#terminate();
      if (effect !== 'enqueue') return this.#dispatch(job);
      this.#drop();
      this.queued = job;
      this.#armBudget();
    });
  }
  #armBudget() {
    clearTimeout(this.budgetTimer);
    const delay = session(event.delay, this.#state, micros(this.lastDuration ?? Infinity), micros(performance.now() - this.started));
    if (!delay) return;
    const owner = this.pending;
    this.budgetTimer = setTimeout(() => {
      if (this.#step(event.expired, owner) === 'preempt') this.#drain(true);
    }, (delay - 1) / 1000);
  }
  #drain(preempt) {
    clearTimeout(this.budgetTimer);
    const next = this.queued;
    this.queued = null;
    if (preempt) this.#terminate();
    this.#dispatch(next);
  }

  #dispatch({request, options, resolve, reject}) {
    this.started = performance.now();
    const owner = this.pending = {controller:new AbortController(), options, resolve, reject};
    const fail = error => {
      if (this.#step(event.failed, owner) === 'reject') this.#terminate(error);
    };
    try {
      options.onDispatch?.();
      if (owner.controller.signal.aborted) return;
      const fresh = !this.worker;
      const worker = this.worker ??= new this.WorkerType(new URL('./format-worker.mjs', import.meta.url), {type:'module'});
      const message = {request};
      if (request.files || this.files?.size) {
        const changes = fileChanges(this.files ?? new Map(), request.files ?? []);
        this.files = changes.next;
        message.workspace = changes.patch;
        delete request.files;
      }
      worker.onmessage = ({data}) => this.#receive(data, owner, fail);
      worker.onerror = error => fail(new Error(error.message));
      if (fresh && this.WorkerType === globalThis.Worker) {
        // Structured cloning a compiled Module shares browser-managed code.
        prepareCompiler(this.bytes).then(prepared => {
          if (this.#step(event.prepared, owner) === 'send') worker.postMessage({...message, ...prepared});
        }).catch(fail);
      } else worker.postMessage({...message, bytes:fresh ? this.bytes : undefined});
    } catch (error) { fail(error); }
  }

  #receive(data, owner, fail) {
    const effect = this.#step(workerEvent(data), owner);
    const {onPackageWaiting, onPackageProgress, loadPackage} = owner.options;
    switch (effect) {
      case 'report': return onPackageProgress?.(data.packageProgress);
      case 'pause':
      case 'resume':
        this.#syncBudget();
        return onPackageWaiting?.(this.waiting, {kind:'download'});
      case 'prompt': {
        const {packageNeeded} = data, {signal} = owner.controller;
        if (!loadPackage) return fail(new Error(`Cannot download Roc package ${packageNeeded.url}: ${packageNeeded.error}`));
        this.#syncBudget();
        onPackageWaiting?.(true);
        Promise.resolve().then(() => loadPackage({...packageNeeded, signal})).then(bytes => {
          if (this.#step(event.selected, owner) !== 'submit') return;
          this.#syncBudget();
          onPackageWaiting?.(false);
          if (!signal.aborted) this.worker.postMessage({packageBundle:{bytes}}, [bytes.buffer]);
        }).catch(fail);
        return;
      }
      case 'reject':
        return this.#terminate(Object.assign(new Error(data.error), {name:data.errorName ?? 'Error'}));
      case 'publish':
      case 'drain':
        this.pending = null;
        owner.controller.abort();
        this.lastDuration = performance.now() - this.started;
        owner.resolve({...data.result, workerMs:data.workerMs, ...(data.transportMetrics ? {transportMetrics:data.transportMetrics} : {})});
        if (effect === 'drain') this.#drain(false);
    }
  }
  #syncBudget() {
    if (this.waiting) return clearTimeout(this.budgetTimer);
    this.started = performance.now();
    this.#armBudget();
  }
}
