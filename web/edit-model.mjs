import {serverProject} from './server-project.mjs';
import {inputValues, inputModule} from './input-values.mjs';
import { DocumentSession } from './document-session.mjs';
import { renameEdits } from './compiler-tools.mjs';
import { projectFiles, projectPath } from './project-files.mjs';
import { attachments, shareAttachmentBlobs, trimAttachmentHistory } from './attachments.mjs';
import {packageProgressText} from './package-progress.mjs';
import {cells as cellPlan} from './roc.mjs';

// site/Cells.roc decides history, scheduling and publication. Browser
// snapshots stay in this process, even when they contain attachment blobs.
const TRIM = 12, HISTORY = 13, REPLY = 14;
const CHANGE = 0, UNDO = 1, REDO = 2;
const NOTHING = 0, CHECKPOINT = 1, FORWARD = 4;
const HOLD = 0, IMMEDIATE = 2;
const PREVIEW = 1, PUBLISH = 2;
const CLOCK = 15, BEGIN = 16, SAVE = 17, VIEW = 18, SUMMARY = 19;
const SCHEDULE = 0, FINISH = 1, TOGGLE = 2, FIRE = 3;
const CANCEL = 1, LATER = 2, NOW = 3, RUN = 4, CHECK = 5;
const SETTLED = 0, DOWNLOAD = 1, PROTECT = 3;
const MODE = 0, FORMAT = 1, KEEP = 0, RENDER_SOURCE = 2, PARSE_CELLS = 3, RESTORE = 4;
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
// Browser-owned snapshots, persistence and worker lifecycle. Parsing, output
// selection, lowering and encoding are exclusively the shared Roc document core.
export class Notebook {
  constructor(bytes, store, { session = new DocumentSession(bytes), debounce = 550, timeout = 15000, onChange = () => {}, loadPackage, deferScheduling = false } = {}) {
    this.store = store; this.session = session; this.debounce = debounce; this.timeout = timeout; this.onChange = onChange;
    this.loadPackage = loadPackage;
    this.schedulingDeferred = deferScheduling;
    this.state = null; this.result = null; this.history = []; this.future = []; this.views = new Map();
    this.diagnosticsDeferred = false; this.lastChecked = null; this.baselineId = null; this.resetBaseline = false;
    this.runId = 0; this.saveVersion = 0; this.status = 'Ready'; this.saveStatus = 'Not saved yet'; this.saveChain = Promise.resolve();
    this.activeOperation = null; this.interactionId=0; this.historySizes=new WeakMap(); this.contentEpoch=0; this.presentation=null;
  }
  setInputValue(key, value) {
    const values=inputValues({...this.state.inputValues,[key]:value});
    if(this.state.inputValues?.[key]===value) return;
    this.change(s=>{s.inputValues=values;}, {group:`input:${key}`,source:this.state.sourceCurrent,reason:'input'});
  }
  get busy() { return this.activeOperation === this.runId || !!this.session.pending || !!this.session.queued; }
  finishOperation(token) {
    if (this.activeOperation !== token) return;
    this.activeOperation = null;
    this.emit();
  }
  emit(reason = 'status') { this.onChange(reason); }
  // A given record (a new draft, never one already saved) opens as is; without
  // an id, fresh or record the most recent draft is recovered.
  async initialize({id = null, fresh = false, record: given = null} = {}) {
    let record = given;
    if (!given) {
      try { record = id ? await this.store.get(id) : fresh ? null : (await this.store.list()).find(validDraft); }
      catch (error) { this.saveStatus = `Browser storage unavailable: ${error.message}`; }
    }
    if (id && !validDraft(record)) throw new Error('This notebook is unavailable in this browser. Return home to choose another.');
    this.state = record ? clone(record) : fresh ? newDraft() : newDraft('Wall area', true);
    if(this.state.attachments) this.state.attachments=shareAttachmentBlobs(this.state.attachments,[]);
    this.status = record && !given ? 'Recovered draft · results must be recomputed' : 'Ready';
    this.emit('document');
    await this.persist();
    this.schedule();
  }
  async persist() {
    const record = clone(this.state); record.updatedAt = Date.now();
    const revision = record.revision, id = record.id;
    const saveVersion = ++this.saveVersion;
    this.saveStatus = 'Saving in this browser…'; this.emit();
    const saved = this.saveChain.catch(() => {}).then(() => this.store.save(record));
    this.saveChain = saved;
    this.lastPersist={id,revision,promise:saved.then(()=>true,()=>false)};
    const settle = success => cellPlan(SAVE, SETTLED, +(this.state.id === id),
      +(this.state.revision === revision), +(saveVersion === this.saveVersion), +success)[0];
    try {
      await saved;
      if (settle(true)) { this.saveStatus = 'Saved in this browser'; this.emit('saved'); }
      return true;
    } catch (error) {
      if (settle(false)) { this.saveStatus = `Not saved: ${error.message.replace(/[.!?]+\s*$/, '')}. Download a copy.`; this.emit(); }
      return false;
    }
  }
  // A draft that cannot be saved (for example after another tab changed it)
  // is still kept when this exact revision was downloaded.
  markDownloaded({complete=false}={}) {
    // A source download cannot recover attachment bytes if browser saving
    // failed. Only a complete bundle/site can keep that revision safely.
    if (this.state && cellPlan(SAVE, DOWNLOAD, +complete, +!!this.state.attachments?.length, 0, 0)[0] === PROTECT) this.downloaded = { id: this.state.id, revision: this.state.revision };
  }
  get downloadedCurrent() { return !!this.state && this.downloaded?.id === this.state.id && this.downloaded.revision === this.state.revision; }
  async keep() { return await this.persist() || this.downloadedCurrent; }
  cancelPending({soft=false}={}) {
    clearTimeout(this.timer); this.timer = null; this.runId++; this.activeOperation = null;
    if(soft) this.session.clearQueued?.();else this.session.invalidate();
  }
  invalidate({soft=false}={}) {
    if(!soft){this.contentEpoch++;this.presentation=null;}
    this.cancelPending({soft});
    this.result = null; this.status = 'Changed · results need updating';
  }
  checkpoint(snapshot = clone(this.state)) {
    this.history.push(snapshot);
    const sizes = this.history.map(record => {
      if (!this.historySizes.has(record)) this.historySizes.set(record, JSON.stringify(record).length);
      return this.historySizes.get(record);
    });
    const [drop] = cellPlan([TRIM, ...sizes]);
    if (drop) this.history.splice(0, drop);
  }
  change(update, { group = null, source = false, composing = false, reason = 'document' } = {}) {
    const now = Date.now();
    const elapsed = Math.max(0, Math.min(0xffffffff, now - (this.groupAt ?? now)));
    const [action, timer] = cellPlan(HISTORY, this.history.length, this.future.length, CHANGE,
      +(!!group && this.group === group), elapsed, +composing, +(reason === 'input'));
    if (action === CHECKPOINT) this.checkpoint();
    this.group = group; this.groupAt = now; this.future = []; this.views.clear();
    if(reason!=='input'){this.contentEpoch++;this.presentation=null;}
    this.invalidate({soft:this.automaticActive}); update(this.state); delete this.state.savedResults; this.state.revision++; this.state.sourceCurrent = source;
    this.interaction={id:++this.interactionId,revision:this.state.revision,receivedAt:performance.now()};
    trimAttachmentHistory(this.history,this.state);
    this.emit(reason); void this.persist();
    if (timer !== HOLD) this.schedule({immediate:timer === IMMEDIATE});
  }
  editCell(index, source, composing = false, positions = null) {
    this.diagnosticsDeferred = true;
    this.change(s => { s.cells[index].source = source; s.cells[index].outputs = []; if (positions) s.cells[index].editorSelection = positions; }, { group: this.state.cells[index].key, composing, reason: 'edit' });
  }
  editPreamble(preamble, composing = false, positions = null) {
    this.diagnosticsDeferred = true;
    this.change(s => { s.preamble = preamble; if (positions) s.headerSelection = positions; }, { group: 'app-header', composing, reason: 'edit' });
  }
  editSource(source, composing = false, positions = null) {
    this.diagnosticsDeferred = true;
    this.change(s => { s.source = source; if (positions) s.editorSelection = positions; }, { group: 'raw', source: true, composing, reason: 'edit' });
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
  tick(event, option = false) {
    const [timer, diagnostics] = cellPlan(CLOCK, event, +option, +this.schedulingDeferred,
      +!!this.timer, +this.diagnosticsDeferred, +!!this.state?.autoRun);
    if (diagnostics) { this.diagnosticsDeferred = false; this.emit('diagnostics'); }
    switch (timer) {
      case CANCEL: clearTimeout(this.timer); this.timer = null; break;
      case NOW: case LATER:
        clearTimeout(this.timer);
        this.timer = setTimeout(() => { this.timer = null; this.tick(FIRE); }, timer === NOW ? 0 : this.debounce);
        break;
      case RUN: void this.run(undefined, {automatic:true}); break;
      case CHECK: void this.check(); break;
    }
  }
  schedule({immediate = false} = {}) { this.tick(SCHEDULE, immediate); }
  // A notebook without a document (a panel refused one) has nothing to check.
  resumeScheduling() { this.schedulingDeferred = false; if (this.state) this.schedule(); }
  finishEditing({flush = true} = {}) { this.tick(FINISH, flush); }
  reactiveRequest(action, selectedCell, forceAll = false) {
    const request = requestFor(this.state, action);
    request.compact = true;
    // The engine owns the reactive baseline and answers for every root. A
    // different document starts a fresh baseline; forced cells and forceAll
    // are resolved against the new model by the engine.
    request.reactivity = this.resetBaseline || this.baselineId !== this.state.id ? {reset:true} : {};
    request.forceAll = forceAll;
    if (selectedCell != null) request.selectedCell = selectedCell;
    request.isolateErrors = true;
    return request;
  }
  publish(result) {
    this.publishedRevision=this.state.revision;
    this.result = result;
    if (result.graph) this.lastChecked = result;
    return result;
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
    if (request.reactivity) { this.baselineId = this.state.id; this.resetBaseline = false; }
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
    if (!automatic) this.diagnosticsDeferred = false;
    const [soft, forceAll, reuseInteraction, reuseSave] = cellPlan(BEGIN, +automatic, +!!this.automaticActive,
      +(selectedCell != null), +(this.interaction?.revision === this.state.revision),
      +(this.lastPersist?.id === this.state.id && this.lastPersist.revision === this.state.revision));
    this.cancelPending({soft:!!soft}); this.automaticActive=automatic;
    const epoch=this.contentEpoch;
    const interaction = reuseInteraction ? this.interaction : {id:++this.interactionId,revision:this.state.revision,receivedAt:performance.now()};
    const received=interaction.receivedAt;
    const runId = this.runId, revision = this.state.revision, id = this.state.id;
    this.activeOperation = runId;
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
      const [disposition] = cellPlan(REPLY, +(runId === this.runId), +(id === this.state.id),
        +(revision === this.state.revision), +automatic, +(epoch === this.contentEpoch),
        +(revision > (this.publishedRevision ?? 0)), +(revision > (this.presentation?.revision ?? 0)));
      if (disposition !== PUBLISH) {
        if (disposition === PREVIEW) {
          this.presentation={result,revision};this.emit('preview');
        }
        return null;
      }
      this.presentation=null;interaction.workerCompletedAt=performance.now();
      this.publish(result);interaction.publishedAt=performance.now();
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
    const result = await this.inspect('analyze', this.state.format, {draft:true});
    if (result.status !== 'ok') throw new Error('Fix compiler errors before renaming.');
    const edits = renameEdits(result,cell,position,name);
    if (!edits.length) return;
    const candidate = clone(this.state), revision=this.state.revision, id=this.state.id, token=this.runId;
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
    this.contentEpoch++;this.presentation=null;this.invalidate(); this.session.stop(); this.state.autoRun = false; this.status = message; this.emit(); void this.persist();
  }
  setAuto(value) { this.state.autoRun = value; void this.persist(); this.tick(TOGGLE); this.emit(); }
  async inspect(action = 'parse', target = this.state.format, { draft = false, localFile = this.state?.serverFile } = {}) {
    this.automaticActive=false;this.contentEpoch++;this.presentation=null;
    clearTimeout(this.timer); this.timer = null;
    const revision = this.state.revision, id = this.state.id, token = ++this.runId;
    this.activeOperation = token;
    this.session.invalidate();
    this.status = 'Preparing document…'; this.emit();
    // Structural edits need spans for the editable cells, not imported source
    // that may still contain markers or saved-output comments.
    try {
      const result = await this.request(action === 'analyze' && !draft ? this.reactiveRequest(action) : requestFor(draft ? {...this.state, sourceCurrent:false} : this.state, action, target),{localFile});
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
    const [plan] = cellPlan(VIEW, MODE, +(mode === this.state.mode), +(mode === 'source'), +this.state.sourceCurrent);
    if (plan === KEEP) return;
    if (plan === RENDER_SOURCE) {
      const result = await this.inspect('view'); this.state.source = result.source; this.state.sourceCurrent = true;
      this.state.preamble = result.model.preamble; this.state.metadata = result.model.metadata;
    } else if (plan === PARSE_CELLS) {
      const result = await this.inspect();
      if (result.model.diagnostics.some(d => ['generated-conflict', 'handwritten-main'].includes(d.code))) {
        this.result = result; this.status = 'Generated code conflict · resolve it in source view'; this.emit('result'); return;
      }
      this.state.cells = cellsFrom(result, this.state.cells);
      this.state.preamble = result.model.preamble; this.state.metadata = result.model.metadata;
      this.result = result;
    }
    this.state.mode = mode; this.emit('document'); void this.persist();
    if (this.state.autoRun) this.schedule();
  }
  async format(format) {
    const saved = this.views.get(format);
    const [plan] = cellPlan(VIEW, FORMAT, +(format === this.state.format), +!!saved, 0);
    if (plan === KEEP) return;
    const before = clone(this.state);
    this.views.set(this.state.format, clone(before));
    if (plan === RESTORE) {
      this.invalidate(); this.state = { ...clone(saved), revision: before.revision + 1, mode: before.mode, title: before.title, autoRun: before.autoRun, serverFile: before.serverFile };
    } else {
      const result = await this.inspect('view', format);
      if (result.status !== 'ok') { this.result = result; this.status = 'Fix diagnostics before switching format'; this.emit('result'); return; }
      this.invalidate();
      this.state = { ...before, format, source: result.source, sourceCurrent: true, preamble: result.model.preamble, metadata: result.model.metadata, revision: before.revision + 1 };
    }
    this.checkpoint(before); this.future = []; this.group = null;
    this.emit('document'); void this.persist(); if (this.state.autoRun) this.schedule();
  }
  undo(redo = false, { editing = false } = {}) {
    const [action] = cellPlan(HISTORY, this.history.length, this.future.length, redo ? REDO : UNDO, 0, 0, 0, 0);
    if (action === NOTHING) return;
    const [from, to] = action === FORWARD ? [this.future, this.history] : [this.history, this.future];
    if (editing) this.diagnosticsDeferred = true;
    this.contentEpoch++;this.presentation=null;
    const revision = this.state.revision + 1, serverFile = this.state.serverFile; to.push(clone(this.state)); this.invalidate();
    // Saving to another path is not a document edit and must not be undone.
    this.state = { ...from.pop(), revision, serverFile }; this.group = null; this.views.clear();
    this.emit('document'); void this.persist(); this.schedule();
  }
  async recoveryCopy() {
    this.diagnosticsDeferred = false;
    this.invalidate();this.resetBaseline=true;this.publishedRevision=0;this.state={...clone(this.state),id:key(),title:`${this.state.title.slice(0,100)} (recovery)`,revision:1};delete this.state._storageVersion;delete this.state.serverFile;this.history=[];this.future=[];this.views.clear();this.emit("document");await this.persist();
  }
  // Switching away from a draft that cannot be kept is refused with an
  // UnsavedError whose `discard` switches anyway, losing this tab's changes.
  async replace(record, { discard = false } = {}) {
    if (!discard && !await this.keep()) throw unsavedError(`The current draft could not be saved, so the other document was not opened. ${this.saveStatus}`, 'Switch without saving (discards unsaved changes in this tab)', () => this.replace(record, { discard: true }));
    this.diagnosticsDeferred = false;
    this.contentEpoch++;this.presentation=null;this.invalidate(); this.resetBaseline = true; this.publishedRevision=0; this.state = clone(record); this.history = []; this.future = []; this.views.clear(); this.group = null;
    this.emit('document'); await this.persist(); this.schedule();
  }
  async open(source, filename) {
    try { await this.replace(openedDraft(source, filename)); }
    catch (error) {
      if (error.name === 'UnsavedError') { const discard = error.discard; error.discard = async () => { await discard(); await this.mode('notebook'); }; }
      throw error;
    }
    await this.mode('notebook');
  }
  dispose() { this.contentEpoch++;this.presentation=null;clearTimeout(this.timer); this.runId++; this.activeOperation = null; this.session.stop(); }
}
