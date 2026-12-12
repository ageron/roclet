// Panel layout for the notebook editor: one or two notebook panels, which one
// is active, the URL that restores them, and the rule that a draft is open in
// at most one panel. Everything here is plain logic over the DOM or the panel
// objects it is given, so Node tests can import it.
import { newDraft, validDraft, independentCopy, openedDraft } from './edit-model.mjs';
import {attachment} from './attachments.mjs';
import {loadGist} from './gist.mjs';
import {workbench as decide, transform} from './roc.mjs';

const OPEN = 0, LAYOUT = 1, CLOSE = 2, STATUS = 3;
const REMOVE = 0, PROMOTE = 1, WARN_RIGHT = 2, WARN_LEFT = 3, READ_RIGHT = 4;
const PENDING = 0, SAFE = 1, FAILED = 2, STALE = 3;
const TITLE = 0, UNSAVED = 1, BUSY = 2, ATTENTION = 3, SLOT = 4;

// Curated bundled examples and revision-pinned Gists; query parameters select only these names.
export const examples = new Map([
  ['reactivity', ['../demos/01-reactivity.roc', 'A result before its ingredients.roc']],
  ['coding-puzzle', ['../demos/02-coding-puzzle.roc', 'Coding puzzle: longest streak.roc']],
  ['rich-outputs', ['../demos/03-rich-outputs.roc', 'Rich Outputs and Widgets.roc']],
  ['plume-charts', ['../demos/04-plume-charts.roc', 'Plot a wave with Plume.roc']],
  ['csv-attachments', ['../demos/05-csv-attachments.roc', 'A café sales report from a CSV attachment.roc', [{path:'data/cafe-sales.csv',url:'../demos/data/cafe-sales.csv'}]]],
  ['meeting-windows', ['../demos/06-meeting-windows.roc', 'Finding room for a design review.roc']],
  ['gist-garden', ['https://gist.github.com/lukewilliamboswell/ab17cb796239be901ec0436f919d39bb/e18a658e1aab0e79a4467143ac714c5aedec3c55', 'A garden plan from a Gist.roc']],
]);
export const exampleTitle = name => examples.get(name)?.[1].replace(/\.roc$/, '');

// The right slot is named in the URL: a draft id, `new`, or `example:<name>`.
// One-panel URLs (`notebook`, `new`, `example`, `publication`) are unchanged.
export function parseSlot(value) {
  const kind = transform(SLOT, value ?? '');
  if (kind === 'empty') return null;
  if (kind === 'new') return { fresh: true };
  if (kind === 'example') {
    const name = value.slice('example:'.length);
    return examples.has(name) ? { example: name } : { error: `Unknown example “${name}”.` };
  }
  return { id: value };
}
export function parseLayout(href) {
  const params = new URL(href).searchParams;
  return {
    left: { id: params.get('notebook'), fresh: params.get('new') === '1', example: params.get('example'), publication: params.get('publication') },
    right: parseSlot(params.get('right')),
  };
}
// While two panels are open the URL names both drafts, so a reload restores
// them; with one panel the slot parameters are removed, as before.
export function layoutUrl(href, { left = null, right = null } = {}) {
  const url = new URL(href);
  for (const name of ['notebook', 'new', 'example', 'publication', 'right', 'gist', 'gistFile']) url.searchParams.delete(name);
  if (left && right) { url.searchParams.set('notebook', left); url.searchParams.set('right', right); }
  return url.pathname + url.search + url.hash;
}
// A draft may be open in at most one panel: two editable copies of one record
// would either overwrite each other or fail each other's saves.
export function openDecision(openIds, slot, id) {
  const other = slot === 'left' ? 'right' : 'left';
  const action = decide(OPEN, id != null, openIds[slot] === id, openIds[other] === id);
  if (action === 1) return { action: 'noop' };
  if (action === 2) return { action: 'refuse', other };
  return { action: 'open' };
}
// Tabs read “Roclet: <title>”, naming both notebooks while two are open.
export function documentTitle(titles) {
  return transform(TITLE, titles.map(title => title || 'Untitled').join(' | '));
}
// The compact tab shows a panel's state without its status bar. A Notebook
// reports its current operation as `busy`; plain summaries use the wording.
export function statusDot({ status = '', saveStatus = '', busy } = {}) {
  const dot = decide(STATUS, !!transform(UNSAVED, saveStatus), busy ?? !!transform(BUSY, status), !!transform(ATTENTION, status));
  return [
    { state: 'idle', label: '' }, { state: 'running', label: 'running' },
    { state: 'attention', label: 'needs attention' }, { state: 'unsaved', label: 'not saved' },
  ][dot];
}

// Every panel element carries data-part. The primary panel keeps the legacy
// ids (prefix ''), which existing contracts and probes rely on; a second panel
// gets the same names behind its own prefix. Panel code never uses the ids.
export const partId = (prefix, name) => `${prefix}${name}`;
export function assignPanelIds(root, prefix) {
  for (const node of root.querySelectorAll('[data-part]')) node.id = partId(prefix, node.dataset.part);
  for (const node of root.querySelectorAll('[data-for]')) node.htmlFor = partId(prefix, node.dataset.for);
  return root;
}
export function clonePanel(template, prefix) {
  const root = template.content.firstElementChild.cloneNode(true);
  return assignPanelIds(root, prefix);
}

// The numbers the Dependencies & timing dialog and the status bar show for a
// panel's last completed response.
export function engineStats(result) {
  const values = result?.evaluation?.values ?? [];
  return {
    workerMs: result?.workerMs ?? null,
    evaluated: result?.evaluation?.evaluated_roots?.length ?? 0,
    reused: result?.plan?.reused?.length ?? values.filter(value => value.reused).length,
    memoryBytes: result?.transportMetrics?.memoryBytes ?? null,
  };
}
export function engineDetails(result) {
  if (result?.workerMs == null) return '—';
  const stats = engineStats(result);
  const parts = [`worker ${Math.round(stats.workerMs)} ms`, `${stats.evaluated} evaluated`, `${stats.reused} reused`];
  const timing=result.interaction;
  if(timing?.drawnAt!=null)parts.push(`output ${Math.round(timing.drawnAt-timing.receivedAt)} ms`);
  if (stats.memoryBytes) parts.push(`${Math.round(stats.memoryBytes / (1024 * 1024))} MiB`);
  return parts.join(' · ');
}
// Owns the panel slots (panels[0] is the left, primary panel and never moves;
// panels[1] is the optional right panel), the active panel and the URL. The
// page supplies createPanel, which builds a NotebookPanel in the DOM.
export class Workbench {
  constructor({ createPanel, store, onChange = () => {}, onLayout = () => {}, narrow = null, history = globalThis.history, location = globalThis.location, document: page = globalThis.document, fetch = globalThis.fetch?.bind(globalThis) }) {
    Object.assign(this, { createPanel, store, onChange, onLayout, narrow, history, location, page, fetch });
    this.panels = []; this.active = null; this.holdScheduling = false;
    this.opening = new Map();
    this.resize = () => this.layout();
    narrow?.addEventListener?.('change', this.resize);
  }
  get left() { return this.panels[0] ?? null; }
  get right() { return this.panels[1] ?? null; }
  panel(slot) { return slot === 'left' ? this.left : this.right; }
  slotOf(panel) { return panel === this.left ? 'left' : 'right'; }
  ids() { return { left: this.left?.notebook.state?.id ?? null, right: this.right?.notebook.state?.id ?? null }; }
  get mode() { return ['single','tabs','columns'][decide(LAYOUT, this.panels.length, this.narrow?.matches)]; }
  async addPanel(slot) {
    if (this.panel(slot)) return this.panel(slot);
    if (slot === 'right' && !this.left) throw new Error('Open the left notebook first.');
    // Each panel saves through its own DraftStore instance, so even a bypassed
    // same-notebook check surfaces as the existing conflict message.
    const store = slot === 'left' ? this.store : await this.store.fork();
    if (this.disposed || this.panel(slot)) {
      if (store !== this.store) store.close?.();
      if (this.disposed) throw new DOMException('Workbench closed', 'AbortError');
      return this.panel(slot);
    }
    const panel = this.createPanel({ slot, prefix: slot === 'left' ? '' : 'right-', store, onActivate: target => this.activate(target), onChange: (target, reason) => this.changed(target, reason) });
    panel.slot = slot; this.panels.push(panel); this.active ??= panel;
    this.layout();
    return panel;
  }
  activate(panel) {
    if (!panel || panel === this.active || !this.panels.includes(panel)) return;
    this.active = panel; this.layout(); this.onChange(panel, 'activate');
  }
  changed(panel, reason) {
    if (this.disposed || !this.panels.includes(panel)) return;
    this.layout();
    if (reason === 'document') this.writeUrl();
    if (panel === this.active) this.onChange(panel, reason);
  }
  layout() {
    const two = this.panels.length === 2, mode = this.mode;
    for (const panel of this.panels) {
      const name = this.slotOf(panel) === 'left' ? 'Left' : 'Right', active = panel === this.active;
      panel.present?.({ two, mode, active,
        label: two ? `${name} notebook: ${panel.title}${active ? ', active' : ''}` : `Notebook: ${panel.title}`,
        titleLabel: two ? `${name} notebook title` : 'Document title' });
    }
    if (this.page) this.page.title = documentTitle(this.panels.filter(panel => panel.notebook.state).map(panel => panel.title));
    this.onLayout(this);
  }
  writeUrl() {
    const ids = this.ids();
    if (this.panels.length === 2 && ids.left && ids.right) this.replaceUrl(ids);
  }
  // The URL is a convenience for reloading; documents without one (srcdoc
  // test frames) keep theirs.
  replaceUrl(ids) {
    if (!/^(https?|file):/.test(this.location?.href ?? '')) return;
    this.history?.replaceState(null, '', layoutUrl(this.location.href, ids));
  }
  // Every path that opens a document in a panel comes through here. A new
  // panel stays in its loading state until its first document is rendered.
  async open(slot, request, options = {}) {
    const id = request.id ?? request.record?.id;
    // Reserve both the slot and the requested document before the first
    // asynchronous store access. Live ids alone miss two concurrent opens.
    if (this.opening.has(slot) || openDecision(Object.fromEntries(this.opening), slot, id).action === 'refuse') {
      (this.panel(slot) ?? this.left)?.notice('A notebook is still opening. Try again when it finishes.');
      return;
    }
    this.opening.set(slot, id);
    try { return await this.#open(slot, request, id, options); }
    finally { this.opening.delete(slot); }
  }
  async #open(slot, request, id, { focus = true }) {
    let panel = this.panel(slot);
    const created = !panel;
    if (id != null) {
      const decision = openDecision(this.ids(), slot, id);
      if (decision.action === 'noop') { this.activate(panel); return panel; }
      if (decision.action === 'refuse') { panel ??= await this.addPanel(slot); this.refuse(panel, decision.other); await this.reveal(panel); return panel; }
    }
    panel ??= await this.addPanel(slot);
    try { await this.load(panel, request); }
    catch (error) { if (error.name !== 'AbortError') (panel.report ?? (e => panel.notice(e.message))).call(panel, error); }
    if (!this.panels.includes(panel) || this.disposed) return;
    await this.reveal(panel);
    if (!this.panels.includes(panel) || this.disposed) return;
    this.layout(); this.writeUrl();
    if (created && focus) { this.activate(panel); panel.focus(); }
    return panel;
  }
  async reveal(panel) {
    // While the page itself is starting, evaluation waits for the whole page.
    try { await panel.reveal?.({ schedule: !this.holdScheduling }); }
    catch (error) { if (error.name !== 'AbortError') panel.notice(error.message); }
  }
  // Browser handles outlive a dialog or a tab. Revalidate the Roc ticket
  // at commit time, even after a same-id reopen or discard.
  guard(panel) {
    const stamp = panel.notebook.captureGuard();
    return () => {
      if (this.disposed || !this.panels.includes(panel) || !panel.notebook.isRevision(stamp)) {
        throw new DOMException('The notebook changed. Try again.', 'AbortError');
      }
    };
  }
  async load(panel, request) {
    const notebook = panel.notebook, current = !!notebook.state, check = this.guard(panel);
    if (request.id != null) {
      if (!current) return notebook.initialize({ id: request.id });
      const record = await panel.store.get(request.id);
      check();
      if (!validDraft(record)) throw new Error('This notebook is unavailable in this browser.');
      return notebook.replace(record);
    }
    if (request.record) return current ? notebook.replace(request.record) : notebook.initialize({ record: request.record });
    if (request.fresh) return current ? notebook.replace(newDraft()) : notebook.initialize({ fresh: true });
    if (request.example) {
      const entry = examples.get(request.example);
      if (!entry) throw new Error('Unknown example.');
      if (entry[0].startsWith('https://gist.github.com/')) {
        const record = await loadGist(entry[0], {fetch:this.fetch});
        check();
        record.title = exampleTitle(request.example);
        if (current) await notebook.replace(record); else await notebook.initialize({record});
        await notebook.mode('notebook');
        panel.notice('Opened a copy of the Gist with its relative Roc package and planting notes. Press Run to compute results. Copy the original link from File → Export & share.');
        return;
      }
      const response = await this.fetch(entry[0]);
      if (!response.ok) throw new Error('Example is unavailable.');
      const source = await response.text();
      if(entry[2]) {
        const record=openedDraft(source,entry[1]);
        record.attachments=await Promise.all(entry[2].map(async file=>{
          const response=await this.fetch(file.url);if(!response.ok)throw new Error('Example attachment is unavailable.');
          return attachment(file.path,await response.blob());
        }));
        check();
        if(current)await notebook.replace(record);else await notebook.initialize({record});
        await notebook.mode('notebook');
        panel.notice('Opened an editable notebook with its CSV attachment. Use File → Attachments to inspect or replace the data.');
        return;
      }
      check();
      if (current) await notebook.open(source, entry[1]);
      else { await notebook.initialize({ record: openedDraft(source, entry[1]) }); await notebook.mode('notebook'); }
      panel.notice('Opened your own editable copy. Download a copy to keep your changes.');
      return;
    }
    throw new Error('Nothing to open.');
  }
  refuse(panel, otherSlot) {
    const other = this.panel(otherSlot), checkSource = this.guard(other), checkTarget = this.guard(panel);
    panel.notice(`This notebook is already open in the ${otherSlot} panel. A notebook can be open in only one panel at a time.`, [
      ['Go to it', () => { checkSource(); this.activate(other); other.focus(); }],
      ['Open an independent copy here', async () => {
        checkSource();
        checkTarget();
        await this.open(this.slotOf(panel), {record:independentCopy(other.notebook.state)});
      }],
    ]);
  }
  // Both panels stay mounted until the last asynchronous read succeeds.
  // Each receipt, including explicit discard, protects one revision only.
  async close(slot, { discard = new Map() } = {}) {
    const left = this.left, right = this.right;
    if (!right) return false;
    const promote = slot === 'left' && !!right.notebook.state;
    const protect = panel => {
      const {notebook} = panel;
      const skipped = discard.has(panel) && notebook.isCurrent(discard.get(panel));
      const pending = !notebook.state || skipped || notebook.keep();
      // keep starts a new save synchronously. Take its stamp before yielding.
      return {notebook, pending, stamp:notebook.captureGuard()};
    };
    const origin = protect(right), destination = promote ? protect(left) : null;
    const [rightSafe, leftSafe] = await Promise.all([origin.pending, destination?.pending]);
    const receipt = (request, safe) => !request.notebook.isCurrent(request.stamp) ? STALE : safe ? SAFE : FAILED;
    const action = loaded => decide(CLOSE, !promote ? 0 : loaded ? 2 : 1,
      receipt(origin, rightSafe), destination ? receipt(destination, leftSafe) : PENDING);
    if (this.right !== right || this.left !== left) return false;
    let step = action(false), record;
    if (step === READ_RIGHT) {
      record = await left.store.get(right.notebook.state.id);
      if (this.right !== right || this.left !== left) return false;
      step = action(true);
    }
    if (step === WARN_RIGHT) return this.closeRefused(right, slot, discard, origin.stamp);
    if (step === WARN_LEFT) return this.closeRefused(left, slot, discard, destination.stamp);
    if (step === PROMOTE) {
      if (!validDraft(record) || record.id !== right.notebook.state.id) throw new Error('The right notebook is unavailable in this browser.');
      // replace(discard) and initialize(record) install the record synchronously.
      const installed = left.notebook.state
        ? left.notebook.replace(record, {discard:true})
        : left.notebook.initialize({record});
      this.remove(right);
      await installed;
    } else if (step === REMOVE) {
      this.remove(right);
    } else {
      right.notice('A notebook changed while closing. Review the latest edits and try again.');
      return false;
    }
    this.replaceUrl({});
    left.focus();
    return true;
  }
  closeRefused(panel, slot, discard, stamp) {
    const name = this.slotOf(panel);
    panel.notice(`The ${name} notebook could not be saved, so the ${slot} panel stays open. ${panel.notebook.saveStatus}`, [
      ['Download a copy', () => panel.download?.()],
      ['Close without saving (discards unsaved changes in this tab)', () => {
        if (!this.panels.includes(panel) || !panel.notebook.isCurrent(stamp)) {
          panel.notice('The notebook changed since this warning. Review the latest edits and try again.');
          return false;
        }
        return this.close(slot, {discard:new Map(discard).set(panel, stamp)});
      }],
    ]);
    this.activate(panel);
    return false;
  }
  remove(panel) {
    this.panels = this.panels.filter(item => item !== panel);
    if (this.active === panel) this.active = this.left;
    panel.dispose(); panel.root?.remove();
    if (panel.store !== this.store) panel.store.close?.();
    this.layout(); this.onChange(this.active, 'activate');
  }
  unsaved() { return this.panels.some(panel => panel.notebook.state && !panel.notebook.savedCurrent); }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.narrow?.removeEventListener?.('change', this.resize);
    for (const panel of this.panels) { panel.dispose(); if (panel.store !== this.store) panel.store.close?.(); }
  }
}

// Per-viewer preferences are stored like the theme; storage may be unavailable.
export const engineDetailsKey = 'roclet.engine-details';
export function readPreference(storage, key, fallback = false) {
  try { const value = storage?.getItem(key); return value == null ? fallback : value === 'true'; } catch { return fallback; }
}
export function writePreference(storage, key, value) {
  try { storage?.setItem(key, String(value)); } catch { /* The preference then applies to this page only. */ }
}
