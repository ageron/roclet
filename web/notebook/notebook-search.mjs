import {cells} from '../ports/roc.mjs';

// Each panel owns at most one regex worker. Only apply its offsets to the
// revision and editor surface that produced them. A save can finish meanwhile.
export function notebookSearch({notebook, part, editable, editorFor, restoreFocus}) {
  const bar = part('find-bar'), query = part('find-query');
  let worker, timer, guard, mode, replacement;
  let matches = [], index = -1;

  const sources = () => notebook.state.mode === 'source'
    ? [{key:null, source:notebook.state.source}]
    : editable().map(({key, source}) => ({key, source}));
  const current = () => mode === notebook.state.mode && notebook.isRevision(guard);

  function cancel() {
    clearTimeout(timer);
    worker?.terminate();
    worker = null;
  }
  function status(message) {
    part('find-results').textContent = message ?? (matches.length ? `${index + 1} of ${matches.length}` : 'No matches');
    for (const id of ['find-prev', 'find-next', 'replace-next', 'replace-all']) part(id).disabled = !matches.length;
  }
  function reveal() {
    const match = matches[index];
    if (!match) return;
    const focused = document.activeElement;
    const editor = editorFor(match.key);
    editor?.selectMatch(match.from, match.to);
    editor?.dom.scrollIntoView({block:'nearest'});
    if (bar.contains(focused)) focused.focus({preventScroll:true});
    status();
  }
  function update(preferred) {
    if (bar.hidden) return;
    cancel();
    matches = [];
    index = -1;
    mode = notebook.state.mode;
    guard = notebook.captureGuard();
    if (!query.value) return status('Enter text to find');
    if (notebook.pendingInput) { guard = null; return status('Finish editing to search'); }
    status('Searching…');
    const request = worker = new Worker(new URL('./notebook-search-worker.mjs', import.meta.url), {type:'module'});
    function fail(message) {
      if (worker !== request) return;
      cancel();
      status(message);
    }
    timer = setTimeout(() => fail('Search took too long. Try a simpler expression.'), 1500);
    request.onerror = () => fail('Search could not start. Please reload and try again.');
    request.onmessage = ({data}) => {
      if (worker !== request) return;
      cancel();
      if (!current()) return update();
      if (data.error) return status(data.error);
      matches = data.matches;
      index = matches.length ? 0 : -1;
      if (preferred) {
        const positions = new Map(sources().map((c, i) => [c.key, i]));
        const cell = positions.get(preferred.key) ?? -1;
        const next = matches.findIndex(m => positions.get(m.key) > cell || (m.key === preferred.key && m.from >= preferred.from));
        if (next >= 0) index = next;
      }
      status();
      if (bar.contains(document.activeElement)) reveal();
    };
    replacement = part('replace-query').value;
    request.postMessage({sources:sources(), query:query.value, caseSensitive:part('find-case').checked,
      regex:part('find-regex').checked, replacement});
  }
  function refresh() {
    if (bar.hidden || current()) return;
    cancel();
    matches = [];
    if (notebook.pendingInput) {
      guard = null;
      return status('Finish editing to search');
    }
    status('Searching…');
    timer = setTimeout(update, 120);
  }
  function step(backwards) {
    if (!current()) return update();
    if (!matches.length) return;
    index = cells(111, 1, matches.length, index, +backwards)[0];
    reveal();
  }
  function replace(all) {
    if (!current()) return update();
    if (!matches.length) return;
    const hit = matches[index];
    if (!all && !hit.single) return status('Replacement exceeds the 256 KiB notebook limit.');
    notebook.replaceMatches(replaceMatches(sources(), all ? matches : [hit], replacement));
    update(all ? null : {key:hit.key, from:hit.from + hit.length + Number(hit.from === hit.to)});
  }
  function open() {
    bar.hidden = false;
    query.focus();
    query.select();
    update();
  }
  function close() {
    bar.hidden = true;
    cancel();
    matches = [];
    restoreFocus();
  }
  for (const id of ['find-query','replace-query','find-case','find-regex']) part(id).oninput = () => update();
  part('find-close').onclick = close;
  part('find-prev').onclick = () => step(true);
  part('find-next').onclick = () => step(false);
  part('replace-next').onclick = () => replace(false);
  part('replace-all').onclick = () => replace(true);
  return {open, close, step, refresh, dispose:cancel};
}

// Matches arrive in document order, so even a replace-all with thousands of
// hits in one cell copies each unchanged slice just once.
export function replaceMatches(sources, matches, replacement) {
  const result = new Map(sources.map(({key, source}) => [key, source]));
  let current, source, parts, offset;
  function finish() {
    if (parts) result.set(current, parts.concat(source.slice(offset)).join(''));
  }
  for (const {key, from, to, parts:ranges} of matches) {
    if (!parts || current !== key) {
      finish();
      current = key;
      source = result.get(key);
      parts = [];
      offset = 0;
    }
    parts.push(source.slice(offset, from));
    for (let i=0; i<ranges.length; i+=3) {
      const text = ranges[i] ? replacement : source;
      parts.push(text.slice(ranges[i+1], ranges[i+2]));
    }
    offset = to;
  }
  finish();
  return result;
}
