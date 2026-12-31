import { defineEffect, defineSubscription, mount, WireWriter } from '../joy-runtime.mjs';
import { byText } from '../shared/ordering.mjs';
import { DraftStore } from '../storage/edit-store.mjs';
import { serverProjectReady } from '../files/server-project.mjs';

const store = new DraftStore();
const dates = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const draftSummary = record => {
  const updated = new Date(record.updatedAt);
  const hasDate = Number.isFinite(updated.getTime());
  return {
    id: record.id,
    title: record.title,
    version_one: record.schema === 1,
    has_cells: Array.isArray(record.cells),
    edited: hasDate ? `Edited ${dates.format(updated)}` : '',
    date_time: hasDate ? updated.toISOString() : '',
  };
};

function writeList(writer, items, writeItem) {
  writer.u32(items.length);
  for (const item of items) writeItem(writer, item);
  return writer;
}

export function registerHomeEffects() {
  defineEffect('roclet/home/list_recents', async (_args, host) => {
    const records = (await store.list())
      .filter(record => typeof record?.id === 'string' && typeof record.title === 'string')
      .map(draftSummary);
    host.signal.throwIfAborted();
    return writeList(new WireWriter(), records, (w, r) =>
      w.str(r.id).str(r.title).bool(r.version_one).bool(r.has_cells).str(r.edited).str(r.date_time));
  });

  defineSubscription('roclet/home/refresh', (_args, _host, emit) => {
    const refresh = () => emit(new WireWriter());
    addEventListener('pageshow', refresh);
    addEventListener('focus', refresh);
    return () => {
      removeEventListener('pageshow', refresh);
      removeEventListener('focus', refresh);
    };
  });

  defineEffect('roclet/home/remove_recent', async args => {
    await store.removeFromRecents(args.str());
    return new WireWriter();
  });

  defineEffect('roclet/home/open_file', async (args, host) => {
    const fileId = args.u32();
    const file = host.file(fileId);
    // The event already captured the File. Reset the picker so the user
    // can choose the same file again after a failed import.
    document.getElementById('open-notebook').value = '';
    try {
      if (!file) throw new Error('Could not read the selected file.');
      const { openNotebookFile } = await import('../files/open-notebook.mjs');
      const id = await openNotebookFile(file, store, async () => {
        const response = await fetch('artifacts/manifest.json');
        if (!response.ok) throw new Error('Could not load Roclet’s compiler information. Please try again.');
        return response.json();
      });
      return new WireWriter().u8(0).str(id);
    } catch (error) {
      return new WireWriter().u8(1).str(error?.message || 'Could not open this notebook.');
    } finally {
      host.releaseFile(fileId);
    }
  });

  defineEffect('roclet/home/project', async () => {
    const project = await serverProjectReady;
    if (!project) return new WireWriter().u8(0);
    try {
      const { paths } = await project.call('list');
      const entries = byText(paths);
      const w = new WireWriter().u8(1).str(project.config.root);
      writeList(w, entries, (out, path) => out.str(path));
      return w.str(project.config.initial ?? '').bool(new URL(location.href).searchParams.has('home'));
    } catch (error) {
      return new WireWriter().u8(2).str(error.message);
    }
  });

  defineEffect('roclet/home/navigate', args => {
    const href = args.str();
    const replace = args.bool();
    if (replace) location.replace(href);
    else location.assign(href);
  });
}

export async function mountHome({ root, wasmUrl }) {
  registerHomeEffects();
  return mount({ wasm: wasmUrl, root, flags: '', hydrate: root.hasChildNodes() });
}
