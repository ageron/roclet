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

export default {
  'roclet/home/list-recents': {
    call: async () => (await store.list())
      .filter(record => typeof record?.id === 'string' && typeof record.title === 'string')
      .map(draftSummary),
  },
  'roclet/home/refresh': {
    subscribe: (_, { emit }) => {
      const refresh = () => emit({});
      addEventListener('pageshow', refresh);
      addEventListener('focus', refresh);
      return () => {
        removeEventListener('pageshow', refresh);
        removeEventListener('focus', refresh);
      };
    },
  },
  'roclet/home/remove-recent': {
    call: id => store.removeFromRecents(id),
  },
  'roclet/home/open-file': {
    call: async file => {
      // The event already captured the File. Reset the picker so the user
      // can choose the same file again after a failed import.
      document.getElementById('open-notebook').value = '';
      try {
        const { openNotebookFile } = await import('../files/open-notebook.mjs');
        const id = await openNotebookFile(file, store, async () => {
          const response = await fetch('artifacts/manifest.json');
          if (!response.ok) throw new Error('Could not load Roclet’s compiler information. Please try again.');
          return response.json();
        });
        return { Opened: id };
      } catch (error) {
        return { OpenFailed: error.message || 'Could not open this notebook.' };
      }
    },
  },
  'roclet/home/project': {
    call: async () => {
      const project = await serverProjectReady;
      if (!project) return 'NoProject';
      try {
        const { paths } = await project.call('list');
        return { ProjectFiles: {
          root: project.config.root,
          entries: byText(paths),
          initial: project.config.initial ?? '',
          home: new URL(location.href).searchParams.has('home'),
        } };
      } catch (error) {
        return { ProjectFailed: error.message };
      }
    },
  },
  'roclet/home/navigate': {
    command: ({ href, replace }) => {
      if (replace) location.replace(href);
      else location.assign(href);
    },
  },
};
