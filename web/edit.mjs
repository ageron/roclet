import {mountRocEngineApp} from './signals.mjs';
import toolbarPorts, {publishToolbar, toolbarActions} from './toolbar-ports.mjs';
import {files as policy, canExport, extensionFor, diskChange} from './roc.mjs';
import {gistShareUrl, loadGist} from './gist.mjs';
import {serverProject,serverProjectReady} from './server-project.mjs';
import { localFiles } from './local-files.mjs';
import { AttachmentDialog } from './attachment-dialog.mjs';
import { SnippetDialog } from './snippet-dialog.mjs';
import { bundleLimit } from './attachments.mjs';
import { confirmOfflineBoot, prepareOffline, offlineStatus, storageStatus } from './offline.mjs';
import { captureExport, exportBundle, importBundle, exportReport, exportSite, download, downloadName } from './sharing.mjs';
import { validDraft, independentCopy } from './edit-model.mjs';
import { editorFor } from './cell-editor.mjs';
import { CompilerHighlighter } from './roc-highlighting.mjs';
import { DraftStore } from './edit-store.mjs';
import { PackagePrompts } from './package-dialog.mjs';
import { NotebookPanel, closeMenus, showHelp } from './notebook-panel.mjs';
import { Workbench, clonePanel, examples, exampleTitle, parseLayout, openDecision, engineDetailsKey, readPreference, writePreference } from './workbench.mjs';
const $ = id => document.getElementById(id);
function resetGistLink(prefix) {
  const link = $(prefix + '-link');
  link.hidden = true;
  link.value = '';
  $(prefix + '-status').textContent = '';
}
async function copyGistLink(prefix, reference, filename) {
  resetGistLink(prefix);
  const link = $(prefix + '-link'), status = $(prefix + '-status');
  try { link.value = gistShareUrl(reference, filename); }
  catch (error) { status.textContent = error.message; return; }
  link.hidden = false;
  try {
    await navigator.clipboard.writeText(link.value);
    if (!link.hidden) status.textContent = 'Roclet link copied.';
  } catch {
    if (link.hidden) return;
    link.select();
    status.textContent = 'Copy the selected link manually.';
  }
}
let compilerManifest, libraryToken = 0, bench;
const storage = (() => { try { return globalThis.localStorage; } catch { return null; } })();
const preferences = { engineDetails: readPreference(storage, engineDetailsKey) };
// Header commands act on the active panel.
const active = () => bench.active;
export const workbench = () => bench;
const ready = () => bench && !bench.disposed && !bench.holdScheduling && document.documentElement.dataset.startup === 'ready';
// The Recent notebooks dialog lists drafts for the panel active when it was
// opened. Opening goes through the workbench, so a draft already open in the
// other panel is refused there with Go to it and an independent copy.
async function refreshLibrary() {
  if (!$('recent-dialog').open) return;
  const token = ++libraryToken, target = active(), slot = bench.slotOf(target), list = $('recent-list');
  const check = bench.guard(target);
  try {
    const records = (await target.store.list()).filter(validDraft);
    if (token !== libraryToken) return;
    list.replaceChildren();
    $('recent-status').textContent = records.length ? 'Notebooks saved in this browser.' : 'No recent notebooks.';
    const dates = new Intl.DateTimeFormat(undefined, {dateStyle:'medium',timeStyle:'short'}), ids = bench.ids();
    const otherSlot = slot === 'left' ? 'right' : 'left';
    for (const record of records) {
      const {action} = openDecision(ids, slot, record.id);
      const current = action === 'noop', elsewhere = action === 'refuse', title = record.title || 'Untitled';
      const entry = document.createElement('button');
      entry.className = 'recent-entry'; entry.dataset.notebookId = record.id; entry.setAttribute('aria-label', `Open notebook: ${title}`);
      entry.onclick = async () => {
        try {
          list.inert = true;
          if (!current && !elsewhere) {
            $('recent-status').textContent = 'Opening notebook…';
            if (!validDraft(await target.store.get(record.id))) throw new Error('This notebook is no longer available in this browser.');
          }
          if (!$('recent-dialog').open || token !== libraryToken) return;
          check();
          $('recent-dialog').close();
          if (!current) await target.perform(() => bench.open(slot, { id: record.id }));
          if (!elsewhere) target.focusSelection();
        } catch (error) { $('recent-status').textContent = error.message; }
        finally { list.inert = false; }
      };
      if (current) entry.setAttribute('aria-current', 'true');
      const description = document.createElement('span'), name = document.createElement('strong'), modified = document.createElement('small');
      name.textContent = title;
      const modifiedAt = new Date(record.updatedAt);
      modified.textContent = Number.isFinite(modifiedAt.getTime()) ? dates.format(modifiedAt) : 'Saved in this browser';
      description.append(name, modified); entry.append(description);
      if (current || elsewhere) { const label = document.createElement('small'); label.textContent = current ? 'Current' : `Open in the ${otherSlot} panel`; entry.append(label); }
      const row = document.createElement('div'), remove = document.createElement('button');
      row.className = 'recent-row'; remove.className = 'remove-recent'; remove.type = 'button'; remove.textContent = '×';
      remove.title = 'Remove from recent notebooks'; remove.setAttribute('aria-label', `Remove ${title} from recent notebooks`);
      remove.onclick = async () => {
        const index = [...list.children].indexOf(row);
        remove.disabled = true;
        try {
          if (!ready() || !$('recent-dialog').open || token !== libraryToken) return;
          check();
          await target.store.removeFromRecents(record.id);
          await refreshLibrary();
          if ($('recent-dialog').open) (list.children[Math.min(index, list.children.length - 1)]?.querySelector('.remove-recent') ?? $('recent-dialog').querySelector('[data-close]')).focus();
        } catch {
          remove.disabled = false; $('recent-status').textContent = 'Could not remove this notebook from recent history. Please try again.';
        }
      };
      row.append(entry, remove); list.append(row);
    }
  } catch {
    if (token !== libraryToken) return;
    list.replaceChildren(); $('recent-status').textContent = 'Recent notebooks are unavailable in this browser.';
  }
}
let changingFormat = false;
function reflectHeader(reason) {
  publishToolbar(bench, { engineDetails: preferences.engineDetails, serverProject, changingFormat });
  if (!active().notebook.result) $('generated').textContent = '';
  if (reason === 'saved' || reason === 'activate') void refreshLibrary();
}

function studioPorts() {
  toolbarActions.activate = slot => {
    bench.activate(bench.panel(slot));
    $(slot + '-tab').focus();
  };
  toolbarActions.unavailable = () => {
    closeMenus();
    active().notice('Choose a notebook for this panel first, or close it.');
  };
  const onLayout = workspace => publishToolbar(workspace, {engineDetails:preferences.engineDetails,serverProject,changingFormat});
  return {onLayout,ports:toolbarPorts};
}
async function openSideDialog() {
  closeMenus();
  const target = active(), check = bench.guard(target);
  const choices = $('side-choices'), open = new Set(Object.values(bench.ids()).filter(Boolean));
  choices.replaceChildren();
  const choice = (label, request) => {
    const node = document.createElement('button'); node.textContent = label;
    node.onclick = () => target.perform(async () => {
      $('side-dialog').close();
      check();
      if (!bench.right) await bench.open('right', request());
    });
    return node;
  };
  const group = (heading, items) => { if (!items.length) return; const title = document.createElement('h3'); title.textContent = heading; choices.append(title, ...items); };
  let records = [];
  try { records = (await bench.left.store.list()).filter(record => validDraft(record) && !open.has(record.id)).slice(0, 8); } catch { /* Storage problems are reported by the save status. */ }
  check();
  if (bench.right || $('side-dialog').open) return;
  group('Recent notebooks', records.map(record => choice(record.title || 'Untitled', () => ({ id: record.id }))));
  group('New', [choice('New notebook', () => ({ fresh: true }))]);
  group('Examples', [...examples.keys()].map(name => choice(exampleTitle(name), () => ({ example: name }))));
  if (target.notebook.state) group('This notebook', [choice('Independent copy of this notebook', () => ({ record: independentCopy(target.notebook.state) }))]);
  $('side-dialog').showModal();
}
// A source file protects only the revision it was exported from.
async function downloadCopy(target) {
  const {notebook} = target;
  const guard = notebook.captureGuard(), result = await notebook.inspect('export');
  if (!notebook.isRevision(guard)) throw new Error('The notebook changed during export. Download again to keep the latest changes.');
  if (!canExport(notebook.state.format, result.status)) throw new Error('Fix the errors before downloading runnable Roc, or switch to Markdown to save unfinished source.');
  download(new Blob([result.source], {type:'text/plain;charset=utf-8'}), downloadName(notebook.state.title) + extensionFor(notebook.state.format));
  notebook.markDownloaded();
  target.notice(notebook.needsBundle
    ? 'Only the notebook source was downloaded. Use Export & share → Roclet bundle to keep project files and attachments.'
    : 'Download requested for a separate copy. The original file is not updated.');
}
// The recovery action must include everything needed to reopen this draft.
async function downloadRecovery(target) {
  const {notebook} = target;
  if (!notebook.needsBundle) return downloadCopy(target);
  const guard = notebook.captureGuard();
  const capture = await captureExport(notebook, compilerManifest);
  const bundle = await exportBundle(capture);
  if (notebook.isRevision(guard)) {
    download(bundle, downloadName(capture.document.title) + '.roclet.zip');
    notebook.markDownloaded({complete:true});
    target.notice('Roclet bundle requested with project files and attachments. Check your download before closing.');
  } else {
    target.notice('The notebook changed while preparing the bundle. Download again to keep the latest changes.');
  }
}
async function saveFile(target,as=false) {
  if(!serverProject && !window.showSaveFilePicker)return downloadCopy(target);
  const state=target.notebook.state,extension=extensionFor(state.format);
  const name=await localFiles.save(target.notebook,()=>serverProject ? serverProject.pick({save:true,name:`${downloadName(state.title)}${extension}`}) : window.showSaveFilePicker({
    suggestedName:`${downloadName(state.title)}${extension}`,
    types:[{description:extension==='.roc'?'Roc notebook':'Markdown notebook',accept:{'text/plain':[extension]}}],
  }),{as});
  target.render('saved');target.notice(`Saved to ${name}. Browser autosave remains available for recovery.`);
}
async function openLocal(target,handle) {
  if(handle.serverPath) {
    const check=bench.guard(target);
    const records=await target.notebook.store.list().catch(()=>[]);
    check();
    const recovery=records.find(r=>r.serverFile?.project===handle.projectRoot && r.serverFile.path===handle.serverPath && r.revision!==r.serverFile.revision);
    if(recovery) {
      if (openDecision(bench.ids(), bench.slotOf(target), recovery.id).action === 'refuse') throw new Error('This file is already open in the other panel.');
      await target.notebook.replace(recovery);await target.notebook.mode('notebook');
      target.notice('Recovered unsaved edits for this file. Save writes to disk; external changes are checked before saving.');
      return;
    }
  }
  await localFiles.open(target.notebook,handle);
}
function closePanel(slot) {
  if (!ready()) return;
  const right = bench.right, target = bench.panel(slot);
  if (!right) return;
  if (slot === 'left' && right.notebook.canUndo && !confirm(`Close “${bench.left.title}”? “${right.title}” moves to the left and its undo history is lost.`)) return;
  void target.perform(() => bench.close(slot));
}
function bind() {
  const snippetDialog=new SnippetDialog();
  toolbarActions['insert-code']=()=>active().insertCell('code');
  toolbarActions['insert-markdown']=()=>active().insertCell('markdown');
  toolbarActions.theme = value => dispatchEvent(new CustomEvent('roclet-set-theme', {detail:value}));
  toolbarActions['insert-category']=category=>{const target=active();void target.perform(()=>snippetDialog.open(target,category));};
  $('workbench').addEventListener('insert-snippet',event=>{
    const target=bench.panels.find(panel=>panel.root===event.target);
    if(target)void target.perform(()=>snippetDialog.open(target,'all',event.detail.position));
  });
  const attachmentDialog=new AttachmentDialog();
  toolbarActions['attachments']=()=>{closeMenus();void active().perform(()=>attachmentDialog.open(active()));};
  const perform = work => active().perform(work);
  const notebook = () => active().notebook;
  toolbarActions['notebook-view'] = () => active().setMode('notebook');
  toolbarActions['source-view'] = () => active().setMode('source');
  // Format choices are disabled while a conversion runs; the model keeps the
  // original format and source when diagnostics prevent it.
  toolbarActions.format = format => {
    const target = active();
    changingFormat = true;
    reflectHeader('format');
    void target.perform(async () => {
      try { await target.notebook.format(format); }
      finally {
        changingFormat = false;
        target.render('document'); reflectHeader('document');
      }
    });
  };
  toolbarActions['undo'] = () => active().undo(false); toolbarActions['redo'] = () => active().undo(true);
  toolbarActions['recovery-copy']=()=>perform(()=>notebook().recoveryCopy());
  toolbarActions['new'] = () => perform(async () => { const target = active(); await bench.load(target, { fresh: true }); bench.writeUrl(); target.editSelection(); });
  toolbarActions['rich-example'] = () => {
    const target = active();
    return target.perform(() => bench.load(target, {example:'rich-outputs'}));
  };
  toolbarActions['open-gist'] = () => {
    const target = active(), button = $('gist-submit'), dialog = $('gist-dialog');
    const check = bench.guard(target);
    closeMenus(); resetGistLink('gist'); button.disabled = false;
    dialog.showModal();
    $('gist-form').onsubmit = async event => {
      event.preventDefault();
      if (!ready() || button.disabled || !dialog.open) return;
      const submission = $('gist-form').onsubmit;
      const pending = () => dialog.open && $('gist-form').onsubmit === submission;
      button.disabled = true; $('gist-status').textContent = 'Loading Gist…';
      try {
        check();
        const record = await loadGist($('gist-url').value, {filename:$('gist-file').value.trim() || undefined});
        if (!pending()) return;
        check();
        await target.notebook.replace(record);
        await target.notebook.mode('notebook');
        if (pending()) dialog.close();
        bench.writeUrl();
        target.notice('Opened a copy of the Gist. Press Run to compute results. Copy the original link from File → Export & share.');
      } catch (error) { if (pending()) $('gist-status').textContent = error.message; }
      finally { if (pending()) button.disabled = false; }
    };
  };
  $('gist-form').oninput = () => resetGistLink('gist');
  $('gist-copy').onclick = () => copyGistLink('gist', $('gist-url').value, $('gist-file').value.trim());
  toolbarActions['recent'] = () => {
    closeMenus(); $('recent-list').replaceChildren(); $('recent-status').textContent = 'Loading notebooks…';
    $('recent-dialog').showModal(); void refreshLibrary();
  };
  $('recent-dialog').onclose = () => {
    const focused = document.activeElement;
    if (focused === document.body || focused === $('recent') || $('recent-dialog').contains(focused)) $('document-menu').querySelector('summary').focus({preventScroll:true});
  };
  toolbarActions['open-local']=()=>{const target=active(),check=bench.guard(target);return target.perform(async()=>{
    const [handle]=serverProject ? [await serverProject.pick()] : await window.showOpenFilePicker({multiple:false,types:[{description:'Roclet notebook',accept:{'text/plain':['.roc','.md']}}]});
    for(const panel of [bench.left,bench.right].filter(Boolean)) {
      const attached=panel.notebook.state && localFiles.get(panel.notebook.state);
      if(panel!==target && attached && await handle.isSameEntry(attached.handle))throw new Error('This file is already open in the other panel.');
    }
    check();
    await openLocal(target,handle);target.render('saved');closeMenus();target.focusSelection();
    target.notice('Editing a local file. Use Save to write changes back; browser autosave keeps a recovery copy.');
  });};
  toolbarActions['save']=()=>{const target=active();return target.perform(()=>saveFile(target));};
  toolbarActions['save-as']=()=>{const target=active();return target.perform(()=>saveFile(target,true));};
  // The native picker can stay open while the active slot changes.
  let importing;
  $('open').onclick = () => {
    const target = active();
    if (!ready() || !target.notebook.state || target.notebook.pendingInput) return false;
    importing = {target, check:bench.guard(target)};
  };
  $('open').oncancel = () => { importing = null; };
  $('open').onchange = () => {
    const file = $('open').files[0], target = importing?.target ?? active();
    const check = importing?.check ?? bench.guard(target);
    importing = null; $('open').value = '';
    if (!ready() || !file || !target.notebook.state || target.notebook.pendingInput) return;
    return target.perform(async () => {
      if (file.name.toLowerCase().endsWith('.zip')) {
        if (file.size > bundleLimit) throw new Error('Roclet bundles are limited to 40 MiB.');
        const {record} = await importBundle(await file.arrayBuffer(), compilerManifest);
        check();
        await target.notebook.replace(record);
        target.notice('Imported an independent copy. Saved results are unverified; press Run to recompute.');
      } else {
        if (file.size > 256 * 1024) throw new Error('This prototype supports Roclet notebooks up to 256 KiB.');
        const source = await file.text();
        check();
        await target.notebook.open(source, file.name);
      }
      closeMenus();
      if (target === active()) target.focusSelection();
    });
  };
  toolbarActions['preview'] = () => perform(async () => {
    const target = active(), check = bench.guard(target);
    const result = await target.notebook.inspect('export', 'roc');
    check();
    if (target !== active()) return;
    $('generated').textContent = result.source;
    closeMenus();
    $('generated-dialog').showModal();
  });
  // Dialogs are shared by the page and bound to the panel active when opened.
  const showProjectFile = (target, path) => {
    const files=target.notebook.state.files ?? [], select=$('project-select'); select.replaceChildren();
    const create=document.createElement('option'); create.value=''; create.textContent='New file'; select.append(create);
    for (const file of files) {const option=document.createElement('option');option.value=file.path;option.textContent=file.path;select.append(option);}
    const file=files.find(file=>file.path===path);select.value=file?.path ?? '';
    $('project-path').value=file?.path ?? ''; $('project-source').value=file?.source ?? '';
    $('project-remove').disabled=!file; $('project-status').textContent=`${files.length} project files saved with this notebook.`;
  };
  toolbarActions['project-files']=()=>{
    const target=active(), project=target.notebook, generation=project.captureGuard().generation;
    const current=()=>$('project-dialog').open && project.captureGuard()?.generation===generation;
    closeMenus();
    if(serverProject && project.state.serverFile?.project===serverProject.config.root) {
      target.notice('Local modules are read from disk before each run. Edit them with your text editor; no import is needed.');return;
    }
    $('project-select').onchange=()=>showProjectFile(target,$('project-select').value);
    const upload=$('project-upload').onchange=()=>target.perform(async()=>{
      const check=bench.guard(target), additions=[];
      for(const file of $('project-upload').files) {if(file.size>16*1024*1024) throw new Error('Project sources exceed the 16 MiB limit.'); additions.push({path:file.webkitRelativePath || file.name,source:await file.text()});}
      if (!current() || $('project-upload').onchange!==upload) return;
      check();
      const paths=new Set(additions.map(file=>file.path));
      project.setProjectFiles([...(project.state.files ?? []).filter(file=>!paths.has(file.path)),...additions]);
      $('project-upload').value='';showProjectFile(target,additions[0]?.path);
    });
    $('project-save').onclick=()=>target.perform(()=>{
      if (!current()) return;
      const old=$('project-select').value,path=$('project-path').value,source=$('project-source').value;
      const files=(project.state.files ?? []).filter(file=>file.path!==old && file.path!==path);
      project.setProjectFiles([...files,{path,source}]);showProjectFile(target,path);$('project-status').textContent='File saved. Imports update with the next run.';
    });
    $('project-remove').onclick=()=>{if (!current()) return;project.removeProjectFile($('project-select').value);showProjectFile(target);};
    showProjectFile(target,project.state.files?.[0]?.path);$('project-dialog').showModal();
  };
  toolbarActions['download'] = () => { const target = active(); return target.perform(() => downloadCopy(target)); };
  toolbarActions['share']=()=>{
    const gist = active().notebook.state.gist;
    resetGistLink('share-gist');
    $('share-gist').hidden = !gist;
    if (gist) {
      const version = policy.gistVersion(gist.reference);
      $('share-gist-description').textContent = `Anyone with the link can open ${version} in Roclet. To share your local edits, download a bundle below.`;
      $('share-gist-copy').onclick = () => copyGistLink('share-gist', gist.reference, gist.filename);
    }
    const target=active(), check=bench.guard(target);
    closeMenus();$('share-dialog').showModal();$('share-results').checked=!!target.notebook.result?.evaluation?.values?.length;$('share-debug').checked=false;$('share-type').dispatchEvent(new Event('change'));
    $('export-share').onclick=()=>target.perform(async()=>{
      check();
      const button=$('export-share');button.disabled=true;$('share-status').textContent='Preparing export…';
      try {const type=$('share-type').value,capture=await captureExport(target.notebook,compilerManifest,{results:$('share-results').checked,debug:$('share-debug').checked});
        const blob=type==='report'?await exportReport(capture,{source:$('share-source').checked}):type==='site'?await exportSite(capture,{source:$('share-source').checked}):await exportBundle(capture);
        check();
        download(blob,`${downloadName(capture.document.title)}${type==='report'?'.html':type==='site'?'.site.zip':'.roclet.zip'}`);
        if(type!=='report')target.notebook.markDownloaded({complete:true});
        $('share-status').textContent=`Download requested · ${capture.snapshots.length} result snapshots, ${capture.events.length} debug messages. ${type==='site'?'Extract and serve over HTTPS or localhost.':''}`;
      }finally {button.disabled=false;}
    });
  };
  $('share-type').onchange=()=>{$('share-source').closest('label').hidden=$('share-type').value==='bundle';};
  toolbarActions['offline']=()=>perform(async()=>{closeMenus();$('offline-dialog').showModal();$('offline-state').textContent='Verifying offline files…';try {$('offline-state').textContent=(await offlineStatus()).label;}catch(error){$('offline-state').textContent=error.message;}$('storage-state').textContent=await storageStatus();});
  $('prepare-offline').onclick=()=>perform(async()=>{const b=$('prepare-offline');b.disabled=true;$('offline-state').textContent='Downloading and verifying Roclet and its compiler…';try {$('offline-state').textContent=(await prepareOffline()).label;}catch(error){$('offline-state').textContent=error.message;}finally {b.disabled=false;}});
  $('persist-storage').onclick=()=>perform(async()=>{$('storage-state').textContent=await storageStatus(true);});
  toolbarActions['find']=()=>active().find();
  toolbarActions['open-side']=()=>active().perform(openSideDialog);
  toolbarActions['close-side']=()=>closePanel('right');
  toolbarActions['engine-details']=()=>{
    preferences.engineDetails=!preferences.engineDetails;writePreference(storage,engineDetailsKey,preferences.engineDetails);
    for(const target of bench.panels) target.render('status');
    reflectHeader('status');
  };
  toolbarActions['shortcuts'] = showHelp;
  document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
  document.addEventListener('click', event => {
    const menu = event.target.closest('details.popover'); closeMenus(menu);
    if (event.target.closest('.menu-panel button,.menu-panel a')) closeMenus();
  });
  // Page-level shortcuts act on the active panel. Each panel registers its own
  // capture-phase handler on its root, which runs after this one for targets
  // inside that panel.
  document.addEventListener('keydown', event => {
    if (!ready() || event.defaultPrevented || event.isComposing || event.keyCode === 229 || document.querySelector('dialog[open]')) return;
    const mod = event.metaKey || event.ctrlKey, key = event.key.toLowerCase(), target = event.target;
    const menu = target.closest?.('details[open]');
    if (event.key === 'Escape' && menu) { event.preventDefault(); event.stopPropagation(); menu.open = false; menu.querySelector('summary').focus(); return; }
    if (!active().notebook.state) return;
    if (mod && key==='f') {event.preventDefault();event.stopPropagation();active().find();return;}
    if (mod && key === 's') { event.preventDefault(); event.stopPropagation(); $(event.shiftKey && (serverProject || window.showSaveFilePicker) ? 'save-as' : 'save').click(); return; }
    if (target !== document.body) return;
    if (mod && key === 'z') { event.preventDefault(); event.stopPropagation(); active().notebook.undo(event.shiftKey, { editing: !!editorFor(target) }); }
    else if (event.key === '?' && !mod) { event.preventDefault(); event.stopPropagation(); showHelp(); }
  }, true);
  window.addEventListener('beforeunload', event => { if (ready() && bench.unsaved()) { event.preventDefault(); event.stopPropagation(); event.returnValue = ''; } });
}
async function loadCompiler() {
  const response = await fetch('../artifacts/roclet.wasm');
  if (!response.ok) throw new Error('Build the compiler adapter first.');
  const binary = await response.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', binary);
  const hash = [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2,'0')).join('');
  return {binary, hash};
}
// A page mounts exactly one writer, even if a second bootstrap runs while
// the first awaits storage. Reloading is the only controller switch.
let startup;
export function startNotebook(drafts) {
  return startup ??= mountNotebook(drafts ?? new DraftStore());
}
async function mountNotebook(drafts) {
const {ports, onLayout} = studioPorts();
const mounting = mountRocEngineApp({
  root: $('notebook-app'), wasmUrl: new URL('./studio.wasm', import.meta.url), ports,
  onFault: error => dispatchEvent(new CustomEvent('roclet-startup-error', {detail:error})),
});
try {
  const [studio, {binary, hash}, manifest] = await Promise.all([
    mounting,
    loadCompiler(),
    fetch('../artifacts/manifest.json').then(r => r.json()),
    serverProjectReady,
  ]);
  const template = $('notebook-panel-template'), root = clonePanel(template, '');
  root.dataset.panel = 'left'; root.id = 'left-panel'; $('workbench').append(root);
  if (hash !== manifest.artifacts['roclet.wasm'].sha256) throw new Error('Compiler artifact does not match its manifest. Rebuild or refresh Roclet.');
  compilerManifest=manifest;
  // Shared by every panel: one syntax worker, one package prompt, and the same
  // ArrayBuffer, so every worker reuses one compiled WebAssembly.Module.
  const highlighter=new CompilerHighlighter(binary), prompts=new PackagePrompts();
  const createPanel = ({ slot, prefix, store, onActivate, onChange }) => {
    const panelRoot = slot === 'left' ? root : clonePanel(template, prefix);
    panelRoot.dataset.panel = slot; panelRoot.id = `${slot}-panel`;
    if (slot !== 'left') $('workbench').append(panelRoot);
    const panel = new NotebookPanel({ root:panelRoot, prefix, bytes:binary, highlighter, store, preferences, onActivate, onChange,
      loadPackage:details=>prompts.request({...details,requester:panel.title}) });
    panel.part('close-panel').onclick = () => closePanel(bench.slotOf(panel));
    panel.download = () => downloadRecovery(panel);
    return panel;
  };
  bench = new Workbench({ createPanel, store:drafts, narrow:matchMedia('(max-width: 899px)'), onChange:(_,reason)=>reflectHeader(reason), onLayout });
  bench.prompts = prompts;
  // Evaluation and package downloads start only once the page is shown.
  bench.holdScheduling = true;
  const panel = await bench.addPanel('left'), notebook = panel.notebook;
  // The left notebook stands for the page in existing tests: disposing it
  // disposes every panel and the shared highlighter.
  let checkingDisk=false;
  const checkDisk=async()=>{
    if(!serverProject || checkingDisk || !ready())return;
    checkingDisk=true;
    try {for(const target of bench.panels) {
      const state=target.notebook.state,binding=state && localFiles.get(state);
      if (!ready()) return;
      if (!binding?.handle.serverPath || target.notebook.pendingInput) continue;
      const file=await binding.handle.getFile();
      if (!ready() || !bench.panels.includes(target) || target.notebook.state !== state) continue;
      if(file.exists===false){target.notice('This file no longer exists on disk. Your browser draft is still available; use Save as.');continue;}
      const disk=await file.text();
      if (!ready() || !bench.panels.includes(target) || target.notebook.pendingInput) continue;
      const action = diskChange(target.notebook.state === state, disk !== binding.source, state.revision === binding.revision);
      if (action === 'ignore') continue;
      if (action === 'reload') {
        await localFiles.open(target.notebook,binding.handle);target.render('document');target.notice('Reloaded changes made on disk.');
      } else target.notice('This file changed on disk. Your unsaved edits are preserved; use Save as to keep both versions.');
    }}catch(error){if (ready() && error.name !== 'AbortError') bench.left.notice(error.message);}finally{checkingDisk=false;}
  };
  addEventListener('focus',checkDisk);
  notebook.dispose=()=>{
    if (bench.disposed) return;
    $('notebook-app').inert=true;
    removeEventListener('focus',checkDisk);
    highlighter.dispose();
    bench.dispose();
    studio.unmount();
  };
  const layout = parseLayout(location.href);
  const launch = new URL(location.href);
  const id = launch.searchParams.get('notebook'), fresh = launch.searchParams.get('new') === '1';
  await notebook.initialize({id, fresh});
  if (id || fresh) {launch.searchParams.delete('notebook');launch.searchParams.delete('new');history.replaceState(null,'',launch.pathname+launch.search+launch.hash);}
  const localPath=launch.searchParams.get('file');
  if(serverProject && localPath) {
    await openLocal(panel,serverProject.handle(localPath));
    const url=new URL(location.href);url.searchParams.delete('file');history.replaceState(null,'',url.pathname+url.search+url.hash);
  }
  const example=new URL(location.href).searchParams.get('example');
  if (example) {
    clearTimeout(notebook.timer);
    try {
      await bench.load(panel,{example});
      const url=new URL(location.href);url.searchParams.delete('example');history.replaceState(null,'',url.pathname+url.search+url.hash);
    } catch(error) {panel.notice(`Example could not be opened: ${error.message}`);}
  }
  const gist = launch.searchParams.get('gist');
  if (gist) {
    clearTimeout(notebook.timer);
    try {
      const record = await loadGist(gist, {filename:launch.searchParams.get('gistFile')});
      await notebook.replace(record);
      await notebook.mode('notebook');
      panel.notice('Opened a copy of the Gist. Press Run to compute results. Copy the original link from File → Export & share.');
      const url = new URL(location.href);
      url.searchParams.delete('gist'); url.searchParams.delete('gistFile');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch (error) { throw new Error(`Gist could not be opened: ${error.message}`); }
  }
  const publication=new URL(location.href).searchParams.get('publication');
  if(publication==='published.roclet.zip') {
    // A fixed filename, never an arbitrary URL import; new copies never auto-run.
    clearTimeout(notebook.timer);
    try {const response=await fetch('./published.roclet.zip');if(!response.ok) throw new Error('Publication is missing.');const {record}=await importBundle(await response.arrayBuffer(),manifest);await notebook.replace(record);panel.notice('Opened your own editable copy. Press Run to recompute.');history.replaceState(null,'',location.pathname);}
    catch(error) {panel.notice(`Publication could not be opened: ${error.message}`);}
  }
  // `right` names the right panel; the most-recent-draft fallback is never used for it.
  // Parse and render the chosen documents before exposing the editor. A left
  // panel that cannot be prepared is a startup failure.
  await panel.reveal({ schedule:false });
  if (layout.right?.error) panel.notice(`The side panel could not be opened: ${layout.right.error}`);
  else if (layout.right) await bench.open('right', layout.right, { focus:false });
  if (layout.right) bench.replaceUrl(bench.panels.length === 2 ? bench.ids() : {});
  if (bench.disposed) throw new DOMException('Workbench closed', 'AbortError');
  bind();
  $('notebook-app').inert = false;
  document.documentElement.dataset.startup = 'ready';
  document.documentElement.dataset.ready = 'true';
  bench.holdScheduling = false;
  await checkDisk();
  if (!bench.disposed) {
    for (const target of bench.panels) target.notebook.resumeScheduling();
    confirmOfflineBoot(hash);
  }
  return notebook;
} catch (error) {
  // A compiler download can fail before the Signals mount resolves.
  const dispose = bench?.left?.notebook.dispose;
  if (dispose) dispose();
  else void mounting.then(app => app.unmount(), () => {});
  dispatchEvent(new CustomEvent('roclet-startup-error', {detail:error}));
}
}
