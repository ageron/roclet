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
const LOAD = 0, EDIT = 1, TRAVEL = 2, TRIMMED = 3, END_GROUP = 4, SAVE = 5, SETTLED = 6;
const DOWNLOAD = 7, KEEP = 8, GUARD = 9, MODE = 10, SHOWN = 11, FORMAT = 12, CONVERTED = 13;
const SCHEDULE = 14, FINISH = 15, AUTO = 16, FIRE = 17, CANCEL_TIMER = 18, RESUME = 19, EVALUATE = 20;
const INSPECT = 21, ABORT = 22, FINISHED = 23, DISPATCHED = 24, RECEIVED = 25, PUBLISHED = 26;
const STOP = 27, DISPOSE = 28;
const NONE = 0, CHECKPOINT = 1, FORWARD = 4, SAVED = 5, FAILED = 6, ALLOW = 7;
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
export function requestFor(state, action, target = state.format) {
  const request = { operation: 'document', action, format: state.format, target, source: state.sourceCurrent ? state.source : '', render: true };
  request.files = projectFiles(state.files).map(file => ({...file, path:`/workspace/${file.path}`}));
  request.files.push(...attachments(state.attachments, state.files).map(file => ({...file, path:`/workspace/${file.path}`})));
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
  constructor(bytes, store, { session = new DocumentSession(bytes), debounce = 550, timeout = 15000, onChange = () => {}, loadPackage, deferScheduling = false } = {}) {
    this.store = store; this.session = session; this.debounce = debounce; this.timeout = timeout; this.onChange = onChange;
    this.loadPackage = loadPackage;
    this.#token = [+deferScheduling];
    this.state = null; this.result = null; this.history = []; this.future = [];
    this.lastChecked = null;
    this.status = 'Ready'; this.saveStatus = 'Not saved yet'; this.saveChain = Promise.resolve();
    this.interactionId=0; this.historySizes=new WeakMap(); this.presentation=null;
  }
  #step(event, ...args) {
    if (!this.#projection && event !== LOAD) this.#load(this.state);
    const [effect, timer, ...token] = cellPlan([DRAFT, ...this.#token, event, ...args]);
    const [generation, revision, saveVersion, auto, source, current, markdown, editing, downloaded, past, saved,
      runId, epoch, active, automatic, baseline, preview] = token;
    this.#token = token;
    if (!preview) this.presentation = null;
    this.#projection = {
      runId, epoch, active: !!active, automatic: !!automatic, baseline: !!baseline,
      guard: {generation, revision, saveVersion}, editing: !!editing, downloaded: !!downloaded, past, saved: !!saved,
      fields: {revision, autoRun: !!auto, mode: source ? 'source' : 'notebook',
        sourceCurrent: !!current, format: markdown ? 'markdown' : 'roc'},
    };
    return {effect, timer};
  }
  #load(record) {
    this.state = record;
    const {timer} = this.#step(LOAD, record.revision, +!!record.autoRun, ...viewOf(record));
    this.#applyTimer(timer);
    this.history = []; this.future = []; this.otherFormat = null;
    this.interaction = null; this.lastPersist = null; this.group = null;
    this.lastChecked = null;
  }
  #commit(timer, reason = 'document') {
    Object.assign(this.state, this.#projection.fields);
    this.#applyTimer(timer);
    this.emit(reason);
    void this.persist();
  }
  get diagnosticsDeferred() { return this.#projection?.editing ?? false; }
  get saveVersion() { return this.#projection?.guard.saveVersion ?? 0; }
  get savedCurrent() { return this.#projection?.saved ?? false; }
  get downloadedCurrent() { return this.#projection?.downloaded ?? false; }
  get needsBundle() { return !!(this.state?.attachments?.length || this.state?.files?.length); }
  captureGuard() {
    if (!this.state) return null;
    if (!this.#projection) this.#load(this.state);
    return {...this.#projection.guard};
  }
  isCurrent(guard) {
    if (!this.state || !guard) return !this.state && !guard;
    return this.#step(GUARD, ...stamp(guard)).effect === ALLOW;
  }
  endGroup() { if (this.state) this.#step(END_GROUP); }
  setInputValue(key, value) {
    const values=inputValues({...this.state.inputValues,[key]:value});
    if(this.state.inputValues?.[key]===value) return;
    this.change(s=>{s.inputValues=values;}, {group:`input:${key}`,source:this.state.sourceCurrent,reason:'input'});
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
  #beginSave() {
    this.#step(SAVE);
    const guard = this.captureGuard();
    const record = clone(this.state);
    record.updatedAt = Date.now();
    const saved = this.saveChain.catch(() => {}).then(() => this.store.save(record));
    this.saveChain = saved;
    const settle = (success, error) => {
      const {effect} = this.#step(SETTLED, ...stamp(guard), +success);
      if (effect === SAVED) {
        this.saveStatus = 'Saved in this browser';
        this.emit('saved');
      } else if (effect === FAILED) {
        this.saveStatus = `Not saved: ${String(error?.message ?? error).replace(/[.!?]+\s*$/, '')}. Download a copy.`;
        this.emit();
      }
      return effect === SAVED;
    };
    const promise = saved.then(() => settle(true), error => settle(false, error));
    this.lastPersist = {id: record.id, revision: guard.revision, promise};
    this.saveStatus = 'Saving in this browser…'; this.emit();
    return {guard, promise};
  }
  persist() { return this.#beginSave().promise; }
  markDownloaded({complete = false} = {}) {
    if (this.state) this.#step(DOWNLOAD, +complete, +!!this.state.attachments?.length, +!!this.state.files?.length);
  }
  async keep() {
    const {guard, promise} = this.#beginSave();
    await promise;
    return this.#step(KEEP, ...stamp(guard)).effect === ALLOW;
  }
  #cancelWorker(soft) {
    if (soft) this.session.clearQueued?.(); else this.session.invalidate();
  }
  cancelPending({soft = false} = {}) {
    if (this.state) this.#applyTimer(this.#step(ABORT).timer);
    this.#cancelWorker(soft);
  }
  #invalidate({soft = false} = {}) {
    this.#cancelWorker(soft);
    this.result = null; this.status = 'Changed · results need updating';
  }
  #checkpoint(snapshot = clone(this.state)) {
    this.history.push(snapshot);
    const sizes = this.history.map(record => {
      if (!this.historySizes.has(record)) this.historySizes.set(record, JSON.stringify(record).length);
      return this.historySizes.get(record);
    });
    const [drop] = cellPlan([TRIM, ...sizes]);
    if (drop) this.history.splice(0, drop);
  }
  change(update, { group = null, source = false, composing = false, reason = 'document', editing = false } = {}) {
    const now = Date.now();
    const elapsed = Math.max(0, Math.min(0xffffffff, now - (this.groupAt ?? now)));
    const {effect, timer} = this.#step(EDIT, +!!group, +(!!group && this.group === group), elapsed,
      +composing, +(reason === 'input'), +editing, +source);
    if (effect === CHECKPOINT) this.#checkpoint();
    this.group = group; this.groupAt = now; this.future = []; this.otherFormat = null;
    this.#invalidate({soft:this.automaticActive});
    update(this.state);
    delete this.state.savedResults;
    this.interaction = {id:++this.interactionId, revision:this.#projection.fields.revision, receivedAt:performance.now()};
    trimAttachmentHistory(this.history, this.state);
    if (this.history.length !== this.#projection.past) this.#step(TRIMMED, this.history.length);
    this.#commit(timer, reason);
  }
  editCell(index, source, composing = false, positions = null) {
    this.change(s => { s.cells[index].source = source; s.cells[index].outputs = []; if (positions) s.cells[index].editorSelection = positions; }, { group: this.state.cells[index].key, composing, editing: true, reason: 'edit' });
  }
  editPreamble(preamble, composing = false, positions = null) {
    this.change(s => { s.preamble = preamble; if (positions) s.headerSelection = positions; }, { group: 'app-header', composing, editing: true, reason: 'edit' });
  }
  editSource(source, composing = false, positions = null) {
    this.change(s => { s.source = source; if (positions) s.editorSelection = positions; }, { group: 'raw', source: true, composing, editing: true, reason: 'edit' });
  }
  setProjectFiles(files) {
    const checked = projectFiles(files);
    attachments(this.state.attachments, checked);
    this.change(s => { s.files = checked; }, { source:this.state.sourceCurrent, reason:'project' });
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
    this.change(s => { s.attachments = checked; }, {source:this.state.sourceCurrent, reason:'attachments'});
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
  async request(request,{queue=false,onDispatch,onPackageWaiting,localFile=this.state?.serverFile}={}) {
    const runId=this.runId;
    const state=this.state;
    if(serverProject && localFile?.project===serverProject.config.root) {
      const files=await serverProject.files({serverFile:localFile});
      if(this.state!==state || this.runId!==runId)throw new DOMException('Notebook changed','AbortError');
      const checked=projectFiles(files),changed=JSON.stringify(state.files)!==JSON.stringify(checked);
      state.files=checked;
      if(changed){this.result=null;void this.persist();}
      request.files=state.files.map(file=>({...file,path:`/workspace/${file.path}`}));
    }
    if (request.reactivity) this.#step(DISPATCHED);
    try {
      return await this.session.request(request,{queue,onDispatch,loadPackage:this.loadPackage,onPackageProgress:details=>{
        if(runId!==this.runId)return;
        this.status=packageProgressText(details);this.emit();
      },onPackageWaiting:(waiting,details)=>{
        onPackageWaiting?.(waiting,details);
        if(runId!==this.runId) return;
        this.status=waiting?(details?.kind==='download'?'Preparing package…':'Waiting for package bundle…'):'Running…';this.emit();
      }});
    } catch(error) {
      if(runId===this.runId && error.name==='AbortError') {this.status='Package loading cancelled · run to retry';this.emit();}
      throw error;
    }
  }
  async check() { return this.run(undefined,{automatic:true,checkOnly:true}); }
  async run(selectedCell, { automatic = false, checkOnly = false } = {}) {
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
    const armTimeout=()=>{timeout=setTimeout(() => { if (runId === this.runId || (this.session instanceof DocumentSession && this.session.pending)) this.stop('Stopped after 15 seconds · automatic execution paused'); }, this.timeout);};
    try {
      const request = this.reactiveRequest(checkOnly?'analyze':'evaluate', selectedCell, !!forceAll);
      this.status = 'Saving before evaluation…'; this.emit();
      await (reuseSave ? this.lastPersist.promise : this.persist());interaction.savedAt=performance.now();
      if (runId !== this.runId) return null;
      this.status = 'Running…'; this.emit();
      if(!(this.session instanceof DocumentSession))armTimeout();
      const result = await this.request(request,{queue:automatic,onDispatch:()=>{interaction.dispatchedAt=performance.now();armTimeout();},onPackageWaiting:waiting=>{clearTimeout(timeout);if(!waiting)armTimeout();}});
      const {effect: disposition} = this.#step(RECEIVED, runId, epoch, generation, revision, +automatic);
      if (disposition !== PUBLISH) {
        if (disposition === PREVIEW) {
          this.presentation={result,revision};this.emit('preview');
        }
        return null;
      }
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
    this.change(s=>{s.cells=candidate.cells;});
  }
  stop(message = 'Stopped · automatic execution paused') {
    const {timer} = this.#step(STOP);
    this.#invalidate(); this.session.stop(); this.status = message;
    this.#commit(timer, 'status');
  }
  setAuto(value) { this.#commit(this.#step(AUTO, +value).timer, 'status'); }
  async inspect(action = 'parse', target = this.state.format, { draft = false, localFile = this.state?.serverFile, record = this.state } = {}) {
    this.#applyTimer(this.#step(INSPECT).timer);
    const revision = this.state.revision, id = this.state.id, token = this.runId;
    this.session.invalidate();
    this.status = 'Preparing document…'; this.emit();
    // Structural edits need spans for the editable cells, not imported source
    // that may still contain markers or saved-output comments.
    try {
      const result = await this.request(action === 'analyze' && !draft ? this.reactiveRequest(action) : requestFor(draft ? {...record, sourceCurrent:false} : record, action, target),{localFile});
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
    const source = +(mode === 'source');
    const {effect} = this.#step(MODE, source);
    if (effect === NONE) return;
    if (effect === RENDER_SOURCE || effect === PARSE_CELLS) {
      const pending = this.inspect(effect === RENDER_SOURCE ? 'view' : 'parse');
      const token = this.runId;
      const result = await pending;
      if (token !== this.runId) throw new DOMException('Document changed', 'AbortError');
      if (effect === RENDER_SOURCE) this.state.source = result.source;
      else {
        if (result.model.diagnostics.some(d => ['generated-conflict', 'handwritten-main'].includes(d.code))) {
          this.result = result; this.status = 'Generated code conflict · resolve it in source view'; this.emit('result'); return;
        }
        this.state.cells = cellsFrom(result, this.state.cells);
        this.result = result;
      }
      this.state.preamble = result.model.preamble;
      this.state.metadata = result.model.metadata;
    }
    this.#commit(this.#step(SHOWN, source).timer);
  }
  async format(format) {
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
    this.#checkpoint(before); this.future = []; this.group = null;
    if (this.history.length !== this.#projection.past) this.#step(TRIMMED, this.history.length);
    this.#commit(timer);
  }
  undo(redo = false, { editing = false } = {}) {
    const snapshot = (redo ? this.future : this.history).at(-1);
    const {effect, timer} = this.#step(TRAVEL, +redo, +editing, ...viewOf(snapshot));
    if (effect === NONE) return;
    const [from, to] = effect === FORWARD ? [this.future, this.history] : [this.history, this.future];
    to.push(clone(this.state));
    this.#invalidate();
    this.state = {...from.pop(), serverFile: this.state.serverFile};
    this.group = null; this.otherFormat = null;
    this.#commit(timer);
  }
  async recoveryCopy() {
    const record = {...clone(this.state), id:key(), title:`${this.state.title.slice(0,100)} (recovery)`, revision:1};
    delete record._storageVersion; delete record.serverFile;
    this.#invalidate(); this.#load(record); this.emit('document'); await this.persist();
  }
  async replace(record, { discard = false } = {}) {
    if (!discard) {
      const {guard, promise} = this.#beginSave();
      await promise;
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
    this.#disposed = true;
    if (this.state) this.#applyTimer(this.#step(DISPOSE).timer);
    this.session.stop();
  }
}
