import {compilerSlot, disposition} from './compiler-service.mjs';
import {protocol} from './compiler-wire.mjs';
import {session} from './roc.mjs';
import {fileChanges} from './workspace.mjs';
import {sha256} from './offline-cache.mjs';
const compiledModules=new WeakMap();
function prepareCompiler(bytes) {
  let prepared=compiledModules.get(bytes);
  if(!prepared) {
    prepared=Promise.all([WebAssembly.compile(bytes),sha256(bytes)]).then(([module,compilerDigest])=>({module,compilerDigest}));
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
  #id = crypto.randomUUID();
  #epoch = 1;
  #job = 0;
  #revision = 0;
  #parent = 0;
  #build;
  #binding;
  #verified = new WeakMap();
  constructor(bytes, WorkerType = Worker, slot = compilerSlot()) {
    this.bytes = bytes;
    this.WorkerType = WorkerType;
    this.slot = slot;
  }
  get waiting() { return Boolean(this.#state & 2); }

  #step(op, owner) {
    // Each promise has a distinct identity, including on a reused worker.
    const result = session(op, this.#state, Number(owner === this.pending));
    this.#state = result & 7;
    return effects[result >>> 3];
  }
  #drop(error = new DOMException('Superseded', 'AbortError')) {
    clearTimeout(this.budgetTimer);
    this.queued?.reject(error);
    this.queued = null;
  }
  #retire() {
    // Revoke the epoch before calling into the worker. Every cold start
    // rehydrates from the next job, never from an unacknowledged patch.
    this.#epoch++;
    this.#revision = 0;
    this.#parent = 0;
    this.#binding = null;
    this.files = null;
    this.memoryBytes = 0;
    const worker = this.worker;
    this.worker = null;
    worker?.terminate();
  }
  #terminate(error = new DOMException('Stopped', 'AbortError')) {
    this.#drop(error);
    const pending = this.pending;
    this.pending = null;
    this.slot.close(this);
    if (pending) {
      clearTimeout(pending.deadline);
      this.slot.release(pending);
      pending.controller.abort();
      pending.reject(error);
    }
  }
  clearQueued() { if (this.#step(event.clearQueue) === 'drop') this.#drop(); }
  stop() { if (this.#step(event.stop) === 'terminate') this.#terminate(); }
  invalidate() { if (this.#step(event.invalidate) === 'terminate') this.#terminate(); }

  request(request, options = {}) {
    // Snapshot before either queueing or asynchronously compiling the worker.
    const snapshot = structuredClone(request);
    // Preserve immutable Blob identities. Cloning all the surrounding
    // metadata must not turn every edit into a new attachment handle.
    snapshot.files?.forEach((file,i)=>{
      if (file.blob instanceof Blob) file.blob = request.files[i].blob;
    });
    return new Promise((resolve, reject) => {
      if (this.#job >= 0xffffffff) throw new Error('Compiler session exhausted. Reopen the notebook.');
      const job = {request:snapshot, options:{...options}, resolve, reject, id:++this.#job, received:performance.now()};
      const effect = this.#step(options.queue ? event.automatic : event.manual);
      if (effect === 'restart') this.#terminate();
      if (effect !== 'enqueue') return this.#dispatch(job);
      // Supersede an automatic intent that has yet to claim the slot
      // without giving up its place in the fairness queue.
      if (this.pending.options.queue && !this.pending.running && !this.pending.ticket) {
        this.clearQueued();
        this.pending.reject(new DOMException('Superseded', 'AbortError'));
        Object.assign(this.pending,job);
        return;
      }
      this.#drop();
      this.queued = job;
      this.#armBudget();
    });
  }
  #armBudget() {
    clearTimeout(this.budgetTimer);
    if (!this.pending?.running) return;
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

  #dispatch(job) {
    const owner = this.pending = {...job, controller:new AbortController()};
    this.slot.admit(this, owner, switched => this.#start(owner, switched), () => this.#retire());
  }

  #fail(owner, error, lost=true) {
    if (this.#step(event.failed, owner) !== 'reject') return;
    if (!(error instanceof Error || error instanceof DOMException)) error = new Error(String(error));
    if (lost && error.name !== 'AbortError') error.compilerLost = true;
    this.#terminate(error);
  }

  #watch(owner, delay = owner.options.timeout ?? 60000) {
    clearTimeout(owner.deadline);
    owner.deadline = setTimeout(() => {
      this.#fail(owner, new DOMException('Compiler timed out', 'TimeoutError'));
    },delay);
  }

  #start(owner, switched, bundle) {
    const {options, id} = owner;
    const fail = error => this.#fail(owner,error);
    try {
      const notebook = options.notebook ?? this.#id;
      const generation = options.generation ?? 0;
      const target = options.revision ?? id;
      if (![generation,target,this.#epoch].every(n=>Number.isInteger(n) && n>=0 && n<=0xffffffff))
        throw new Error('Invalid compiler generation or revision');
      if (this.#binding && (notebook !== this.#binding.notebook || generation !== this.#binding.generation))
        this.#retire();
      this.#binding = {notebook,generation};
      this.started = performance.now();
      owner.running = true;
      this.#armBudget();
      this.#watch(owner);
      if (!bundle) options.onDispatch?.();
      if (owner.controller.signal.aborted) return;
      const fresh = !this.worker;
      const worker = this.worker ??= new this.WorkerType(new URL('./format-worker.mjs', import.meta.url), {type:'module'});
      const {files,...request} = owner.request;
      const message = {request, bundle};
      if (files || this.files?.size) {
        const changes = fileChanges(this.files ?? new Map(), files ?? []);
        owner.files = changes.next;
        message.workspace = changes.patch;
      } else owner.files = new Map();
      const send = prepared => {
        if (this.#step(event.prepared, owner) !== 'send') return;
        if (fresh) this.#build = prepared.compilerDigest ?? 'inline';
        const ticket = owner.ticket = Object.freeze({
          protocol, session:this.#id, notebook, generation, epoch:this.#epoch, job:id,
          input:id, parent:this.#parent, base:this.#revision, target, build:this.#build,
          ...(bundle ? {resume:owner.choice.token, packageURL:owner.choice.url} : {}),
        });
        worker.onmessage = ({data}) => {
          if (owner !== this.pending || ticket.epoch !== this.#epoch) return;
          const receipt = disposition(ticket, data?.ticket);
          if (receipt === 'stale') return;
          if (receipt !== 'current') return fail(new Error('Invalid compiler receipt'));
          try { this.#receive(data, owner); } catch (error) { fail(error); }
        };
        owner.metrics = {queueMs:this.started-owner.received, switched:+switched, fresh:+fresh};
        worker.postMessage({...message, ...prepared, ticket}, bundle ? [bundle.bytes.buffer] : []);
      };
      worker.onerror = error => { if (worker === this.worker) fail(new Error(error.message)); };
      worker.onmessageerror = () => { if (worker === this.worker) fail(new Error('Unreadable compiler response')); };
      // The worker checks every put. If a *different* Blob claims the
      // digest of a resident file, verify it here before omitting the put.
      const unchecked = files?.filter(file => file.blob instanceof Blob &&
        this.files?.get(file.path) === 'blob:'+file.sha256 && this.#verified.get(file.blob) !== file.sha256);
      if (fresh && globalThis.Worker && worker instanceof globalThis.Worker) {
        prepareCompiler(this.bytes).then(send).catch(fail);
      } else if (unchecked?.length) {
        Promise.all(unchecked.map(async file => {
          if (await sha256(await file.blob.arrayBuffer()) !== file.sha256)
            throw new Error('Attachment hash mismatch');
        })).then(()=>send({})).catch(fail);
      } else send({bytes:fresh ? this.bytes : undefined});
    } catch (error) { fail(error); }
  }

  #receive(data, owner) {
    const op = workerEvent(data);
    if (op === event.choose && owner.prompts?.has(data.packageNeeded.token)) return;
    if (op === event.finished && (!data.result || typeof data.result !== 'object'))
      throw new Error('Invalid compiler result');
    const effect = this.#step(op, owner);
    const {onPackageWaiting, onPackageProgress, loadPackage} = owner.options;
    switch (effect) {
      case 'report': return onPackageProgress?.(data.packageProgress);
      case 'pause':
      case 'resume':
        // Package fetches have their own 45s bound. Leave a watchdog for
        // workers that die without reporting a network failure.
        this.#watch(owner,this.waiting ? 60000 : undefined);
        this.#syncBudget();
        return onPackageWaiting?.(this.waiting, {kind:'download'});
      case 'prompt': {
        const {packageNeeded} = data, {signal} = owner.controller;
        const fail = error => this.#fail(owner, error, false);
        if (!packageNeeded.token || typeof packageNeeded.token !== 'string' || typeof packageNeeded.url !== 'string')
          throw new Error('Invalid package continuation');
        (owner.prompts ??= new Set()).add(packageNeeded.token);
        owner.choice = {token:packageNeeded.token,url:packageNeeded.url};
        clearTimeout(owner.deadline);
        if (!loadPackage) return fail(new Error(`Cannot download Roc package ${packageNeeded.url}: ${packageNeeded.error}`));
        this.#syncBudget();
        // A file chooser must not monopolize the shared slot. The selected
        // bundle can resume this worker or hydrate its replacement.
        owner.running = false;
        if (packageNeeded.discard) this.slot.close(this);
        this.slot.release(owner);
        onPackageWaiting?.(true);
        Promise.resolve().then(() => {
          signal.throwIfAborted();
          return loadPackage({...packageNeeded, signal});
        }).then(bytes => {
          if (signal.aborted) return;
          if (!(bytes instanceof Uint8Array) || !session(24,Math.min(bytes.length,0xffffffff)))
            throw new Error('Invalid or oversized package file');
          const bundle = {from:owner.ticket,url:packageNeeded.url,token:packageNeeded.token,bytes:bytes.slice()};
          this.slot.admit(this,owner,switched=>{
            if (this.#step(event.selected, owner) !== 'submit') return;
            owner.running = true;
            this.#syncBudget();
            this.#watch(owner);
            try { onPackageWaiting?.(false); } catch (error) { return fail(error); }
            if (signal.aborted) return;
            if (!this.worker) return this.#start(owner, switched, bundle);
            try {
              this.worker.postMessage({ticket:owner.ticket,packageBundle:bundle}, [bundle.bytes.buffer]);
            } catch(error) { this.#fail(owner,error); }
          },()=>this.#retire());
        }).catch(fail);
        return;
      }
      case 'reject':
        return this.#terminate(Object.assign(new Error(data.error), {name:data.errorName ?? 'Error',compilerLost:!!data.compilerLost}));
      case 'publish':
      case 'drain':
        clearTimeout(owner.deadline);
        this.pending = null;
        // Drop the dispatch closures (including the immutable request) while
        // idle. A crash between calls retires only this resident.
        const worker = this.worker;
        worker.onmessage = null;
        worker.onerror = worker.onmessageerror = () => {
          if (worker === this.worker && !this.pending) this.slot.close(this);
        };
        this.files = owner.files;
        for (const file of owner.request.files ?? []) {
          if (file.blob instanceof Blob) this.#verified.set(file.blob,file.sha256);
        }
        this.#revision = owner.ticket.target;
        this.#parent = owner.id;
        this.memoryBytes = data.transportMetrics?.memoryBytes ?? 0;
        this.slot.release(owner);
        owner.controller.abort();
        this.lastDuration = performance.now() - this.started;
        owner.resolve({...data.result, workerMs:data.workerMs, ...(data.transportMetrics ? {transportMetrics:{...owner.metrics,...data.transportMetrics}} : {})});
        if (effect === 'drain') this.#drain(false);
    }
  }
  #syncBudget() {
    if (this.waiting) return clearTimeout(this.budgetTimer);
    this.started = performance.now();
    this.#armBudget();
  }
}
