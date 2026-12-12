import {gistShareUrl, loadGist} from './gist.mjs';
import {serverProject,serverProjectReady} from './server-project.mjs';
import { localFiles } from './local-files.mjs';
import { AttachmentDialog } from './attachment-dialog.mjs';
import { SnippetDialog } from './snippet-dialog.mjs';
import { bundleLimit } from './attachments.mjs';
import { prepareOffline, offlineStatus, storageStatus } from './offline.mjs';
import { captureExport, exportBundle, importBundle, exportReport, exportSite, download, downloadName } from './sharing.mjs';
import { validDraft, independentCopy } from './edit-model.mjs';
import { editorFor } from './cell-editor.mjs';
import { CompilerHighlighter } from './roc-highlighting.mjs';
import { DraftStore } from './edit-store.mjs';
import { PackagePrompts } from './package-dialog.mjs';
import { NotebookPanel, closeMenus, showHelp } from './notebook-panel.mjs';
import { Workbench, clonePanel, examples, exampleTitle, parseLayout, statusDot, engineDetailsKey, readPreference, writePreference } from './workbench.mjs';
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
const ready = () => document.documentElement.dataset.startup === 'ready';
// The Recent notebooks dialog lists drafts for the panel active when it was
// opened. Opening goes through the workbench, so a draft already open in the
// other panel is refused there with Go to it and an independent copy.
async function refreshLibrary() {
  if (!$('recent-dialog').open) return;
  const token = ++libraryToken, target = active(), slot = bench.slotOf(target), list = $('recent-list');
  try {
    const records = (await target.store.list()).filter(validDraft);
    if (token !== libraryToken) return;
    list.replaceChildren();
    $('recent-status').textContent = records.length ? 'Notebooks saved in this browser.' : 'No recent notebooks.';
    const dates = new Intl.DateTimeFormat(undefined, {dateStyle:'medium',timeStyle:'short'}), ids = bench.ids();
    const otherSlot = slot === 'left' ? 'right' : 'left';
    for (const record of records) {
      const current = record.id === target.notebook.state?.id, elsewhere = !current && record.id === ids[otherSlot], title = record.title || 'Untitled';
      const entry = document.createElement('button');
      entry.className = 'recent-entry'; entry.dataset.notebookId = record.id; entry.setAttribute('aria-label', `Open notebook: ${title}`);
      entry.onclick = async () => {
        try {
          list.inert = true;
          if (!current && !elsewhere) {
            $('recent-status').textContent = 'Opening notebook…';
            if (!validDraft(await target.store.get(record.id))) throw new Error('This notebook is no longer available in this browser.');
          }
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
// Header state that mirrors the active panel's notebook. With two panels each
// menu names the notebook it acts on.
function reflectHeader(reason) {
  const two = bench.panels.length === 2;
  for (const target of document.querySelectorAll('.menu-target')) { target.hidden = !two; target.textContent = two ? `For: ${active().title}` : ''; }
  $('open-side').disabled = two; $('close-side').hidden = !two;
  $('engine-details').setAttribute('aria-pressed', preferences.engineDetails);
  const notebook = active().notebook;
  if (!notebook?.state) return;
  const s = notebook.state;
  for (const button of $('format').querySelectorAll('[data-format]')) button.setAttribute('aria-pressed', button.dataset.format === s.format);
  $('recovery-copy').hidden=!/^Not saved/.test(notebook.saveStatus);
  $('undo').disabled = !notebook.history.length; $('redo').disabled = !notebook.future.length;
  $('notebook-view').setAttribute('aria-pressed', s.mode === 'notebook'); $('source-view').setAttribute('aria-pressed', s.mode === 'source');
  if (!notebook.result) $('generated').textContent = '';
  if (reason === 'saved' || reason === 'activate') void refreshLibrary();
}
// Compact two-panel layout: one tab per panel with a status dot, following the
// ARIA tabs pattern. Only the active panel is shown.
function renderTabs() {
  const strip = $('panel-tabs'), tabs = bench.mode === 'tabs';
  strip.hidden = !tabs;
  if (!tabs) { strip.replaceChildren(); return; }
  bench.panels.forEach((panel, index) => {
    const slot = bench.slotOf(panel), selected = panel === bench.active, dot = statusDot(panel.notebook);
    let tab = strip.children[index];
    if (!tab) {
      tab = document.createElement('button'); tab.setAttribute('role', 'tab');
      const mark = document.createElement('span'); mark.className = 'tab-dot'; mark.setAttribute('aria-hidden', 'true');
      const title = document.createElement('span'); title.className = 'tab-title';
      tab.append(mark, title); strip.append(tab);
    }
    tab.id = `${slot}-tab`; tab.dataset.slot = slot; tab.setAttribute('aria-controls', panel.root.id);
    tab.setAttribute('aria-selected', String(selected)); tab.tabIndex = selected ? 0 : -1;
    tab.querySelector('.tab-dot').dataset.state = dot.state; tab.querySelector('.tab-title').textContent = panel.title;
    tab.setAttribute('aria-label', `${panel.title}${dot.label ? `, ${dot.label}` : ''}`); tab.title = tab.getAttribute('aria-label');
    tab.onclick = () => bench.activate(panel);
  });
  while (strip.children.length > bench.panels.length) strip.lastElementChild.remove();
}
async function openSideDialog() {
  closeMenus();
  const choices = $('side-choices'), open = new Set(Object.values(bench.ids()).filter(Boolean));
  choices.replaceChildren();
  const choice = (label, request) => {
    const node = document.createElement('button'); node.textContent = label;
    node.onclick = () => { $('side-dialog').close(); void bench.open('right', request()); };
    return node;
  };
  const group = (heading, items) => { if (!items.length) return; const title = document.createElement('h3'); title.textContent = heading; choices.append(title, ...items); };
  let records = [];
  try { records = (await bench.left.store.list()).filter(record => validDraft(record) && !open.has(record.id)).slice(0, 8); } catch { /* Storage problems are reported by the save status. */ }
  group('Recent notebooks', records.map(record => choice(record.title || 'Untitled', () => ({ id: record.id }))));
  group('New', [choice('New notebook', () => ({ fresh: true }))]);
  group('Examples', [...examples.keys()].map(name => choice(exampleTitle(name), () => ({ example: name }))));
  if (active().notebook.state) group('This notebook', [choice('Independent copy of this notebook', () => ({ record: independentCopy(active().notebook.state) }))]);
  $('side-dialog').showModal();
}
// Downloads the panel's current revision; a draft that then fails to save
// (another tab changed it) may still be closed or switched away from.
async function downloadCopy(target) {
  const notebook = target.notebook, result = await notebook.inspect('export');
  if (notebook.state.format === 'roc' && result.status !== 'ok') throw new Error('Fix the errors before downloading runnable Roc, or switch to Markdown to save unfinished source.');
  const url = URL.createObjectURL(new Blob([result.source], {type:'text/plain;charset=utf-8'}));
  const link = document.createElement('a'); link.href = url; link.download = `${(notebook.state.title || 'notebook').replace(/[^a-z0-9._ -]/gi, '_')}.${notebook.state.format === 'roc' ? 'roc' : 'md'}`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notebook.markDownloaded();
  target.notice(notebook.state.attachments?.length?'Notebook source downloaded. Use Export & share → Roclet bundle to include your attachments.':'Download requested for a separate copy. The original file is not updated.');
}
async function saveFile(target,as=false) {
  if(!serverProject && !window.showSaveFilePicker)return downloadCopy(target);
  const state=target.notebook.state,extension=state.format==='roc'?'.roc':'.md';
  const name=await localFiles.save(target.notebook,()=>serverProject ? serverProject.pick({save:true,name:`${downloadName(state.title)}${extension}`}) : window.showSaveFilePicker({
    suggestedName:`${downloadName(state.title)}${extension}`,
    types:[{description:extension==='.roc'?'Roc notebook':'Markdown notebook',accept:{'text/plain':[extension]}}],
  }),{as});
  target.render('saved');target.notice(`Saved to ${name}. Browser autosave remains available for recovery.`);
}
async function openLocal(target,handle) {
  if(handle.serverPath) {
    const records=await target.notebook.store.list().catch(()=>[]);
    const recovery=records.find(r=>r.serverFile?.project===handle.projectRoot && r.serverFile.path===handle.serverPath && r.revision!==r.serverFile.revision);
    if(recovery) {
      await target.notebook.replace(recovery);await target.notebook.mode('notebook');
      target.notice('Recovered unsaved edits for this file. Save writes to disk; external changes are checked before saving.');
      return;
    }
  }
  await localFiles.open(target.notebook,handle);
}
function closePanel(slot) {
  const right = bench.right, target = bench.panel(slot);
  if (!right) return;
  if (slot === 'left' && right.notebook.history.length && !confirm(`Close “${bench.left.title}”? “${right.title}” moves to the left and its undo history is lost.`)) return;
  void target.perform(() => bench.close(slot));
}
function bind() {
  const snippetDialog=new SnippetDialog();
  $('insert-code').onclick=()=>active().insertCell('code');
  $('insert-markdown').onclick=()=>active().insertCell('markdown');
  for(const button of document.querySelectorAll('[data-insert-category]'))button.onclick=()=>{const target=active();void target.perform(()=>snippetDialog.open(target,button.dataset.insertCategory));};
  $('workbench').addEventListener('insert-snippet',event=>{
    const target=bench.panels.find(panel=>panel.root===event.target);
    if(target)void target.perform(()=>snippetDialog.open(target,'all',event.detail.position));
  });
  const attachmentDialog=new AttachmentDialog();
  $('attachments').onclick=()=>{closeMenus();void active().perform(()=>attachmentDialog.open(active()));};
  const perform = work => active().perform(work);
  const notebook = () => active().notebook;
  // A panel that was refused a document has none; only page-level commands apply.
  const pageCommands = new Set(['open-side', 'close-side', 'engine-details', 'shortcuts', 'offline']);
  document.querySelector('.header-menus').addEventListener('click', event => {
    const control = event.target.closest('button,input,select');
    if (!control || active().notebook.state || pageCommands.has(control.id) || control.closest('#theme')) return;
    event.preventDefault(); event.stopPropagation(); closeMenus(); active().notice('Choose a notebook for this panel first, or close it.');
  }, true);
  $('notebook-view').onclick = () => active().setMode('notebook');
  $('source-view').onclick = () => active().setMode('source');
  // Format choices are disabled while a conversion runs; the model keeps the
  // original format and source when diagnostics prevent it.
  let changingFormat = false;
  $('format').onclick = event => {
    const choice = event.target.closest('button[data-format]'), target = active();
    if (!choice || changingFormat || choice.dataset.format === target.notebook.state.format) return;
    changingFormat = true;
    for (const button of $('format').querySelectorAll('[data-format]')) button.disabled = true;
    void target.perform(async () => {
      try { await target.notebook.format(choice.dataset.format); }
      finally {
        changingFormat = false;
        for (const button of $('format').querySelectorAll('[data-format]')) button.disabled = false;
        target.render('document'); reflectHeader('document');
      }
    });
  };
  $('undo').onclick = () => active().undo(false); $('redo').onclick = () => active().undo(true);
  $('recovery-copy').onclick=()=>perform(()=>notebook().recoveryCopy());
  $('new').onclick = () => perform(async () => { const target = active(); await bench.load(target, { fresh: true }); bench.writeUrl(); target.editSelection(); });
  $('rich-example').onclick=()=>perform(async()=>{const response=await fetch('../demos/03-rich-outputs.roc');if(!response.ok) throw new Error('Example unavailable; rebuild the offline distribution.');await notebook().open(await response.text(),'Rich Outputs and Widgets.roc');closeMenus();});
  $('open-gist').onclick = () => { closeMenus(); resetGistLink('gist'); $('gist-dialog').showModal(); };
  $('gist-form').oninput = () => resetGistLink('gist');
  $('gist-copy').onclick = () => copyGistLink('gist', $('gist-url').value, $('gist-file').value.trim());
  $('gist-form').onsubmit = async event => {
    event.preventDefault();
    const target = active(), button = $('gist-submit');
    button.disabled = true; $('gist-status').textContent = 'Loading Gist…';
    try {
      const record = await loadGist($('gist-url').value, {filename:$('gist-file').value.trim() || undefined});
      await target.notebook.replace(record);
      await target.notebook.mode('notebook');
      $('gist-dialog').close(); bench.writeUrl();
      target.notice('Opened a copy of the Gist. Press Run to compute results. Copy the original link from File → Export & share.');
    } catch (error) { $('gist-status').textContent = error.message; }
    finally { button.disabled = false; }
  };
  $('recent').onclick = () => {
    closeMenus(); $('recent-list').replaceChildren(); $('recent-status').textContent = 'Loading notebooks…';
    $('recent-dialog').showModal(); void refreshLibrary();
  };
  $('recent-dialog').onclose = () => {
    const focused = document.activeElement;
    if (focused === document.body || focused === $('recent') || $('recent-dialog').contains(focused)) $('document-menu').querySelector('summary').focus({preventScroll:true});
  };
  $('open-local').hidden=!serverProject && !window.showOpenFilePicker;
  $('save-as').hidden=!serverProject && !window.showSaveFilePicker;
  $('open-local').onclick=()=>{const target=active();return target.perform(async()=>{
    const [handle]=serverProject ? [await serverProject.pick()] : await window.showOpenFilePicker({multiple:false,types:[{description:'Roclet notebook',accept:{'text/plain':['.roc','.md']}}]});
    for(const panel of [bench.left,bench.right].filter(Boolean)) {
      const attached=panel.notebook.state && localFiles.get(panel.notebook.state);
      if(panel!==target && attached && await handle.isSameEntry(attached.handle))throw new Error('This file is already open in the other panel.');
    }
    await openLocal(target,handle);target.render('saved');closeMenus();target.focusSelection();
    target.notice('Editing a local file. Use Save to write changes back; browser autosave keeps a recovery copy.');
  });};
  $('save').onclick=()=>{const target=active();return target.perform(()=>saveFile(target));};
  $('save-as').onclick=()=>{const target=active();return target.perform(()=>saveFile(target,true));};
  $('open').onchange = () => perform(async () => { const target = active(), file = $('open').files[0]; if (!file) return; if(file.name.toLowerCase().endsWith('.zip')) {if(file.size>bundleLimit) throw new Error('Roclet bundles are limited to 40 MiB.');const {record}=await importBundle(await file.arrayBuffer(),compilerManifest);await target.notebook.replace(record);target.notice('Imported an independent copy. Saved results are unverified; press Run to recompute.');}else {if (file.size > 256 * 1024) throw new Error('This prototype supports Roclet notebooks up to 256 KiB.'); await target.notebook.open(await file.text(), file.name);} $('open').value = ''; closeMenus(); target.focusSelection(); });
  $('preview').onclick = () => perform(async () => { const result = await notebook().inspect('export', 'roc'); $('generated').textContent = result.source; closeMenus(); $('generated-dialog').showModal(); });
  // Dialogs are shared by the page and bound to the panel active when opened.
  const showProjectFile = (target, path) => {
    const files=target.notebook.state.files ?? [], select=$('project-select'); select.replaceChildren();
    const create=document.createElement('option'); create.value=''; create.textContent='New file'; select.append(create);
    for (const file of files) {const option=document.createElement('option');option.value=file.path;option.textContent=file.path;select.append(option);}
    const file=files.find(file=>file.path===path);select.value=file?.path ?? '';
    $('project-path').value=file?.path ?? ''; $('project-source').value=file?.source ?? '';
    $('project-remove').disabled=!file; $('project-status').textContent=`${files.length} project files saved with this notebook.`;
  };
  $('project-files').onclick=()=>{
    const target=active(), project=target.notebook;closeMenus();
    if(serverProject && project.state.serverFile?.project===serverProject.config.root) {
      target.notice('Local modules are read from disk before each run. Edit them with your text editor; no import is needed.');return;
    }
    $('project-select').onchange=()=>showProjectFile(target,$('project-select').value);
    $('project-upload').onchange=()=>target.perform(async()=>{
      const additions=[];
      for(const file of $('project-upload').files) {if(file.size>16*1024*1024) throw new Error('Project sources exceed the 16 MiB limit.'); additions.push({path:file.webkitRelativePath || file.name,source:await file.text()});}
      const paths=new Set(additions.map(file=>file.path));
      project.setProjectFiles([...(project.state.files ?? []).filter(file=>!paths.has(file.path)),...additions]);
      $('project-upload').value='';showProjectFile(target,additions[0]?.path);
    });
    $('project-save').onclick=()=>target.perform(()=>{
      const old=$('project-select').value,path=$('project-path').value,source=$('project-source').value;
      const files=(project.state.files ?? []).filter(file=>file.path!==old && file.path!==path);
      project.setProjectFiles([...files,{path,source}]);showProjectFile(target,path);$('project-status').textContent='File saved. Imports update with the next run.';
    });
    $('project-remove').onclick=()=>{project.removeProjectFile($('project-select').value);showProjectFile(target);};
    showProjectFile(target,project.state.files?.[0]?.path);$('project-dialog').showModal();
  };
  $('download').onclick = () => { const target = active(); return target.perform(() => downloadCopy(target)); };
  $('share').onclick=()=>{
    const gist = active().notebook.state.gist;
    resetGistLink('share-gist');
    $('share-gist').hidden = !gist;
    if (gist) {
      const version = gist.reference.startsWith('https:') ? 'the pinned revision' : 'the latest version on GitHub';
      $('share-gist-description').textContent = `Anyone with the link can open ${version} in Roclet. To share your local edits, download a bundle below.`;
      $('share-gist-copy').onclick = () => copyGistLink('share-gist', gist.reference, gist.filename);
    }
    const target=active();closeMenus();$('share-dialog').showModal();$('share-results').checked=!!target.notebook.result?.evaluation?.values?.length;$('share-debug').checked=false;$('share-type').dispatchEvent(new Event('change'));
    $('export-share').onclick=()=>target.perform(async()=>{
      const exported={id:target.notebook.state.id,revision:target.notebook.state.revision};
      const button=$('export-share');button.disabled=true;$('share-status').textContent='Preparing export…';
      try {const type=$('share-type').value,capture=await captureExport(target.notebook,compilerManifest,{results:$('share-results').checked,debug:$('share-debug').checked});
        const blob=type==='report'?await exportReport(capture,{source:$('share-source').checked}):type==='site'?await exportSite(capture,{source:$('share-source').checked}):await exportBundle(capture);
        download(blob,`${downloadName(capture.document.title)}${type==='report'?'.html':type==='site'?'.site.zip':'.roclet.zip'}`);
        if(type!=='report' && target.notebook.state.id===exported.id && target.notebook.state.revision===exported.revision)target.notebook.markDownloaded({complete:true});
        $('share-status').textContent=`Download requested · ${capture.snapshots.length} result snapshots, ${capture.events.length} debug messages. ${type==='site'?'Extract and serve over HTTPS or localhost.':''}`;
      }finally {button.disabled=false;}
    });
  };
  $('share-type').onchange=()=>{$('share-source').closest('label').hidden=$('share-type').value==='bundle';};
  $('offline').onclick=()=>perform(async()=>{closeMenus();$('offline-dialog').showModal();$('offline-state').textContent='Verifying offline files…';try {$('offline-state').textContent=(await offlineStatus()).label;}catch(error){$('offline-state').textContent=error.message;}$('storage-state').textContent=await storageStatus();});
  $('prepare-offline').onclick=()=>perform(async()=>{const b=$('prepare-offline');b.disabled=true;$('offline-state').textContent='Downloading and verifying Roclet and its compiler…';try {$('offline-state').textContent=(await prepareOffline()).label;}catch(error){$('offline-state').textContent=error.message;}finally {b.disabled=false;}});
  $('persist-storage').onclick=()=>perform(async()=>{$('storage-state').textContent=await storageStatus(true);});
  $('find').onclick=()=>active().find();
  $('open-side').onclick=()=>void openSideDialog();
  $('panel-tabs').addEventListener('keydown', event => {
    const tabs = [...$('panel-tabs').children], at = tabs.indexOf(event.target);
    if (at < 0 || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (at + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    bench.activate(bench.panels[next]); $('panel-tabs').children[next]?.focus();
  });
  $('close-side').onclick=()=>closePanel('right');
  $('engine-details').onclick=()=>{
    preferences.engineDetails=!preferences.engineDetails;writePreference(storage,engineDetailsKey,preferences.engineDetails);
    for(const target of bench.panels) target.render('status');
    reflectHeader('status');
  };
  $('shortcuts').onclick = showHelp;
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
export async function startNotebook(drafts = new DraftStore()) {
// The panel markup exists before the compiler loads so its status is visible.
const template = $('notebook-panel-template'), root = clonePanel(template, '');
root.dataset.panel = 'left'; root.id = 'left-panel'; $('workbench').append(root);
try {
  await serverProjectReady;
  const [binary, manifest] = await Promise.all([fetch('../artifacts/roclet.wasm').then(r => { if (!r.ok) throw new Error('Build the compiler adapter first.'); return r.arrayBuffer(); }), fetch('../artifacts/manifest.json').then(r => r.json())]);
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', binary))].map(v => v.toString(16).padStart(2,'0')).join('');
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
    panel.download = () => downloadCopy(panel);
    return panel;
  };
  bench = new Workbench({ container:$('workbench'), createPanel, store:drafts, narrow:matchMedia('(max-width: 899px)'), onChange:(_,reason)=>reflectHeader(reason), onLayout:()=>renderTabs() });
  bench.prompts = prompts;
  // Evaluation and package downloads start only once the page is shown.
  bench.holdScheduling = true;
  const panel = await bench.addPanel('left'), notebook = panel.notebook;
  // The left notebook stands for the page in existing tests: disposing it
  // disposes every panel and the shared highlighter.
  let checkingDisk=false;
  const checkDisk=async()=>{
    if(!serverProject || checkingDisk || bench.holdScheduling)return;
    checkingDisk=true;
    try {for(const target of bench.panels) {
      const state=target.notebook.state,binding=state && localFiles.get(state);
      if(!binding?.handle.serverPath)continue;
      const file=await binding.handle.getFile();
      if(file.exists===false){target.notice('This file no longer exists on disk. Your browser draft is still available; use Save as.');continue;}
      const disk=await file.text();
      if(target.notebook.state!==state || disk===binding.source)continue;
      if(state.revision===binding.revision) {
        await localFiles.open(target.notebook,binding.handle);target.render('document');target.notice('Reloaded changes made on disk.');
      } else target.notice('This file changed on disk. Your unsaved edits are preserved; use Save as to keep both versions.');
    }}catch(error){bench.left.notice(error.message);}finally{checkingDisk=false;}
  };
  addEventListener('focus',checkDisk);
  notebook.dispose=()=>{removeEventListener('focus',checkDisk);highlighter.dispose();bench.dispose();};
  bind();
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
  $('notebook-app').inert = false;
  document.documentElement.dataset.startup = 'ready';
  document.documentElement.dataset.ready = 'true';
  bench.holdScheduling = false;
  await checkDisk();
  for (const target of bench.panels) target.notebook.resumeScheduling();
  return notebook;
} catch (error) {
  try { bench?.left?.notebook.dispose(); } catch { /* Startup already failed. */ }
  dispatchEvent(new CustomEvent('roclet-startup-error', {detail:error}));
}
}
