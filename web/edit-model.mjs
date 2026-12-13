import {copyRecord, project, editBatch, matchesBase, sourceLength} from './document-port.mjs';
import {serverProject} from './server-project.mjs';
import {inputValues, inputModule} from './input-values.mjs';
import { DocumentSession } from './document-session.mjs';
import { renameEdits } from './compiler-tools.mjs';
import { projectFiles, projectPath } from './project-files.mjs';
import { attachments, shareAttachmentBlobs, trimAttachmentHistory } from './attachments.mjs';
import {packageProgressText} from './package-progress.mjs';
import {cells as cellPlan} from './roc.mjs';

// Draft.dispatch is a synchronous Roc reducer. This host owns the snapshot,
// Blob, worker, clock and IndexedDB handles used to fulfil its effects.
const TRIM = 12, BEGIN = 16, SUMMARY = 19, DRAFT = 24;
const PREVIEW = 15, PUBLISH = 16;
const WRITE = 108, VIEW = 109, HISTORY = 112, FORGET = 5;
const EDIT_CELL=1, EDIT_SOURCE=2, EDIT_PREAMBLE=3, SET_INPUT=4, TITLE=5, CELLS=6, SNIPPET=7, REPLACE_SOURCE=8, PROJECT=9, ATTACHMENTS=10;
const reasons=['document','edit','input','project','attachments'];
const LOAD = 0, TRAVEL = 2, TRIMMED = 3, END_GROUP = 4, SAVE = 5, SETTLED = 6;
const DOWNLOAD = 7, KEEP = 8, GUARD = 9, MODE = 10, SHOWN = 11, FORMAT = 12, CONVERTED = 13;
const SCHEDULE = 14, FINISH = 15, AUTO = 16, FIRE = 17, CANCEL_TIMER = 18, RESUME = 19, EVALUATE = 20;
const INSPECT = 21, ABORT = 22, FINISHED = 23, DISPATCHED = 24, RECEIVED = 25, PUBLISHED = 26;
const STOP = 27, DISPOSE = 28;
const NONE = 0, CHECKPOINT = 1, SAVED = 5, FAILED = 6, ALLOW = 7;
const RENDER_SOURCE = 10, PARSE_CELLS = 11, RESTORE = 12, RENDER_CACHED = 17;
const CANCEL = 1, LATER = 2, NOW = 3, RUN = 4, CHECK = 5;

const viewOf = record => [+(record?.mode === 'source'), +!!record?.sourceCurrent, +(record?.format === 'markdown')];
const stamp = ({generation, revision, saveVersion}) => [generation, revision, saveVersion];
const decoder = new TextDecoder();
function resultStatus(result, checkOnly, ms) {
  const state = {ok:1, partial:2, diagnostic:3}[result.status] ?? 0;
  const {values, root_errors} = result.evaluation ?? {};
  const tests = result.evaluation?.tests ?? [];
  const failed = tests.filter(test => !test.passed).length;
  const bytes = cellPlan(SUMMARY, state, +checkOnly, values?.length ?? 0, root_errors?.length ?? 0, tests.length, failed, ms);
  return decoder.decode(Uint8Array.from(bytes));
}

const clone = value => structuredClone(value);
const key = () => crypto.randomUUID();
export const makeCell = (kind = 'code', source = '') => ({ key: key(), kind, source, attributes: '', outputs: [], collapsed: false });
export function newDraft(title = 'Untitled', demo = false) {
  const cells = demo ? [
    makeCell('markdown', '# Wall area\nChange the dimensions below. Both results update, wherever their cells are placed.'),
    makeCell('code', 'area'),
    makeCell('code', 'width = 5\nheight = 3'),
    makeCell('code', 'area = width * height\nout_dimensions = {\n    dbg area\n    area\n}'),
  ] : [makeCell()];
  return { schema: 1, id: key(), title, format: 'roc', preamble: 'app [main!] {}', metadata: '', cells,
    source: '', sourceCurrent: false, inputValues: {}, files: [], attachments: [], mode: 'notebook', revision: 1, autoRun: true, updatedAt: Date.now() };
}
// A new draft with the same content as another: new id, fresh cell keys, so it
// can be open and saved beside the original without sharing anything.
export function independentCopy(record) {
  const copy = clone(record);
  delete copy._storageVersion;
  delete copy.serverFile;
  return { ...copy, id: key(), title: `${(record.title || 'Untitled').slice(0, 113)} (copy)`, cells: copy.cells.map(cell => ({ ...cell, key: key() })), revision: 1, updatedAt: Date.now() };
}
// The draft that opening a Roc or Markdown file creates; it starts in source
// mode until the document engine has split it into cells.
export function openedDraft(source, filename) {
  const record = newDraft(filename.replace(/\.(roc|md)$/i, ''));
  record.source = source; record.sourceCurrent = true; record.format = filename.toLowerCase().endsWith('.md') ? 'markdown' : 'roc'; record.mode = 'source';
  return record;
}
export function validDraft(record) {
  try { projectFiles(record?.files); inputValues(record?.inputValues); attachments(record?.attachments, record?.files); } catch { return false; }
  return record?.schema === 1 && typeof record.id === 'string' && typeof record.title === 'string'
    && ['roc', 'markdown'].includes(record.format) && typeof record.source === 'string'
    && Array.isArray(record.cells) && record.cells.every(c => typeof c.key === 'string' && typeof c.source === 'string' && ['code','markdown','generated'].includes(c.kind));
}
function workspaceFiles(files, blobs) {
  return [...projectFiles(files),...attachments(blobs,files)].map(file=>({...file,path:`/workspace/${file.path}`}));
}
export function requestFor(state, action, target = state.format) {
  const request = { operation: 'document', action, format: state.format, target, source: state.sourceCurrent ? state.source : '', render: true };
  request.files = workspaceFiles(state.files,state.attachments);
  if (state.sourceCurrent) request.context = { preamble: state.preamble, metadata: state.metadata };
  else request.draft = { preamble: state.preamble, metadata: state.metadata, cells: state.cells.map(({ kind, source, attributes, outputs }) => ({ kind, source, attributes, outputs })) };
  if(['evaluate','analyze','check'].includes(action)) request.modules=[inputModule(state.inputValues)];
  return request;
}
export function cellsFrom(result, previous = []) {
  return (result.draft?.cells ?? result.model.cells).map((cell, i) => ({ key: previous[i]?.key ?? key(), kind: cell.kind, source: cell.source,
    attributes: cell.attributes, outputs: cell.outputs, collapsed: previous[i]?.collapsed ?? false }));
}

export function unsavedError(message, discardLabel, discard) {
  return Object.assign(new Error(message), { name: 'UnsavedError', discardLabel, discard });
}
export class Notebook {
  #token;
  #projection;
  #disposed = false;
  #sequence = 0;
  #receipt;
  #pendingInput = false;
  #inputConflict = false;
  #epoch = 0;
  #permissions = [1,0];
  #trust(record,ran=false) {
    this.#permissions=cellPlan(120,+!!record.gist,+!!record.importedBundle,+!!record.savedResults,+ran);
  }
  get manualRunRequired() { return !this.#permissions[0]; }
  get widgetScripts() { return !!this.#permissions[1]; }
  #epochs = new WeakMap();
  #versions = new Map();
  #timeline = [0];
  #handle = 0;
  #deferredSave;
  #writing = false;
  #unsent;
  #resumeAfterComposition = false;
  constructor(bytes, store, { session = new DocumentSession(bytes), debounce = 550, timeout = 15000, onChange = () => {}, loadPackage, deferScheduling = false } = {}) {
    this.store = store; this.session = session; this.debounce = debounce; this.timeout = timeout; this.onChange = onChange;
    this.loadPackage = loadPackage;
    this.#token = [+deferScheduling];
    this.state = null; this.result = null;
    this.lastChecked = null;
    this.status = 'Ready'; this.saveStatus = 'Not saved yet'; this.saveChain = Promise.resolve();
    this.interactionId=0; this.historySizes=new WeakMap(); this.presentation=null;
  }
  #step(event, ...args) {
    if (!this.#projection && event !== LOAD) this.#load(this.state);
    return this.#accept(cellPlan([DRAFT, ...this.#token, event, ...args]));
  }
  #accept([effect, timer, ...token]) {
    const [generation, revision, saveVersion, auto, source, current, markdown, editing, downloaded, past, saved,
      runId, epoch, active, automatic, baseline, preview] = token;
    this.#token = token;
    if (!preview) this.presentation = null;
    this.#projection = {
      runId, epoch, active: !!active, automatic: !!automatic, baseline: !!baseline,
      guard: {generation, revision, saveVersion}, editing: !!editing, downloaded: !!downloaded, past, future:token[18], saved: !!saved,
      fields: {revision, autoRun: !!auto, mode: source ? 'source' : 'notebook',
        sourceCurrent: !!current, format: markdown ? 'markdown' : 'roc'},
    };
    return {effect, timer};
  }
  #load(record) {
    this.#sequence = 0;
    this.#receipt = null;
    this.#epoch++;
    this.#trust(record);
    if(this.manualRunRequired) record.autoRun=false;
    this.state = record;
    const {timer} = this.#step(LOAD, record.revision, +!!record.autoRun, ...viewOf(record));
    this.#applyTimer(timer);
    this.#versions.clear(); this.#timeline = [0]; this.otherFormat = null;
    this.interaction = null; this.lastPersist = null; this.group = null;
    this.lastChecked = null;
  }
  #commit(timer, reason = 'document', defer = false) {
    this.state = Object.assign(copyRecord(this.state), this.#projection.fields);
    this.#applyTimer(timer);
    if (defer) this.#queueSave();
    else this.#beginSave(true, false);
    this.emit(reason);
  }
  get widgetEpoch() { return String(this.#epoch); }
  get canUndo() { return !!this.#projection?.past; }
  get canRedo() { return !!this.#projection?.future; }
  get diagnosticsDeferred() { return this.#projection?.editing ?? false; }
  get saveVersion() { return this.#projection?.guard.saveVersion ?? 0; }
  get savedCurrent() { return !this.#pendingInput && !!this.#projection?.saved; }
  get pendingInput() { return this.#pendingInput; }
  composition(active) {
    if (this.#inputConflict) return;
    this.#pendingInput = active;
    if (active) {
      this.#resumeAfterComposition = !!this.timer;
      this.endGroup();
      this.pauseScheduling();
    } else if (this.#resumeAfterComposition) this.schedule();
    this.emit();
  }
  rejectInput() {
    this.#pendingInput = this.#inputConflict = true;
    this.cancelPending();
    this.emit();
  }
  #requireStable() {
    if (this.#pendingInput) throw new Error(this.#inputConflict
      ? 'Recover the pending text before continuing.'
      : 'Finish composing text before continuing.');
  }
  get downloadedCurrent() { return this.#projection?.downloaded ?? false; }
  get needsBundle() { return !!(this.state?.attachments?.length || this.state?.files?.length); }
  captureGuard() {
    if (!this.state) return null;
    if (!this.#projection) this.#load(this.state);
    return {...this.#projection.guard};
  }
  isCurrent(guard) {
    if (this.#pendingInput) return false;
    if (!this.state || !guard) return !this.state && !guard;
    return this.#step(GUARD, ...stamp(guard)).effect === ALLOW;
  }
  // Dialogs and exports target content. Flushing a deferred save of the
  // same revision must not cancel them. Save and discard receipts still
  // require the complete original stamp through isCurrent.
  isRevision(guard) {
    return this.isCurrent(guard && {...guard, saveVersion:this.saveVersion});
  }
  endGroup() { if (this.state) this.#step(END_GROUP); }
  setInputValue(key, value, delivery) {
    const values=inputValues({...this.state.inputValues,[key]:value});
    return this.#write(SET_INPUT, {inputValues:values}, {delivery,group:`input:${key}`,changed:this.state.inputValues?.[key]!==value});
  }
  get runId() { return this.#projection?.runId ?? 0; }
  get automaticActive() { return this.#projection?.automatic ?? false; }
  get resetBaseline() { return !this.#projection?.baseline; }
  get busy() { return !!this.#projection?.active || !!this.session.pending || !!this.session.queued; }
  finishOperation(token) {
    const {effect, timer} = this.#step(FINISHED, token);
    this.#applyTimer(timer);
    if (effect !== NONE) this.emit();
  }
  emit(reason = 'status') { this.onChange(reason); }
  // A given record (a new draft, never one already saved) opens as is; without
  // an id, fresh or record the most recent draft is recovered.
  async initialize({id = null, fresh = false, record: given = null} = {}) {
    const previous = this.captureGuard();
    let record = given;
    if (!given) {
      try { record = id ? await this.store.get(id) : fresh ? null : (await this.store.list()).find(validDraft); }
      catch (error) { this.saveStatus = `Browser storage unavailable: ${error.message}`; }
    }
    if (id && !validDraft(record)) throw new Error('This notebook is unavailable in this browser. Return home to choose another.');
    if (this.#disposed || !this.isCurrent(previous)) throw new DOMException('Notebook changed', 'AbortError');
    const loaded = record ? clone(record) : fresh ? newDraft() : newDraft('Wall area', true);
    if (this.state) return this.replace(loaded);
    this.#load(loaded);
    if(this.state.attachments) this.state.attachments=shareAttachmentBlobs(this.state.attachments,[]);
    this.status = record && !given ? 'Recovered draft · results must be recomputed' : 'Ready';
    await this.#persistLoaded();
  }
  async #persistLoaded() {
    const operation = this.runId;
    this.emit('document');
    const {guard, promise} = this.#beginSave();
    await promise;
    // Stop, user edits, disposal and newer loads supersede this continuation.
    // A preference-only save retains the document but owns its own timer.
    if (operation !== this.runId) throw new DOMException('Notebook changed', 'AbortError');
    if (this.isCurrent(guard)) this.schedule();
  }
  // Coalesce unsent automatic snapshots. Explicit save/export/switch
  // barriers always force a write. The store issues the CAS ticket after
  // the previous acknowledgement, even if that revision is now stale.
  #queueSave() {
    clearTimeout(this.#deferredSave);
    this.#deferredSave=setTimeout(()=>this.flushEdits(),150);
    this.saveStatus='Saving in this browser…';
  }
  flushEdits() { if (this.#deferredSave) return this.persist(); }
  #beginSave(automatic=false, notify=true) {
    clearTimeout(this.#deferredSave);
    this.#deferredSave=null;
    this.#step(SAVE);
    const guard = this.captureGuard();
    const record = copyRecord(this.state);
    record.updatedAt = Date.now();
    const {promise,resolve}=Promise.withResolvers();
    const pending = {record,guard,resolve};
    if (automatic && this.#unsent?.guard.generation===guard.generation) {
      // No ticket has been prepared for the queued snapshot. Release its
      // waiter without delivering a receipt, then retain only the latest.
      this.#unsent.resolve(false);
      Object.assign(this.#unsent,pending);
    } else {
      this.#unsent = this.#writing && automatic ? pending : null;
      this.#writing = true;
      const saved = this.saveChain.catch(()=>{}).then(()=>{
        if (this.#unsent===pending) this.#unsent=null;
        return this.store.save(pending.record);
      });
      this.saveChain=saved;
      const settle=(success,error)=>{
        if (this.saveChain===saved) this.#writing=false;
        pending.resolve(this.#settleSave(pending.guard,success,error));
      };
      saved.then(()=>settle(true),error=>settle(false,error));
    }
    this.lastPersist = {id: record.id, revision: guard.revision, promise};
    this.saveStatus = 'Saving in this browser…';
    if (notify) this.emit();
    return {guard, promise};
  }
  #settleSave(guard,success,error) {
    const {effect} = this.#step(SETTLED, ...stamp(guard), +success);
    if (effect === SAVED) {
      this.saveStatus = 'Saved in this browser';
      this.emit('saved');
    } else if (effect === FAILED) {
      this.saveStatus = `Not saved: ${String(error?.message ?? error).replace(/[.!?]+\s*$/, '')}. Download a copy.`;
      this.emit();
    }
    return effect === SAVED;
  }
  persist() { return this.#beginSave().promise; }
  markDownloaded({complete = false} = {}) {
    if (this.state) this.#step(DOWNLOAD, +complete, +!!this.state.attachments?.length, +!!this.state.files?.length);
  }
  async keep() {
    this.#requireStable();
    const {guard, promise} = this.#beginSave();
    await promise;
    return !this.#pendingInput && !this.#disposed && this.#step(KEEP, ...stamp(guard)).effect === ALLOW;
  }
  #cancelWorker(soft) {
    // Superseding a chooser must revoke its pending file read. A finished
    // computation may still supply a provisional preview.
    if (soft && !this.session.waiting) this.session.clearQueued?.(); else this.session.invalidate();
  }
  cancelPending({soft = false} = {}) {
    if (this.state) this.#applyTimer(this.#step(ABORT).timer);
    this.#cancelWorker(soft);
  }
  #invalidate({soft = false} = {}) {
    this.#cancelWorker(soft);
    this.result = null; this.status = 'Changed · results need updating';
  }
  // The only ordered representation is Document.revise's opaque timeline.
  // The map owns browser handles, including the shared attachment Blobs.
  get history() { return this.#timeline.slice(1,1+this.#timeline[0]).reverse().map(id=>this.#versions.get(id)); }
  get future() { return this.#timeline.slice(1+this.#timeline[0]).reverse().map(id=>this.#versions.get(id)); }
  #revise(action, snapshot=this.state, drop=0) {
    if (action!==FORGET) {
      this.#epochs.set(snapshot,this.#epoch);
      do { this.#handle = (this.#handle+1)>>>0 || 1; } while(this.#versions.has(this.#handle));
      this.#versions.set(this.#handle,snapshot);
    }
    const [selected,...timeline]=cellPlan([HISTORY,action,action===FORGET ? drop : this.#handle,...this.#timeline]);
    const restored=this.#versions.get(selected);
    this.#timeline=timeline;
    const live=new Set(timeline.slice(1));
    for (const id of this.#versions.keys()) if (!live.has(id)) this.#versions.delete(id);
    return restored;
  }
  #checkpoint(snapshot = this.state) {
    this.#revise(CHECKPOINT,snapshot);
    const sizes = this.history.map(record => {
      if (!this.historySizes.has(record)) {
        // Text is immutable. A conservative upper bound on JSON escaping
        // avoids materializing lazy trees whenever an undo group closes.
        const metadata = copyRecord(record);
        let units = sourceLength(record,'source') + sourceLength(record,'preamble');
        delete metadata.source;
        delete metadata.preamble;
        metadata.cells = record.cells.map(cell=>{
          units += sourceLength(cell,'source');
          const copy = copyRecord(cell);
          delete copy.source;
          return copy;
        });
        this.historySizes.set(record, Math.min(0xffffffff,
          JSON.stringify(metadata).length + 6*units + 16*(metadata.cells.length+2)));
      }
      return this.historySizes.get(record);
    });
    const [drop] = cellPlan([TRIM, ...sizes]);
    if (drop) this.#revise(FORGET,null,drop);
  }
  // This call is synchronous. There is no second queue of unacknowledged
  // keystrokes. A retry carries the original generation/base/sequence tuple.
  #write(op, payload, {index=0, group=null, composing=false, changed=true, batch, delivery}={}) {
    if (this.#disposed) throw new DOMException('Notebook closed','AbortError');
    this.#requireStable();
    const {generation,revision,sequence,cellKey}=delivery ?? this.delivery(index);
    const cell = this.state.cells[index];
    const text = payload.source ?? payload.preamble;
    const field = op===EDIT_PREAMBLE ? 'preamble' : 'source';
    const target = op===EDIT_CELL ? cell : this.state;
    const retry = sequence===this.#sequence;
    const prior = this.#receipt;
    if (![generation,revision,sequence].every(n=>Number.isInteger(n) && n>0 && n<=0xffffffff)
        || (op===EDIT_CELL && (!cell || cellKey!==cell.key))
        || (!retry && text?.base && !matchesBase(target,field,text.base)))
      throw new Error('Notebook changed or edit rejected. The original text was preserved.');
    if (retry && (!prior || prior.op!==op || prior.index!==index || prior.group!==group
        || prior.text!==text || prior.positions!==JSON.stringify(payload.editorSelection ?? payload.headerSelection)
        || prior.input!==JSON.stringify(payload.inputValues)))
      throw new Error('Edit sequence reused with different content.');
    const now=Date.now();
    const elapsed=Math.max(0,Math.min(0xffffffff,now-(this.groupAt ?? now)));
    const response=cellPlan([WRITE,this.#sequence,generation,revision,sequence,op,index,this.state.cells.length,
      +(group===this.group),elapsed,+composing,+changed,...this.#token,...(batch ?? [])]);
    const [status,seq,renew,reason]=response;
    if (status===2) return {sequence:seq,revision:renew,duplicate:true};
    if (status===3) return;
    if (status!==1 || seq!==sequence) throw new Error('Notebook changed or edit rejected. The original text was preserved.');
    const next=project(this.state,response.slice(28),payload);
    const {effect,timer}=this.#accept(response.slice(4,28));
    this.#sequence=seq;
    this.#receipt={op,index,group,text,positions:JSON.stringify(payload.editorSelection ?? payload.headerSelection),
      input:JSON.stringify(payload.inputValues)};
    if (effect===CHECKPOINT) this.#checkpoint();
    if (renew) this.#epoch++;
    this.group=group; this.groupAt=now; this.otherFormat=null;
    this.#invalidate({soft:this.automaticActive});
    this.state=next;
    delete this.state.savedResults;
    this.interaction={id:++this.interactionId,revision:this.#projection.fields.revision,receivedAt:performance.now()};
    if (op===ATTACHMENTS) {
      const retained=this.history;
      trimAttachmentHistory(retained,this.state);
      const drop=this.#timeline[0]-retained.length;
      if (drop) this.#revise(FORGET,null,drop);
    }
    if (this.#timeline[0]!==this.#projection.past) this.#step(TRIMMED,this.#timeline[0]);
    this.#commit(timer,reasons[reason],!!payload.source?.read || !!payload.preamble?.read);
    return {sequence:seq,revision:this.state.revision,duplicate:false};
  }
  delivery(index=0) { return {...this.captureGuard(),cellKey:this.state.cells[index]?.key,sequence:this.#sequence+1}; }
  editCell(index, source, composing=false, positions=null, delivery) {
    const cell=this.state.cells[index];
    const batch=editBatch(cell,'source',source,positions);
    return this.#write(EDIT_CELL,{source,...(positions && {editorSelection:positions})},
      {index,group:cell.key,composing,batch,delivery});
  }
  editPreamble(preamble, composing=false, positions=null, delivery) {
    const batch=editBatch(this.state,'preamble',preamble,positions);
    return this.#write(EDIT_PREAMBLE,{preamble,...(positions && {headerSelection:positions})},{group:'app-header',composing,batch,delivery});
  }
  editSource(source, composing=false, positions=null, delivery) {
    const batch=editBatch(this.state,'source',source,positions);
    return this.#write(EDIT_SOURCE,{source,...(positions && {editorSelection:positions})},{group:'raw',composing,batch,delivery});
  }
  setTitle(title) { this.#write(TITLE,{title},{group:'title'}); }
  replaceCells(cells, preamble) {
    if (preamble===undefined) this.#write(CELLS,{cells});
    else this.#write(SNIPPET,{cells,preamble});
  }
  replaceMatches(sources) {
    if (this.state.mode==='source') return this.#write(REPLACE_SOURCE,{source:sources.get(null)});
    this.replaceCells(this.state.cells.map(cell=>{
      if (!sources.has(cell.key) || cell.source===sources.get(cell.key)) return cell;
      const {editorSelection,...rest}=cell;
      return {...rest,source:sources.get(cell.key),outputs:[]};
    }));
  }
  #view(payload,...facts) {
    const slots=cellPlan([VIEW,...facts]);
    if (slots.length) this.state=project(this.state,slots,payload);
  }
  selectCell(index,editorSelection) { this.#view({editorSelection},1,index,this.state.cells.length); this.endGroup(); }
  selectSource(editorSelection) { this.#view({editorSelection},2); this.endGroup(); }
  selectHeader(headerSelection) { this.#view({headerSelection},3); this.endGroup(); }
  expandHeader(headerExpanded) { this.#view({headerExpanded},4); void this.persist(); }
  collapse(targets,collapsed) {
    this.#view({cells:this.state.cells.map(c=>targets.has(c.key)?{...c,collapsed}:c)},5);
    void this.persist();
  }
  bindServer(serverFile) { this.#view({serverFile},6); }
  hydrate(parsed) {
    this.#view({cells:cellsFrom(parsed,this.state.cells),preamble:parsed.model.preamble,metadata:parsed.model.metadata},
      7,+this.state.sourceCurrent,+(this.state.mode==='source'));
  }
  setProjectFiles(files) {
    const checked = projectFiles(files);
    attachments(this.state.attachments, checked);
    this.#write(PROJECT,{files:checked});
  }
  setProjectFile(path, source) {
    projectPath(path);
    const files = (this.state.files ?? []).filter(file => file.path !== path);
    this.setProjectFiles([...files, {path,source}]);
  }
  removeProjectFile(path) {
    this.setProjectFiles((this.state.files ?? []).filter(file => file.path !== path));
  }
  setAttachments(files) {
    const checked = shareAttachmentBlobs(attachments(files, this.state.files),[this.state,...this.history,...this.future]);
    this.#write(ATTACHMENTS,{attachments:checked});
  }
  removeAttachment(path) {
    this.setAttachments((this.state.attachments ?? []).filter(file => file.path !== path));
  }
  #applyTimer(timer) {
    switch (timer) {
      case CANCEL: clearTimeout(this.timer); this.timer = null; break;
      case NOW: case LATER:
        clearTimeout(this.timer);
        this.timer = setTimeout(() => { this.timer = null; this.#applyTimer(this.#step(FIRE).timer); }, timer === NOW ? 0 : this.debounce);
        break;
      case RUN: void this.run(undefined, {automatic:true}); break;
      case CHECK: void this.check(); break;
    }
  }
  pauseScheduling() { if (this.state) this.#applyTimer(this.#step(CANCEL_TIMER).timer); }
  schedule({immediate = false} = {}) { this.#applyTimer(this.#step(SCHEDULE, +immediate).timer); }
  resumeScheduling() {
    if (this.state) this.#applyTimer(this.#step(RESUME).timer);
    else this.#token = [0];
  }
  finishEditing({flush = true} = {}) {
    if (!this.state) return;
    const editing = this.diagnosticsDeferred;
    const {timer} = this.#step(FINISH, +flush);
    if (editing) this.emit('diagnostics');
    this.#applyTimer(timer);
  }
  reactiveRequest(action, selectedCell, forceAll = false) {
    const request = requestFor(this.state, action);
    request.compact = true;
    // The engine owns the reactive baseline and answers for every root. A
    // different document starts a fresh baseline; forced cells and forceAll
    // are resolved against the new model by the engine.
    request.reactivity = this.resetBaseline ? {reset:true} : {};
    request.forceAll = forceAll;
    if (selectedCell != null) request.selectedCell = selectedCell;
    request.isolateErrors = true;
    return request;
  }
  publish(result) {
    this.#step(PUBLISHED);
    this.#showResult(result);
  }
  #showResult(result) {
    this.result = result;
    if (result.graph) this.lastChecked = result;
  }
  async request(request,{queue=false,onDispatch,onPackageWaiting,localFile=this.state?.serverFile,evaluating=false}={}) {
    const runId=this.runId;
    const state=this.state;
    let inspectedFiles;
    if(serverProject && localFile?.project===serverProject.config.root) {
      const files=await serverProject.files({serverFile:localFile});
      if(this.state?.id!==state.id || this.runId!==runId)throw new DOMException('Notebook changed','AbortError');
      const checked=projectFiles(files),changed=JSON.stringify(state.files)!==JSON.stringify(checked);
      if(changed && evaluating){
        this.setProjectFiles(checked);
        throw Object.assign(new DOMException('Project changed','AbortError'),{projectRevision:this.state.revision});
      }
      // Inspecting an export (including Save as) or parsing a recovery
      // draft must not edit the live notebook or cancel its own operation.
      // Capture the directory once, including the exact files for bundling.
      if (!evaluating) {
        inspectedFiles=checked;
        request.files=workspaceFiles(checked,state.attachments);
        if(changed && localFile.path===state.serverFile?.path) {
          this.result=this.lastChecked=null;
          this.#epoch++;
          this.emit('result');
        }
      }
    }
    if (request.reactivity) this.#step(DISPATCHED);
    try {
      const answer=await this.session.request(request,{queue,onDispatch,timeout:this.timeout,notebook:state?.id,generation:this.#projection?.guard.generation,revision:state?.revision,loadPackage:this.loadPackage && (details=>{
        if (runId!==this.runId) throw new DOMException('Superseded package request','AbortError');
        return this.loadPackage(details);
      }),onPackageProgress:details=>{
        if(runId!==this.runId)return;
        this.status=packageProgressText(details);this.emit();
      },onPackageWaiting:(waiting,details)=>{
        onPackageWaiting?.(waiting,details);
        if(runId!==this.runId) return;
        this.status=waiting?(details?.kind==='download'?'Preparing package…':'Waiting for package bundle…'):'Running…';this.emit();
      }});
      return inspectedFiles ? {...answer,inspectedFiles} : answer;
    } catch(error) {
      if(runId===this.runId && error.compilerLost && error.name!=='AbortError') this.stop(error.name==='TimeoutError'?`Stopped after ${this.timeout/1000} seconds · automatic execution paused`:'Compiler stopped · automatic execution paused. Run again to rebuild.');
      if(runId===this.runId && error.name==='AbortError') {this.status='Package loading cancelled · run to retry';this.emit();}
      throw error;
    }
  }
  async check() { return this.run(undefined,{automatic:true,checkOnly:true}); }
  async run(selectedCell, { automatic = false, checkOnly = false, capturedProject = false } = {}) {
    if (this.#pendingInput) return null;
    if(!this.#projection) this.#load(this.state);
    if(automatic && this.manualRunRequired) return null;
    void this.flushEdits();
    const [soft, forceAll, reuseInteraction, reuseSave] = cellPlan(BEGIN, +automatic, +!!this.automaticActive,
      +(selectedCell != null), +(this.interaction?.revision === this.state.revision),
      +(this.lastPersist?.id === this.state.id && this.lastPersist.revision === this.state.revision));
    this.#applyTimer(this.#step(EVALUATE, +automatic).timer);
    this.#cancelWorker(!!soft);
    const {epoch, guard: {generation}} = this.#projection;
    const interaction = reuseInteraction ? this.interaction : {id:++this.interactionId,revision:this.state.revision,receivedAt:performance.now()};
    const received=interaction.receivedAt;
    const runId = this.runId, revision = this.state.revision, id = this.state.id;
    let timeout;
    // Real DocumentSessions own per-job deadlines, including slot and
    // package waits. A superseded run cannot time out its successor.
    const armTimeout=()=>{
      if (!(this.session instanceof DocumentSession)) timeout=setTimeout(() => {
        if (runId === this.runId) this.stop(`Stopped after ${this.timeout/1000} seconds · automatic execution paused`);
      },this.timeout);
    };
    try {
      const request = this.reactiveRequest(checkOnly?'analyze':'evaluate', selectedCell, !!forceAll);
      this.status = 'Saving before evaluation…'; this.emit();
      await (reuseSave ? this.lastPersist.promise : this.persist());interaction.savedAt=performance.now();
      if (runId !== this.runId) return null;
      this.status = 'Running…'; this.emit();
      armTimeout();
      const result = await this.request(request,{queue:automatic,evaluating:true,localFile:capturedProject ? null : this.state.serverFile,onDispatch:()=>{interaction.dispatchedAt=performance.now();},onPackageWaiting:waiting=>{clearTimeout(timeout);if(!waiting)armTimeout();}});
      const {effect: disposition} = this.#step(RECEIVED, runId, epoch, generation, revision, +automatic);
      if (disposition !== PUBLISH) {
        if (disposition === PREVIEW) {
          this.presentation={result,revision};this.emit('preview');
        }
        return null;
      }
      // Only a current manual evaluation can enable authored scripts.
      if(!automatic && !checkOnly && ['ok','partial'].includes(result.status)) this.#trust(this.state,true);
      interaction.workerCompletedAt=performance.now();
      this.#showResult(result);interaction.publishedAt=performance.now();
      this.status='Updating output…';this.emit('result');
      const presentation=await this.presentationReady?.();
      Object.assign(interaction,presentation??{drawnAt:performance.now()});result.interaction=interaction;
      if(runId===this.runId && revision===this.state.revision && id===this.state.id){
        this.status = resultStatus(result, checkOnly, Math.round(interaction.drawnAt - received)); this.emit();
      }
      return result;
    } catch (error) {
      // A server read that changed the project did not dispatch. Reuse that
      // immutable capture, replace the scheduled check and preserve Run intent.
      if (!capturedProject && error.projectRevision === this.state.revision &&
          generation === this.#projection.guard.generation && !this.#disposed && !this.busy)
        return this.run(selectedCell,{automatic,checkOnly,capturedProject:true});
      if (runId === this.runId && error.name !== 'AbortError') { this.result = null; this.status = `Run failed: ${error.message}`; this.emit('result'); }
      return null;
    } finally { clearTimeout(timeout); this.finishOperation(runId); }
  }
  async rename(cell, position, name) {
    const pending = this.inspect('analyze', this.state.format, {draft:true});
    const token = this.runId;
    const result = await pending;
    if (token !== this.runId) throw new DOMException('Document changed', 'AbortError');
    if (result.status !== 'ok') throw new Error('Fix compiler errors before renaming.');
    const edits = renameEdits(result,cell,position,name);
    if (!edits.length) return;
    const candidate = clone(this.state), revision=this.state.revision, id=this.state.id;
    // Edits are in descending source order. Assemble each cell once.
    for (const [index, group] of Map.groupBy(edits, edit => edit.cell)) {
      const c = candidate.cells[index], slices = [];
      let offset = 0;
      for (const edit of group.reverse()) {
        slices.push(c.source.slice(offset, edit.from), edit.insert);
        offset = edit.to;
      }
      slices.push(c.source.slice(offset));
      c.source = slices.join('');
      c.outputs = [];
    }
    candidate.sourceCurrent=false;
    const checked = await this.request(requestFor(candidate,'analyze'));
    if (token!==this.runId || revision!==this.state.revision || id!==this.state.id) throw new DOMException('Document changed','AbortError');
    if (checked.status!=='ok') throw new Error('The renamed document does not type-check. No changes were applied.');
    const original=edits.find(e=>e.cell===cell && e.from<=position && position<=e.to);
    const oldName=result.model.cells[cell].source.slice(original.from,original.to);
    const counts = new Map();
    for (const definition of result.graph.definitions) {
      const key = definition.name === oldName ? name : definition.name;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const {name:key} of checked.graph.definitions) counts.set(key, (counts.get(key) ?? 0) - 1);
    if ([...counts.values()].some(count => count !== 0)) throw new Error('The rename would change other bindings (for example, an annotation). No changes were applied.');
    this.replaceCells(candidate.cells);
  }
  stop(message = 'Stopped · automatic execution paused') {
    const {timer} = this.#step(STOP);
    this.#epoch++;
    this.#trust(this.state);
    this.#invalidate(); this.session.stop(); this.status = message;
    this.#commit(timer, 'status');
  }
  setAuto(value) {
    if(value && this.manualRunRequired) return;
    this.#commit(this.#step(AUTO, +value).timer, 'status');
  }
  async inspect(action = 'parse', target = this.state.format, { draft = false, localFile = this.state?.serverFile, record = this.state } = {}) {
    this.#requireStable();
    void this.flushEdits();
    this.#applyTimer(this.#step(INSPECT).timer);
    const revision = this.state.revision, id = this.state.id, token = this.runId;
    this.session.invalidate();
    this.status = 'Preparing document…'; this.emit();
    // Structural edits need spans for the editable cells, not imported source
    // that may still contain markers or saved-output comments.
    try {
      const result = await this.request(action === 'analyze' && !draft ? this.reactiveRequest(action) : requestFor(draft ? {...record, sourceCurrent:false} : record, action, target),{localFile});
      this.#requireStable();
      if (token !== this.runId || revision !== this.state.revision || id !== this.state.id) throw new DOMException('Document changed', 'AbortError');
      if (!result.model) throw new Error(result.failure ?? 'The document engine could not read this draft.');
      this.status = result.status === 'ok' ? (this.result?.evaluation?.status === 'ok' && Array.isArray(this.result.evaluation.values) ? 'Current' : 'Ready') : 'Needs attention'; this.emit();
      return result;
    } catch (error) {
      if (token === this.runId && error.name !== 'AbortError') { this.status = `Preparation failed: ${error.message}`; this.emit(); }
      throw error;
    } finally { this.finishOperation(token); }
  }
  async mode(mode) {
    this.#requireStable();
    const source = +(mode === 'source');
    const {effect} = this.#step(MODE, source);
    if (effect === NONE) return;
    if (effect === RENDER_SOURCE || effect === PARSE_CELLS) {
      const pending = this.inspect(effect === RENDER_SOURCE ? 'view' : 'parse');
      const token = this.runId;
      const result = await pending;
      if (token !== this.runId) throw new DOMException('Document changed', 'AbortError');
      if (effect === RENDER_SOURCE) this.state = {...this.state, source:result.source};
      else {
        if (result.model.diagnostics.some(d => ['generated-conflict', 'handwritten-main'].includes(d.code))) {
          this.result = result; this.status = 'Generated code conflict · resolve it in source view'; this.emit('result'); return;
        }
        this.state = {...this.state,cells:cellsFrom(result, this.state.cells)};
        this.result = result;
      }
      this.state = {...this.state, preamble:result.model.preamble, metadata:result.model.metadata};
    }
    this.#commit(this.#step(SHOWN, source).timer);
  }
  async format(format) {
    this.#requireStable();
    const markdown = +(format === 'markdown');
    const {effect} = this.#step(FORMAT, markdown);
    if (effect === NONE) return;
    let converted;
    if (effect === RESTORE) converted = this.otherFormat;
    else {
      const cached = effect === RENDER_CACHED ? this.otherFormat : null;
      const pending = this.inspect('view', format, {record: cached ?? this.state});
      const token = this.runId;
      const result = await pending;
      if (token !== this.runId) throw new DOMException('Document changed', 'AbortError');
      if (result.status !== 'ok') {
        this.result = result; this.status = 'Fix diagnostics before switching format'; this.emit('result'); return;
      }
      converted = {source: result.source, sourceCurrent: true, preamble: result.model.preamble, metadata: result.model.metadata, cells: cached?.cells};
    }
    // Snapshot at completion. A preference change during conversion belongs
    // to the live notebook and must also survive undo and format restoration.
    const before = clone(this.state);
    const {timer} = this.#step(CONVERTED, +converted.sourceCurrent, markdown);
    this.#invalidate();
    this.otherFormat = before;
    this.state = {...this.state, source: converted.source, preamble: converted.preamble, metadata: converted.metadata,
      cells: converted.cells ? clone(converted.cells) : this.state.cells};
    this.#checkpoint(before); this.#epoch++; this.group = null;
    if (this.history.length !== this.#projection.past) this.#step(TRIMMED, this.history.length);
    this.#commit(timer);
  }
  undo(redo = false, { editing = false } = {}) {
    this.#requireStable();
    const snapshot = this.#versions.get(this.#timeline[redo ? 1+this.#timeline[0] : 1]);
    const {effect, timer} = this.#step(TRAVEL, +redo, +editing, ...viewOf(snapshot));
    if (effect === NONE) return;
    const restored = this.#revise(effect);
    if (restored!==snapshot) throw new Error('History receipt does not match the requested version.');
    if (this.#epochs.get(snapshot)!==this.#epoch) this.#epoch++;
    this.#invalidate();
    this.state = Object.assign(copyRecord(restored), {serverFile:this.state.serverFile});
    this.group = null; this.otherFormat = null;
    this.#commit(timer);
  }
  async recoveryCopy() {
    this.#requireStable();
    const record = {...clone(this.state), id:key(), title:`${this.state.title.slice(0,100)} (recovery)`, revision:1};
    delete record._storageVersion; delete record.serverFile;
    this.#invalidate(); this.#load(record); this.emit('document'); await this.persist();
  }
  async replace(record, { discard = false } = {}) {
    this.#requireStable();
    if (!discard) {
      const {guard, promise} = this.#beginSave();
      await promise;
      this.#requireStable();
      if (this.#disposed) throw new DOMException('Notebook closed','AbortError');
      // The decision and switch happen in one turn, with no intervening await.
      const {effect} = this.#step(KEEP, ...stamp(guard));
      if (effect === NONE) throw new Error('The notebook changed while saving. Try opening the other document again.');
      if (effect !== ALLOW) throw unsavedError(
        `The current draft could not be saved, so the other document was not opened. ${this.saveStatus}`,
        'Switch without saving (discards unsaved changes in this tab)',
        async () => {
          if (!this.isCurrent(guard)) throw new Error('The notebook changed. Try opening the other document again.');
          await this.replace(record, {discard:true});
        });
    }
    this.#invalidate();
    this.#load(clone(record));
    await this.#persistLoaded();
  }
  async open(source, filename) {
    try { await this.replace(openedDraft(source, filename)); }
    catch (error) {
      if (error.name === 'UnsavedError') { const discard = error.discard; error.discard = async () => { await discard(); await this.mode('notebook'); }; }
      throw error;
    }
    await this.mode('notebook');
  }
  dispose() {
    void this.flushEdits();
    this.#disposed = true;
    if (this.state) this.#applyTimer(this.#step(DISPOSE).timer);
    this.session.stop();
  }
}
