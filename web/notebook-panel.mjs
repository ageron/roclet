import { localFiles } from './local-files.mjs';
import { Notebook, makeCell } from './edit-model.mjs';
import { CellEditor, editorFor } from './cell-editor.mjs';
import { cells as decisions, editor as editorDecision, panelText } from './roc.mjs';
import { symbolAt, completionOptions, isVisibleDiagnostic } from './compiler-tools.mjs';
import { renderMarkdown } from './markdown-view.mjs';
import { settleMathStyles } from './math-view.mjs';
import { renderDisplay } from './display-view.mjs';
import { prepareSnippet } from './snippets.mjs';
import { engineDetails, engineStats } from './workbench.mjs';
import {
  testLocations, resultPlan, cardPlan, removePlan, runPlan, ownsClipboard, blurPlan, replaceMatches,
  CellSelection, insertionIndex, reorderCells, mergePlan, collapseValue, editCells,
  cellMime, encodeCells, decodeCells, checkInsertion,
} from './edit-cells.mjs';

// Global header menus and dialogs keep page-level ids; panel code never looks
// up its own elements through them.
const $ = id => document.getElementById(id);
const textTarget = target => target instanceof Element && !!target.closest('textarea,input,select,[contenteditable=true]');
export function closeMenus(except = null) {
  document.querySelectorAll('details.popover[open]').forEach(menu => {
    if (menu === except) return;
    menu.open = false;
    if (menu.contains(document.activeElement)) menu.querySelector('summary').focus({preventScroll:true});
  });
}
export function showHelp() { closeMenus(); $('shortcuts-dialog').showModal(); }
function outputBlock(label, text, kind = '', display = null) {
  const block = document.createElement('section'); block.className = `result-block ${kind}`;
  const heading = document.createElement('div'); heading.className = 'result-heading'; heading.textContent = label;
  const output = document.createElement('pre'); output.textContent = text;
  block.append(heading, output);
  const rich=renderDisplay(display,text,{interactive:kind!=='unverified'});if(rich) {output.hidden=true;block.append(rich);}
  return block;
}
function clearObservations(view, render) {
  for (const kind of ['value', 'debug', 'tests']) render(view, kind, null);
}

// One notebook on the page: its Notebook model (and so its worker and engine),
// cell views, selection, editors, keyboard and clipboard handling. Header
// commands reach a panel through the methods assigned at the end.
export class NotebookPanel {
  constructor({ root, prefix = '', bytes, highlighter, store, loadPackage, preferences = {}, onActivate = () => {}, onChange = () => {} }) {
    this.root = root; this.preferences = preferences; this.lastResponse = null; this.prefix = prefix; this.store = store; this.highlighter = highlighter;
    const parts = new Map();
    const part = this.part = name => {
      let node = parts.get(name);
      if (!node) parts.set(name, node = root.querySelector(`[data-part="${name}"]`));
      return node;
    };
    // The title can change height with zoom or a narrow panel. Search sticks
    // immediately below it, rather than competing for the same top edge.
    const titleSize = new ResizeObserver(() => {
      root.style.setProperty('--panel-title-height', `${part('title-bar').getBoundingClientRect().height}px`);
    });
    titleSize.observe(part('title-bar'));
    const panel = this;
    const cards = this.cards = new Map();
    const selection = this.selection = new CellSelection();
    let documentId, composing = false, headerDocumentId;
    // A notice may offer actions, for example when a draft is already open in
    // the other panel.
    const notice = this.notice = (message, actions = []) => {
      const node = part('notice'); node.textContent = message; node.hidden = !message;
      for (const [label, action] of actions) { const choice = button(label, action); choice.className = 'notice-action'; node.append(' ', choice); }
    };
    // A document switch refused because this draft could not be saved offers
    // a download (supplied by the page as panel.download) or switching anyway.
    const report = this.report = error => {
      if (error.name === 'AbortError') return;
      if (error.name === 'UnsavedError') notice(error.message, [['Download a copy', () => panel.download?.()], [error.discardLabel, error.discard]]);
      else notice(error.message);
    };
    const perform = this.perform = async work => {
      notice('');
      try { await work(); } catch (error) { report(error); }
    };
    const button = (label, action, name = label) => {
      const node = document.createElement('button'); node.textContent = label; node.setAttribute('aria-label', name); node.onclick = () => perform(action); return node;
    };
    // Automatic checks and runs wait until the panel's first document is shown.
    const notebook = this.notebook = new Notebook(bytes, store, {onChange:reason=>{reflect(reason);onChange(panel,reason);},loadPackage,deferScheduling:true});
    const onComposition = active => {
      composing = active;
      notebook.composition(active);
    };
    const onConflict = (error,readPending) => {
      notebook.rejectInput();
      notice(`${error.message} Editing paused. Save the visible text before reloading.`, [
        ['Download pending text', () => {
          const link = document.createElement('a');
          link.download = 'pending-edit.txt';
          link.href = URL.createObjectURL(new Blob([readPending()],{type:'text/plain;charset=utf-8'}));
          link.click();
          setTimeout(()=>URL.revokeObjectURL(link.href),5000);
        }],
      ]);
    };
    let previousRun = panelText.status(notebook.status, false, false).stale;
    // Active controls retain a binding across input-only changes. Drop the
    // live frame immediately when that generation ends, even if the stale
    // observation itself will not be painted until the next animation frame.
    const bindings=new Map();
    function removeRich(block) {
      const rich=block?.querySelector(':scope > .rich-output');
      bindings.delete(block);
      if(!rich) return;
      rich.dispose?.();
      rich.remove();
      block.querySelector(':scope > pre').hidden=false;
      block.richKey=block.binding=block.displayValue=undefined;
    }
    function markPrevious(block, kind) {
      if (block.dataset.stale!=='true') block.dataset.stale = 'true';
      const updating=String(previousRun.updating);
      if (block.dataset.updating!==updating) block.dataset.updating=updating;
      if (block.getAttribute('aria-label')!==previousRun[kind]) block.setAttribute('aria-label', previousRun[kind]);
      if (block.title!==previousRun.title) block.title=previousRun.title;
    }
    // Presentation only: keep the same output nodes while an edited revision is
    // pending. The model still invalidates results immediately for execution/export.
    function renderObservation(view, kind, content, stale = false) {
      view.observations[kind] = content;
      if (!content) { removeRich(view.outputBlocks[kind]);view.outputBlocks[kind]?.remove(); delete view.outputBlocks[kind]; return; }
      let block = view.outputBlocks[kind];
      if (!block) {
        block = view.outputBlocks[kind] = outputBlock('', '', kind);
        if (kind === 'value') {
          const spinner = document.createElement('span'); spinner.className = 'output-spinner'; spinner.setAttribute('aria-hidden','true'); block.append(spinner);
        }
      }
      const output = block.querySelector(':scope > pre');
      if (block.firstChild.textContent !== content.heading) block.firstChild.textContent = content.heading;
      if (output.textContent !== content.text) output.textContent = content.text;
      const display=content.display?.kind;
      const control=['input','slider','widget','plotly'].includes(display);
      const scripts=display==='input' || display==='widget';
      const interactive=!control || (content.epoch===notebook.widgetEpoch &&
        notebook.state.mode==='notebook' && (!scripts || notebook.widgetScripts));
      const binding=control && interactive ? content.epoch : null;
      if(block.displayValue!==content.display || block.displayText!==content.text ||
         block.binding!==binding || block.outputRoot!==content.root) {
        const richKey=JSON.stringify([content.display??null,content.text]);
        const reusable=block.binding===binding && block.outputRoot===content.root;
        if(!reusable || block.richKey!==richKey) {
          const existing=block.querySelector(':scope > .rich-output');
          if(!reusable || !existing?.update?.(content.display,content.text)) {
            removeRich(block);
            const cell=view.card.dataset.key;
            const isCurrent=()=>binding===notebook.widgetEpoch && notebook.state.mode==='notebook' &&
              cards.get(cell)===view && view.outputBlocks[kind]===block &&
              block.parentNode===view.results && rich.parentNode===block && root.contains(block);
            const rich=renderDisplay(content.display,content.text,{interactive,isCurrent,
              onInput:(key,value)=>{if(isCurrent()) notebook.setInputValue(key,value);}});
            output.hidden=!!rich;
            if(rich) {
              block.insertBefore(rich,output);
              if(binding) bindings.set(block,isCurrent);
            }
          }
          block.richKey=richKey;
        }
        block.binding=binding;block.outputRoot=content.root;
        block.displayValue=content.display;block.displayText=content.text;
      }
      if (stale) markPrevious(block, kind);
      else {
        block.dataset.stale = block.dataset.updating = 'false';
        block.setAttribute('aria-label', content.heading);
        block.title = '';
      }
      if (block.parentNode !== view.results) view.results.append(block);
    }
    notebook.presentationReady=()=>Promise.all([...root.querySelectorAll('.rich-output')].map(node=>node.rendered)).then(()=>{const drawnAt=performance.now();return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve({drawnAt,paintOpportunityAt:performance.now()}))));});
    const editable = () => notebook.state.cells.filter(c => c.kind !== 'generated');
    // Compiler indexes include generated cells. Build the physical index
    // once per document transition, including when restoring many editors.
    const physical = new Map();
    const cellIndex = key => physical.get(key) ?? -1;
    function focusHeader() {
      notebook.finishEditing();closeMenus();selection.deactivate();renderSelection();
      const summary=part('app-header').querySelector('summary');
      summary.focus({preventScroll:true});summary.scrollIntoView({block:'nearest'});
    }
    function editHeader(goal) {
      part('app-header').open=true;
      headerEditor.focus();
      if(goal!==undefined)headerEditor.enter(false,goal);
    }
    function focusCell(key, extend = false) {
      notebook.finishEditing();
      closeMenus(); window.getSelection()?.removeAllRanges(); selection.select(key, extend); renderSelection();
      const card = cards.get(selection.focus)?.card;
      (card ?? part('notebook')).focus({preventScroll:true}); card?.scrollIntoView({block:'nearest'});
    }
    function focusCells(keys) {
      // Keep the active end of a range, including selections made upwards.
      const backwards = selection.focus === keys[0];
      selection.select(backwards ? keys.at(-1) : keys[0]);
      focusCell(backwards ? keys[0] : keys.at(-1), true);
    }
    function editCell(key) {
      const cell = notebook.state.cells[cellIndex(key)]; if (!cell) return;
      if (selection.focus !== key) notebook.finishEditing();
      closeMenus(); selection.edit(key);
      renderSelection(); cards.get(key)?.editor.focus();
    }
    function renderSelection() {
      const cells = editable(), plan = cardPlan(selection, cells);
      let revealPreview = false;
      const group = plan.count > 1 && panelText.group(plan.count, plan.allCollapsed);
      for (const [position, cell] of cells.entries()) {
        const view = cards.get(cell.key);
        if (!view) continue;
        const row = plan.card(position);
        view.card.classList.toggle('selected', row.active);
        view.card.classList.toggle('current', row.current);
        view.card.classList.toggle('command-selected', row.selected);
        view.card.classList.toggle('editing', row.editing);
        view.card.classList.toggle('markdown-cell', row.markdown);
        view.card.dataset.selected = String(row.active);
        view.card.tabIndex = row.focused ? 0 : -1;
        view.card.setAttribute('aria-label', `Cell ${position + 1}, ${row.markdown ? 'Markdown' : 'Code'}${row.selected ? ', selected' : ''}`);
        view.gutter.setAttribute('aria-pressed', row.selected);
        view.toggle.textContent = row.collapsed ? '▸' : '▾';
        view.toggle.setAttribute('aria-expanded', String(!row.collapsed));
        view.toggle.title = row.collapsed ? 'Expand cell' : 'Collapse cell';
        view.toggle.setAttribute('aria-label', `${view.toggle.title} ${position + 1}`);
        view.editor.setHidden(!row.editor);
        if (row.preview && view.preview.hidden && view.previewSource!==cell.source) revealPreview=true;
        view.preview.hidden = !row.preview;
        view.expand.hidden = !row.collapsed;
        view.up.textContent = row.group ? group.up : 'Move up';
        view.up.setAttribute('aria-label', row.group ? group.up : 'Move cell up');
        view.down.textContent = row.group ? group.down : 'Move down';
        view.down.setAttribute('aria-label', row.group ? group.down : 'Move cell down');
        view.up.disabled = row.disableUp;
        view.down.disabled = row.disableDown;
        view.merge.textContent = row.group ? group.merge : 'Merge with next';
        view.merge.setAttribute('aria-label', view.merge.textContent);
        view.merge.disabled = row.disableMerge;
        const action = cell.collapsed ? 'Expand' : 'Collapse';
        view.collapse.textContent = row.group ? group.collapse : `${action} ${row.markdown ? 'Markdown' : 'source'}`;
        view.collapse.setAttribute('aria-label', row.group ? group.collapse : `${action} cell`);
      }
      if (revealPreview) renderResults();
      part('selection-status').textContent = panelText.selection(selection.active, notebook.state.mode, selection.mode, plan.count);
    }
    function insertCells(position, additions, edit = false) {
      checkInsertion(notebook.state.cells, additions);
      notebook.replaceCells(notebook.state.cells.toSpliced(insertionIndex(notebook.state.cells, position), 0, ...additions));
      selection.select(additions[0].key); selection.select(additions.at(-1).key, true);
      renderSelection();
      if (edit) editCell(additions[0].key); else cards.get(selection.focus)?.card.focus();
    }
    function insertAtSelection(below, kind = 'code') {
      insertCells(below ? selection.past : selection.first, [makeCell(kind)], true);
    }
    function removeCells(keys) {
      const plan = removePlan(notebook.state.cells, selection.position(keys[0]) - 1, keys.length);
      if (!plan) return;
      notebook.replaceCells(plan.cells);
      selection.mode = 'cells';
      focusCell(selection.keys[plan.focus - 1]);
    }
    function moveCells(keys, delta) {
      const order = reorderCells(notebook.state.cells, selection.position(keys[0]) - 1, keys.length, delta > 0);
      if (!order) return;
      notebook.replaceCells(order);
      focusCells(keys);
    }
    function collapseCells(keys, collapse) {
      const targets = new Set(keys), cells = editable().filter(c => targets.has(c.key));
      if (!cells.length) return;
      const collapsed = collapseValue(cells, collapse);
      notebook.collapse(targets,collapsed);
      focusCells(keys);
    }
    function commitCells(edit) {
      notebook.replaceCells(edit.cells);
    }
    function splitCell(key) {
      const editor = cards.get(key)?.editor;
      if (!editor) return;
      const edit = editCells(notebook.state.cells, [cellIndex(key)], 'split', {at:editor.view.state.selection.main.head});
      commitCells(edit);
      editCell(edit.focus);
      cards.get(edit.focus).editor.goTo(1);
    }
    async function mergeCells(keys) {
      const plan = mergePlan(notebook.state.cells, selection.position(keys[0]) - 1, keys.length);
      if (!plan) return;
      const {indices, attributes} = plan;
      // Inspect ensures compiler spans refer to editable source and guards
      // against document changes and Stop while the parser is running.
      const code = notebook.state.cells[indices[0]].kind === 'code';
      const parsed = code ? await notebook.inspect('parse', notebook.state.format, {draft:true}) : null;
      const edit = editCells(notebook.state.cells, indices, 'merge', {parsed, attributes});
      commitCells(edit);
      focusCell(edit.focus);
    }
    // Each panel owns its search controls, matches and cancellable worker.
    let searchWorker, searchTimer, searchGeneration=0, searchMatches=[], searchIndex=-1, searchSnapshot='', searchRefresh, replacement;
    const searchSources=()=>notebook.state.mode==='source'?[{key:null,source:notebook.state.source}]:editable().map(({key,source})=>({key,source}));
    const searchIdentity=()=>JSON.stringify([notebook.state.id,notebook.captureGuard().generation,notebook.state.mode,notebook.state.revision]);
    function findNotebook() {
      closeMenus();part('find-bar').hidden=false;part('find-query').focus();part('find-query').select();updateFind();
    }
    function closeFind() {
      part('find-bar').hidden=true;searchWorker?.terminate();clearTimeout(searchTimer);clearTimeout(searchRefresh);searchGeneration++;
      if(notebook.state.mode==='source')sourceEditor.focus();else editCell(selection.focus);
    }
    function searchStatus(message) {
      part('find-results').textContent=message??(searchMatches.length?`${searchIndex+1} of ${searchMatches.length}`:'No matches');
      for(const id of ['find-prev','find-next','replace-next','replace-all'])part(id).disabled=!searchMatches.length;
    }
    function revealMatch() {
      const match=searchMatches[searchIndex];if(!match)return;
      const focused=document.activeElement;
      let editor=sourceEditor;
      if(match.key){selection.edit(match.key);renderSelection();editor=cards.get(match.key)?.editor;}
      editor?.selectMatch(match.from,match.to);editor?.dom.scrollIntoView({block:'nearest'});
      if(part('find-bar').contains(focused))focused.focus({preventScroll:true});
      searchStatus();
    }
    function updateFind(preferred=null) {
      if(part('find-bar').hidden)return;
      searchWorker?.terminate();clearTimeout(searchTimer);const generation=++searchGeneration;
      searchMatches=[];searchIndex=-1;searchSnapshot=searchIdentity();searchStatus(part('find-query').value?'Searching…':'Enter text to find');
      if(!part('find-query').value)return;
      const worker=searchWorker=new Worker(new URL('./notebook-search-worker.mjs',import.meta.url),{type:'module'});
      const fail=message=>{if(generation!==searchGeneration)return;searchGeneration++;worker.terminate();clearTimeout(searchTimer);searchStatus(message);};
      searchTimer=setTimeout(()=>fail('Search took too long. Try a simpler expression.'),1500);
      worker.onerror=()=>fail('Search could not start. Please reload and try again.');
      worker.onmessage=({data})=>{
        if(generation!==searchGeneration)return;clearTimeout(searchTimer);worker.terminate();
        if(searchSnapshot!==searchIdentity()){updateFind();return;}
        if(data.error){searchStatus(data.error);return;}
        searchMatches=data.matches;searchIndex=searchMatches.length?0:-1;
        if(preferred){const positions=new Map(searchSources().map((c,i)=>[c.key,i])), cell=positions.get(preferred.key) ?? -1;const at=searchMatches.findIndex(m=>positions.get(m.key)>cell||(m.key===preferred.key&&m.from>=preferred.from));if(at>=0)searchIndex=at;}
        searchStatus();if(part('find-bar').contains(document.activeElement))revealMatch();
      };
      replacement=part('replace-query').value;
      worker.postMessage({sources:searchSources(),query:part('find-query').value,caseSensitive:part('find-case').checked,regex:part('find-regex').checked,replacement});
    }
    function stepFind(delta) {
      if(searchSnapshot!==searchIdentity()){updateFind();return;}
      if(!searchMatches.length)return;searchIndex=decisions(111,1,searchMatches.length,searchIndex,+(delta<0))[0];revealMatch();
    }
    function replaceFind(all) {
      if(searchSnapshot!==searchIdentity()){updateFind();return;}
      if(!searchMatches.length)return;
      const chosen=all?searchMatches:[searchMatches[searchIndex]], current=chosen[0];
      if (!all && !current.single) {searchStatus('Replacement exceeds the 256 KiB notebook limit.');return;}
      const sources = replaceMatches(searchSources(), chosen, replacement);
      notebook.replaceMatches(sources);
      clearTimeout(searchRefresh);
      updateFind(all?null:{key:current.key,from:current.from+current.length+(current.from===current.to?1:0)});
    }
    function insertion(position) {
      const rail = document.createElement('div'); rail.className = 'insertion';
      for (const [kind, label] of [['code','+ Code'],['markdown','+ Markdown']]) rail.append(button(label, () => insertCells(position, [makeCell(kind)], true), `Insert ${kind} cell ${position ? `after cell ${position}` : 'at start'}`));
      rail.append(button('+ Insert…', () => root.dispatchEvent(new CustomEvent('insert-snippet', {bubbles:true,detail:{position}})), `Insert widget, chart or snippet ${position ? `after cell ${position}` : 'at start'}`));
      return rail;
    }
    async function runCell(key, advance = false, insert = false) {
      const cell = notebook.state.cells[cellIndex(key)]; if (!cell) return;
      const plan = runPlan(selection, cell, advance, insert, notebook.result?.rendering);
      if (!plan) return;
      notebook.finishEditing({ flush: false });
      if (plan.add) insertAtSelection(true);
      if (plan.focus) focusCell(plan.focus);
      if (plan.action === 'evaluate') return notebook.run(cellIndex(key));
      notebook.finishEditing();
      if (plan.action === 'parse') {
        notebook.result = await notebook.inspect();
        notebook.emit('result');
      }
    }
    function createCard(cell) {
      const card = document.createElement('article'); card.className = 'cell'; card.dataset.key = cell.key; card.setAttribute('aria-roledescription','cell'); card.setAttribute('aria-describedby','navigation-help');
      const gutter = button('', () => {}, 'Select cell'); gutter.className = 'gutter';
      gutter.onclick = event => focusCell(cell.key, event.shiftKey);
      const rail = document.createElement('div');rail.className='cell-gutter';
      const toggle = button('▾',()=>{
        collapseCells([cell.key],toggle.getAttribute('aria-expanded')==='true');
        toggle.focus({preventScroll:true});
      },'Collapse cell');toggle.className='cell-disclosure';
      rail.append(toggle,gutter);
      const body = document.createElement('div'); body.className = 'cell-body';body.id=`${prefix}cell-body-${cell.key}`;
      toggle.setAttribute('aria-controls',body.id);
      const tools = document.createElement('div'); tools.className = 'cell-tools';
      const menu = document.createElement('details'); menu.className = 'popover';
      const summary = document.createElement('summary'); summary.textContent = '⋯'; summary.setAttribute('aria-label','Cell actions'); summary.title = 'Cell actions';
      const menuPanel = document.createElement('div'); menuPanel.className = 'menu-panel';
      const label = document.createElement('span'); label.className = 'cell-label';
      const kindLabel = document.createElement('label'); kindLabel.textContent = 'Cell type';
      const kind = document.createElement('select'); kind.className = 'cell-kind';
      for (const [value, text] of [['code','Code'],['markdown','Markdown']]) { const option = document.createElement('option'); option.value = value; option.textContent = text; kind.append(option); }
      kindLabel.append(kind);
      const index = () => cellIndex(cell.key);
      kind.onchange = () => perform(() => {
        const edit = editCells(notebook.state.cells, [index()], 'kind', {target:kind.value});
        commitCells(edit);
        editCell(edit.focus);
      });
      const run = button('▷', () => runCell(cell.key), 'Run cell'); run.title = 'Run cell · ⌘ / Ctrl Enter';
      const up = button('Move up', () => moveCells(selection.targets(cell.key), -1), 'Move cell up');
      const down = button('Move down', () => moveCells(selection.targets(cell.key), 1), 'Move cell down');
      const collapse = button('Collapse source', () => collapseCells(selection.targets(cell.key)), 'Collapse cell');
      const merge = button('Merge with next', () => mergeCells(selection.targets(cell.key)));
      const remove = button('Delete cell', () => removeCells([cell.key])); remove.className = 'danger';
      menuPanel.append(label, kindLabel, button('Dependencies & timing',()=>showDependencies(index())), button('Split at cursor',()=>splitCell(cell.key)), merge, up, down, collapse, remove); menu.append(summary, menuPanel); tools.append(run, menu);
      // Copies keep cell keys, so two panels can hold equal keys: prefix the id.
      const results = document.createElement('div'); results.className = 'cell-result'; results.id = `${prefix}result-${cell.key}`; results.setAttribute('aria-live','polite');
      const editor = new CellEditor(body,{
        source:cell.source,kind:cell.kind,positions:cell.editorSelection,highlighter,
        symbol:position=>symbolAt(notebook.result,index(),position),
        completions:prefix=>completionOptions(notebook.result ?? notebook.lastChecked,prefix),
        onRename:position=>openRename(index(),position),
        onFocus:()=>{ selection.edit(cell.key); renderSelection(); },
        delivery:()=>({...notebook.delivery(index()),cellKey:cell.key}),
        onRejected:notice,onChange:(value,isComposing,positions,receipt)=>notebook.editCell(index(),value,isComposing,positions,receipt),
        onSelection: positions => {
          // Restoring a saved selection in the constructor is not a user edit.
          if (!cards.has(cell.key) || index() < 0) return;
          notebook.selectCell(index(),positions);
        },
        onComposition,onConflict,
        adjacent:(forward,goal)=>{
          const next = selection.adjacent(cell.key, forward);
          if (next === null) { editHeader(goal); return true; }
          if (!next) return false;
          editCell(next); cards.get(next)?.editor.enter(forward,goal); return true;
        },
      });
      const preview = document.createElement('div'); preview.className = 'cell-preview'; preview.title = 'Click to edit Markdown';
      preview.onclick = event => {
        if (event.target.closest('a,button') || window.getSelection()?.toString()) return;
        if (event.shiftKey) focusCell(cell.key, true); else editCell(cell.key);
      };
      const expand = button('Collapsed cell · click to edit', () => editCell(cell.key)); expand.className = 'expand-cell';
      const meta = document.createElement('div'); meta.className = 'cell-meta';
      card.onfocus = () => { if (!selection.active || selection.focus !== cell.key || selection.mode !== 'cells') { selection.select(cell.key); renderSelection(); } };
      card.onclick = event => { if (event.target === card || event.target === body) focusCell(cell.key, event.shiftKey); };
      body.append(expand, preview, meta, results); card.append(rail, body, tools);
      const view = { card, gutter, toggle, editor, kind, label, run, up, down, collapse, merge, preview, expand, results, meta, previewSource:null, observations:{}, outputBlocks:{} };
      cards.set(cell.key, view); return view;
    }
    function renderCells() {
      const focused = document.activeElement;
      const focusedEditor = editorFor(focused);
      if (documentId !== notebook.state.id) { documentId = notebook.state.id; selection.reset(); for (const view of cards.values()) clearObservations(view, renderObservation); }
      physical.clear();
      notebook.state.cells.forEach((cell, index) => physical.set(cell.key, index));
      const cells = editable();
      selection.reconcile(cells.map(c => c.key));
      for (const [key, view] of cards) if (!selection.position(key)) { view.editor.destroy(); for(const rich of view.results.querySelectorAll('.rich-output'))rich.dispose?.();view.card.remove(); cards.delete(key); }
      const list = part('cells');
      list.querySelectorAll('.insertion').forEach(n => n.remove());
      let prior = null;
      for (const [position, cell] of cells.entries()) {
        const view = cards.get(cell.key) ?? createCard(cell);
        if (prior ? prior.nextElementSibling !== view.card : list.firstElementChild !== view.card) list.insertBefore(view.card, prior ? prior.nextSibling : list.firstChild);
        prior = view.card;
        view.gutter.textContent = String(position + 1).padStart(2, '0'); view.gutter.setAttribute('aria-label',`Select cell ${position + 1}`); view.kind.value = cell.kind;
        view.kind.setAttribute('aria-label', `Cell ${position + 1} kind`); view.editor.setLabel(`Cell ${position + 1} source`,view.results.id);
        view.editor.sync(cell.source,cell.kind,cell.editorSelection);
        view.run.setAttribute('aria-label', cell.kind === 'markdown' ? 'Render Markdown cell' : 'Run cell');
      }
      cells.forEach((cell, i) => list.insertBefore(insertion(i), cards.get(cell.key).card));
      list.append(insertion(cells.length));
      renderSelection(); renderResults();
      if (focused.isConnected && document.activeElement !== focused && !focusedEditor?.dom.hidden) focused.focus({preventScroll:true});
    }
    function showDependencies(index) {
      closeMenus();
      const result=notebook.result, cell=result?.model?.cells[index];
      const roots=new Set([cell?.output,...(cell?.expectations ?? [])].filter(Boolean));
      const testNumbers = new Map((cell?.expectations ?? []).map((name, i) => [name, i+1]));
      const items=result?.plan?.explanations?.filter(e=>roots.has(e.root)) ?? [];
      const content=$('dependencies-content'); content.replaceChildren();
      if (!items.length) content.textContent='Run or check the notebook to inspect this cell’s dependencies.';
      else {
        const nodes = new Map([...result.graph.definitions,...(result.graph.types ?? [])].map(d => [d.name, d]));
        for(const item of items) {
          const label=item.root===cell.output?'Output':`Test ${testNumbers.get(item.root)}`;
          const reason=document.createElement('p'); reason.textContent=`${label}: ${item.reason}`;
          const deps=document.createElement('pre'); deps.textContent=item.dependencies.map(name=>`${name}: ${(nodes.get(name)?.dependencies ?? []).join(', ') || 'no notebook dependencies'}`).join('\n');
          content.append(reason,deps);
        }
        const time=document.createElement('p');
        const stats=engineStats(result);
        time.textContent=`Last request: ${Math.round(stats.workerMs ?? 0)} ms in the worker · ${stats.evaluated} evaluations · ${stats.reused} reused.`;
        content.append(time);
        if (result.graph?.scope==='module') {const note=document.createElement('p');note.textContent='The compiler could not fully resolve this document’s dependencies, so any change re-runs every cell.';content.append(note);}
      }
      $('dependencies-dialog').showModal();
    }
    function openRename(index,position) {
      if (notebook.state.cells[index]?.kind!=='code') return;
      const d=symbolAt(notebook.result,index,position);
      if (!d) {notice('Run or check, then place the cursor on a top-level name to rename it.');return;}
      const guard=notebook.captureGuard();
      $('rename-name').value=d.name; $('rename-error').textContent='';
      $('rename-apply').onclick=()=>perform(async()=>{
        try {
          if (!notebook.isRevision(guard)) throw Error('The notebook changed. Close and reopen Rename.');
          await notebook.rename(index,position,$('rename-name').value);
          $('rename-dialog').close();
          editCell(notebook.state.cells[index].key);
        }
        catch(error){$('rename-error').textContent=error.message;}
      });
      $('rename-dialog').showModal();$('rename-name').select();
    }
    // Render only the observations requested by Roc. Retained values reuse
    // the original DOM handles, including interactive controls and charts.
    function paint(view, kind, action, content) {
      switch (action) {
        case 'clear': return renderObservation(view, kind, null);
        case 'retain': return renderObservation(view, kind, view.observations[kind], true);
        case 'preview': return renderObservation(view, kind, content(), true);
        case 'current': return renderObservation(view, kind, {...content(),epoch:notebook.widgetEpoch});
      }
    }
    function renderResults() {
      const plan = resultPlan(notebook, cards);
      const {result, indexed, transcript} = plan;
      const diagnostics = part('document-diagnostics');
      diagnostics.replaceChildren();
      for (const view of cards.values()) {
        for (const child of [...view.results.children]) if (!Object.values(view.outputBlocks).includes(child)) child.remove();
        if (view.meta.firstChild) view.meta.textContent = '';
      }
      const cellAt = index => cards.get(notebook.state.cells[index]?.key);
      const failures = plan.diagnostics ? result?.model?.diagnostics ?? [] : [];
      const diagnosticTexts = new Set();
      for (const d of failures.filter(isVisibleDiagnostic)) {
        const view = notebook.state.mode === 'notebook' ? cellAt(d.cell) : null;
        const place = d.location ? ` · ${d.scope === 'cell' ? 'line ' : 'source '}${d.location.line}:${d.location.column}` : '';
        const block = outputBlock(`${d.severity}: ${d.code}${place}`, d.message, 'diagnostic');
        if(d.location && (view || notebook.state.mode==='source')) {
          block.querySelector('.result-heading').append(button('Go to source',()=>{if(view) editCell(notebook.state.cells[d.cell].key);(view?.editor??sourceEditor).goTo(d.location.line,d.location.column,true);}));
        }
        (view?.results ?? diagnostics).append(block); diagnosticTexts.add(d.message);
      }
      for (const d of plan.diagnostics ? result?.evaluation?.diagnostics ?? [] : []) if (isVisibleDiagnostic(d) && !diagnosticTexts.has(d.message)) diagnostics.append(outputBlock(d.title ?? d.severity, d.message, 'diagnostic'));
      if (plan.failure && (result?.failure || result?.evaluation?.failure)) diagnostics.append(outputBlock('Run failed', result.failure ?? result.evaluation.failure, 'diagnostic'));
      const debugHeading = panelText.debug(result?.status, false);
      const failedHeading = panelText.debug(result?.status, true);
      let visibleNumber = 0;
      for (const [index, cell] of notebook.state.cells.entries()) {
        const view = cellAt(index); if (!view) continue;
        const analyzed = result?.model?.cells?.[index];
        const inferredId = analyzed?.id && !/(?:^|\s)id=/.test(cell.attributes) ? `id=${analyzed.id}` : '';
        const label = [`Cell ${++visibleNumber}`, inferredId, cell.attributes].filter(Boolean).join(' · ');
        if (view.label.textContent!==label) view.label.textContent=label;
        const row = plan.row(index);
        if (row.markdown) {
          view.preview.replaceChildren(renderMarkdown(plan.rendering.get(index)));
          view.previewSource = cell.source;
        } else if (row.fallback) {
          const fallback = document.createElement('div');
          fallback.className = 'markdown-fallback';
          fallback.textContent = cell.source;
          view.preview.replaceChildren(...(cell.source ? [fallback] : []));
          view.previewSource = cell.source;
        }
        const root = analyzed?.output;
        paint(view, 'value', row.value, () => {
          const value = indexed.values.get(root), type = indexed.definitions.get(root)?.type;
          return { heading:`Result${type ? ` · ${type}` : ''}`, text:value.text, display:value.display, root };
        });
        if (row.blocked) view.meta.textContent = 'Blocked by document diagnostics';
        if (row.error) {
          const error = indexed.errors.get(root);
          view.results.append(outputBlock('Output failed', error.failure ?? error.status, 'diagnostic'));
        }
        let target, failed;
        paint(view, 'tests', row.tests, () => {
          const tests = indexed.tests.get(index), failures = tests.filter(t => !t.passed);
          const locations = testLocations(cell.source, analyzed?.body_start, tests);
          target = locations.get(failures[0] ?? tests[0]);
          failed = failures.length > 0;
          return {
            heading: failed ? `Tests · ${failures.length} failed, ${tests.length-failures.length} passed` : `Tests · ${tests.length} passed`,
            text: tests.map(t => {
              const at = locations.get(t);
              return `${t.passed ? 'PASS' : 'FAIL'}${at ? ` · line ${at.line}:${at.column}` : ''}: ${t.message}`;
            }).join('\n'),
          };
        });
        view.outputBlocks.tests?.classList.toggle('diagnostic', !!failed);
        if (target) {
          const heading = view.outputBlocks.tests.querySelector('.result-heading');
          heading.append(button('Go to source', () => { editCell(cell.key); view.editor.goTo(target.line, target.column, true); }));
        }
        paint(view, 'debug', row.debug, () => ({
          heading: row.debugFailed ? failedHeading : debugHeading,
          text: indexed.events.get(index).map(e => `${e.kind}: ${e.message}`).join('\n'),
        }));
        if (row.imported) for (const saved of indexed.snapshots.get(index)) {
          view.results.append(outputBlock('Imported result · unverified', saved.text, 'unverified', saved.display));
        }
        if (row.importedDebug) {
          const lines = indexed.debug.get(index).map(e => `${e.kind}: ${e.message}`);
          view.results.append(outputBlock('Imported debug · unverified', lines.join('\n'), 'unverified'));
        }
        if (row.snapshot) {
          const snapshots = analyzed?.outputs ?? cell.outputs;
          view.results.append(outputBlock('Saved snapshot · unverified', snapshots.map(o => o.source).join('\n'), 'unverified'));
        }
      }
      const unassigned = transcript.filter(e => e.cell == null);
      if (unassigned.length) diagnostics.append(outputBlock('Notebook debug', unassigned.map(e => e.message).join('\n'), 'debug'));
      if (plan.sourceTests && result?.evaluation?.tests?.length) diagnostics.append(outputBlock('Tests',result.evaluation.tests.map(t=>`${t.passed?'PASS':'FAIL'}${t.location?` · source ${t.location.line}:${t.location.column}`:''}: ${t.message}`).join('\n'),result.evaluation.tests.some(t=>!t.passed)?'diagnostic':''));
      if (plan.sourceValues && result?.evaluation?.values?.length) diagnostics.append(outputBlock('Current results', result.evaluation.values.map(v => `${v.root}: ${v.text}`).join('\n')));
    }
    let resultsFrame;
    function deferResults() {
      if(resultsFrame)return;
      resultsFrame=requestAnimationFrame(()=>{resultsFrame=null;renderResults();});
    }
    function reflect(reason) {
      if (!notebook?.state) return;
      const s = notebook.state;
      for(const [block,isCurrent] of bindings) {
        if(!isCurrent()) removeRich(block);
        else if(reason==='input' || reason==='document') block.querySelector(':scope > .rich-output')?.syncInput?.(s.inputValues);
      }
      if (part('title').value !== s.title) part('title').value = s.title;
      part('auto').checked = s.autoRun;
      part('auto').disabled = notebook.manualRunRequired;
      part('auto').title = notebook.manualRunRequired ? 'Run the notebook before enabling automatic execution.' : '';
      // Run and Stop swap in one slot while the current operation is active,
      // and focus follows the control it was on.
      const focused = document.activeElement, busy = notebook.busy;
      part('run').hidden = busy; part('stop').hidden = !busy;
      if (busy && focused === part('run')) part('stop').focus({preventScroll:true});
      else if (!busy && focused === part('stop')) part('run').focus({preventScroll:true});
      const status = panelText.status(notebook.status, notebook.diagnosticsDeferred, s.autoRun);
      previousRun = status.stale;
      part('status').textContent = status.text;
      part('status').className = status.error ? 'error' : '';
      // Engine details describe the panel's last completed response.
      if (notebook.result?.workerMs != null) panel.lastResponse = notebook.result;
      part('engine-status').hidden = !panel.preferences.engineDetails; part('engine-status').textContent = engineDetails(panel.lastResponse);
      const save = panelText.save(localFiles.status(s), notebook.pendingInput?'Pending editor input · not saved':notebook.saveStatus);
      part('save-status').textContent = part('save-status').title = save.text;
      part('save-status').className = save.error ? 'error' : '';
      part('notebook').hidden = s.mode !== 'notebook'; part('source-pane').hidden = s.mode !== 'source';
      part('app-header').hidden = s.mode !== 'notebook';
      if (reason==='document') headerEditor.sync(s.preamble ?? '','code',s.headerSelection);
      if(s.mode==='notebook' && headerDocumentId!==s.id) {
        headerDocumentId=s.id;part('app-header').open=s.headerExpanded ?? false;
      }
      if (reason==='document' && s.mode === 'source') sourceEditor.sync(s.source,s.format==='roc'?'code':'markdown',s.editorSelection);
      // Raw edits can change cell boundaries; do not attach retained observations to
      // newly parsed cells merely because they occupy the same source positions.
      if (reason === 'edit' && s.mode === 'source') for (const view of cards.values()) clearObservations(view, renderObservation);
      if (reason === 'document') renderCells();
      switch (panelText.refresh(reason, notebook.result, notebook.automaticActive)) {
        case 'invalidate':
          for (const view of cards.values()) {
            for (const [kind, block] of Object.entries(view.outputBlocks)) markPrevious(block, kind);
          }
          deferResults();
          break;
        case 'defer':
          deferResults();
          break;
        case 'render':
          cancelAnimationFrame(resultsFrame); resultsFrame=null; renderResults();
          break;
      }
      if(!part('find-bar').hidden && searchSnapshot!==searchIdentity()){searchMatches=[];searchStatus('Searching…');clearTimeout(searchRefresh);searchRefresh=setTimeout(()=>updateFind(),120);}
    }
    const sourceEditor=new CellEditor(part('source'),{highlighter,
      label:'Roclet notebook source',delivery:()=>notebook.delivery(),
      onRejected:notice,onChange:(value,isComposing,positions,receipt)=>notebook.editSource(value,isComposing || composing,positions,receipt),
      onSelection:positions=>{if(notebook?.state) {notebook.selectSource(positions);}},
      onComposition,onConflict,
    });
    const headerEditor=new CellEditor(part('app-header-source'),{highlighter,label:'Roc app header',
      delivery:()=>notebook.delivery(),
      onRejected:notice,onChange:(value,isComposing,positions,receipt)=>notebook.editPreamble(value,isComposing || composing,positions,receipt),
      onFocus:()=>{notebook.finishEditing();selection.deactivate();renderSelection();},
      adjacent:(forward,goal)=>{
        const first = selection.adjacent(null, forward); if (!first) return false;
        notebook.finishEditing();editCell(first);cards.get(first)?.editor.enter(true,goal);return true;
      },
      onSelection:positions=>{if(notebook?.state){notebook.selectHeader(positions);}},
      onComposition,onConflict,
    });
    this.sourceEditor = sourceEditor; this.headerEditor = headerEditor;

    // Panel-scoped listeners. focusout and clipboard events bubble to the root;
    // keydown is capture-phase on the root so it runs before CodeMirror's own
    // handlers for targets inside this panel, after the page-level handler.
    root.addEventListener('focusin', () => onActivate(panel));
    root.addEventListener('pointerdown', () => onActivate(panel));
    root.addEventListener('focusout', event => {
      const editor = editorFor(event.target); if (!editor || !notebook.state) return;
      const { id, revision } = notebook.state;
      queueMicrotask(() => {
        // Ignore editor-internal focus changes, DOM moves and old blur events
        // delivered after another cell has already been edited.
        const action = blurPlan(selection, {
          same: notebook.state?.id === id && notebook.state?.revision === revision,
          connected: editor.dom.isConnected, inside: editor.dom.contains(document.activeElement),
          current: cards.get(selection.focus)?.editor === editor,
          collapsed: notebook.state?.cells[cellIndex(selection.focus)]?.collapsed,
        });
        if (action === 'ignore') return;
        notebook.finishEditing();
        if (action === 'collapse') {
          selection.mode = 'cells';
          renderSelection();
        }
      });
    });
    part('title').oninput = () => notebook.setTitle(part('title').value);
    part('run').onclick = () => perform(() => notebook.run()); part('stop').onclick = () => notebook.stop();
    part('auto').onchange = () => notebook.setAuto(part('auto').checked);
    part('app-header').ontoggle=()=>{
      if(!notebook?.state || notebook.state.mode!=='notebook')return;
      notebook.expandHeader(part('app-header').open);
      if(part('app-header').open)headerEditor.view.requestMeasure();
    };
    part('back-notebook').onclick = () => this.setMode('notebook');
    for(const id of ['find-query','replace-query','find-case','find-regex'])part(id).oninput=()=>updateFind();
    part('find-close').onclick=closeFind;part('find-prev').onclick=()=>stepFind(-1);part('find-next').onclick=()=>stepFind(1);
    part('replace-next').onclick=()=>replaceFind(false);part('replace-all').onclick=()=>replaceFind(true);
    // The panel owns the DOM observations. Editor.shortcut decides which
    // command, if any, runs before CodeMirror or the browser sees the key.
    const shortcuts = [
      null, 'closeFind', 'previousMatch', 'nextMatch', 'blurSource', 'closeMenu',
      'focusHeader', 'firstCell', 'editHeader', 'focusCell', 'undo', 'redo', 'run',
      'split', 'runCell', 'advance', 'insertAndRun', 'selectAll', 'merge', 'moveUp',
      'moveDown', 'edit', 'above', 'below', 'remove', 'help',
    ];
    root.addEventListener('keydown', event => {
      if (!notebook.state || panel.loading || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      const target = event.target, card = target.closest?.('.cell'), editor = editorFor(target);
      const find = part('find-bar'), inNotebook = notebook.state.mode === 'notebook' && part('notebook').contains(target);
      const modifiers = (event.metaKey || event.ctrlKey ? 1 : 0) | (event.shiftKey ? 2 : 0)
        | (event.altKey ? 4 : 0) | (event.isComposing || composing || event.keyCode === 229 ? 8 : 0);
      const surface = editor === sourceEditor ? 2 : editor === headerEditor ? 3 : editor ? 1 : 0;
      const hit = (inNotebook ? 1 : 0) | (card ? 2 : 0)
        | (target.closest?.('details[open],button,summary,select') ? 4 : 0) | (textTarget(target) ? 8 : 0)
        | (target === part('app-header').querySelector('summary') ? 16 : 0)
        | (find.contains(target) ? 32 : 0) | (target.closest?.('.cm-search') ? 64 : 0);
      const state = (selection.mode === 'cells' ? 1 : 0) | (selection.keys.length ? 2 : 0)
        | (selection.focus === selection.keys[0] ? 4 : 0) | (find.hidden ? 0 : 8) | (editor?.completion ? 16 : 0);
      const command = shortcuts[editorDecision(9, modifiers, surface, hit, state, 0, event.key.toLowerCase())];
      if (!command) return;
      event.preventDefault();
      event.stopPropagation();
      switch (command) {
        case 'closeFind': return closeFind();
        case 'previousMatch': case 'nextMatch': return stepFind(command === 'previousMatch' ? -1 : 1);
        case 'blurSource': notebook.finishEditing(); return sourceEditor.element.blur();
        case 'closeMenu': return editor.closeCompletion();
        case 'focusHeader': return focusHeader();
        case 'firstCell': return focusCell(selection.keys[0]);
        case 'editHeader': return editHeader();
        case 'focusCell': return focusCell(card?.dataset.key ?? selection.focus);
        case 'undo': case 'redo':
          notebook.undo(command === 'redo', { editing: !!editor });
          if (!editor) focusCell(selection.focus);
          return;
        case 'run': return void perform(() => notebook.run());
        case 'split': return void perform(() => splitCell(card.dataset.key));
        case 'runCell': case 'advance': case 'insertAndRun':
          return void perform(() => runCell(card.dataset.key, command === 'advance', command === 'insertAndRun'));
        case 'selectAll':
          selection.all(); renderSelection(); cards.get(selection.focus)?.card.focus();
          return;
        case 'merge': return void perform(() => mergeCells(selection.selected));
        case 'moveUp': case 'moveDown':
          selection.move(command === 'moveUp' ? -1 : 1, event.shiftKey);
          return focusCell(selection.focus, true);
        case 'edit': return editCell(selection.focus);
        case 'above': case 'below': return void perform(() => insertAtSelection(command === 'below'));
        case 'remove': return removeCells(selection.selected);
        case 'help': return showHelp();
      }
    }, true);
    const claimClipboard = event => event.clipboardData && ownsClipboard(selection, {
      loading: panel.loading, notebook: notebook.state?.mode === 'notebook',
      inside: part('notebook').contains(event.target),
      native: textTarget(event.target) || !!event.target.closest?.('details,button,a'),
      paste: event.type === 'paste', text: !!window.getSelection()?.toString(),
    });
    for (const action of ['copy','cut']) root.addEventListener(action, event => {
      if (!claimClipboard(event)) return;
      const keys = selection.selected, picked = new Set(keys), cells = editable().filter(c => picked.has(c.key)), encoded = encodeCells(cells);
      try {
        // A plain-text envelope also preserves boundaries in browsers that strip custom MIME data.
        event.clipboardData.setData('text/plain', encoded);
        try { event.clipboardData.setData(cellMime, encoded); } catch { /* text/plain is sufficient */ }
        event.preventDefault(); event.stopPropagation(); if (action === 'cut') removeCells(keys);
        part('selection-status').textContent = panelText.clipboard(action, cells.length);
      } catch { notice('The clipboard could not be written. The cells were kept.'); }
    });
    root.addEventListener('paste', event => {
      if (!claimClipboard(event)) return;
      const structured = event.clipboardData.getData(cellMime), text = structured || event.clipboardData.getData('text/plain');
      if (!text) return;
      event.preventDefault(); event.stopPropagation(); void perform(() => {
        const additions = decodeCells(text, !!structured); if (!additions.length) return;
        insertCells(selection.past, additions);
      });
    });

    // Commands for the page header, which routes them to the active panel.
    this.render = reflect;
    this.focusSelection = () => { if (notebook.state.mode === 'notebook') focusCell(selection.focus); else sourceEditor.focus(); };
    this.editSelection = () => editCell(selection.focus);
    this.prepareInsertion = async () => {
      notebook.finishEditing();
      await notebook.mode('notebook');
      if (notebook.state.mode !== 'notebook') throw Error('Resolve the source errors before inserting a cell.');
    };
    this.insertionPosition = () => selection.past;
    this.insertCell = kind => perform(async () => { await this.prepareInsertion(); closeMenus(); insertAtSelection(true,kind); });
    this.insertSnippet = (snippet,urls,position) => {
      const recipe=prepareSnippet(notebook.state,snippet,urls), cell=makeCell('code',recipe.source);
      checkInsertion(notebook.state.cells,[cell]);
      notebook.replaceCells(notebook.state.cells.toSpliced(insertionIndex(notebook.state.cells,position),0,cell),recipe.preamble);
      editCell(cell.key);
      if(recipe.selection)cards.get(cell.key)?.editor.selectMatch(recipe.selection.anchor,recipe.selection.head);
    };
    this.find = findNotebook;
    this.undo = redo => { notebook.undo(redo); this.focusSelection(); };
    this.setMode = mode => perform(async () => {
      await notebook.mode(mode);
      if (mode === 'source') sourceEditor.focus(); else if (notebook.state.mode === 'notebook') focusCell(selection.focus);
    });
    // Parse and render the panel's first document, including its equations,
    // before showing it. Only then may automatic evaluation (and so external
    // package downloads) start. A panel without a document is shown as is.
    this.reveal = async ({ schedule = true } = {}) => {
      if (!panel.loading) return;
      try {
        if (notebook.state) {
          const parsed = notebook.result?.model ? notebook.result : await notebook.inspect('parse');
          notebook.hydrate(parsed);
          notebook.publish(parsed); reflect('document'); reflect('result');
          if (root.querySelector('.roclet-math')) {
            await settleMathStyles();
            // KaTeX embeds its fonts, but their decoding can still change the
            // initial equation layout.
            root.getBoundingClientRect(); await document.fonts.ready;
          }
          sourceEditor.view.requestMeasure(); headerEditor.view.requestMeasure();
          for (const view of cards.values()) view.editor.view.requestMeasure();
          await new Promise(requestAnimationFrame);
        }
      } finally {
        root.inert = false; root.dataset.loading = 'false';
        if (schedule) notebook.resumeScheduling();
      }
    };
    const flush = () => { if (document.hidden) void notebook.flushEdits(); };
    const pageHide = () => void notebook.flushEdits();
    window.addEventListener('pagehide',pageHide);
    document.addEventListener('visibilitychange',flush);
    this.disposeEditors = () => { window.removeEventListener('pagehide',pageHide); document.removeEventListener('visibilitychange',flush); cancelAnimationFrame(resultsFrame);titleSize.disconnect(); searchWorker?.terminate();clearTimeout(searchTimer);clearTimeout(searchRefresh);searchGeneration++; sourceEditor.destroy(); headerEditor.destroy(); for (const view of cards.values()) {view.editor.destroy();for(const rich of view.results.querySelectorAll('.rich-output'))rich.dispose?.();} };
  }
  get title() { return this.notebook.state?.title || 'Untitled'; }
  get loading() { return this.root.dataset.loading === 'true'; }
  // Labels and live regions set by the workbench. Background panels do not
  // announce their status; the active one does.
  present({ label, titleLabel, active, two, mode }) {
    const root = this.root;
    root.setAttribute('aria-label', label); root.dataset.active = String(active); root.dataset.selected = String(!two || active);
    if (mode === 'tabs') root.setAttribute('role', 'tabpanel'); else root.removeAttribute('role');
    this.part('title-label').textContent = titleLabel;
    this.part('close-panel').hidden = !two;
    for (const name of ['status', 'save-status', 'selection-status']) this.part(name).setAttribute('aria-live', active || !two ? 'polite' : 'off');
  }
  focus() { if (this.notebook.state) this.focusSelection(); else this.part('title').focus(); }
  dispose() { this.disposeEditors(); Notebook.prototype.dispose.call(this.notebook); }
}
