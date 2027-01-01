import { mountExplorer } from './app.js';
import { buildFangameViews, validateFangames } from './fangame-view.js';
import { collectivePage, fangamePage, licensePage, validateGraph } from './graph-format.js';
import { decodeWikiGraph, loadWikiGraph } from './wiki-data.js';

function loadSnapshot(page, fallback, validate) {
  if (WIKI_BUILD) return loadWikiGraph(mw.util.wikiScript('api'), fallback, page, validate);
  return decodeWikiGraph(fallback, validate).then(graph => ({ graph, note: '' }));
}

function validateCollective(data) {
  const graph = validateGraph(data);
  if (!graph.catalog || !/^0\.\d+\.\d+$/.test(graph.manifest.version) ||
      graph.links.some(link => link.type === 'proxy')) throw Error('Invalid Collective Unconscious snapshot');
  return graph;
}

async function init() {
  const root = document.querySelector('#author-explorer');
  if (!root || root.dataset.mounted) return;
  root.dataset.mounted = 'true';
  root.classList.add('explorer');

  let loaded;
  let licenseUrl;
  if (WIKI_BUILD) {
    licenseUrl = mw.util.getUrl(licensePage);
    const loading = document.createElement('p');
    loading.setAttribute('role', 'status');
    loading.textContent = '正在读取作者关系图数据…';
    root.replaceChildren(loading);
    loaded = await loadWikiGraph(mw.util.wikiScript('api'), PILOT_DATA);
  } else loaded = { graph: await decodeWikiGraph(PILOT_DATA), note: '' };
  root.innerHTML = PILOT_SHELL;
  const snapshots = new Map([['2kki', Promise.resolve(loaded)]]);
  async function loadView(view) {
    const key = view === 'authors' || view === 'works' ? 'fangames' : view;
    if (!snapshots.has(key)) {
      const pending = key === 'collective' ? loadSnapshot(collectivePage, COLLECTIVE_DATA, validateCollective)
        : loadSnapshot(fangamePage, FANGAME_DATA, validateFangames).then(({ graph, note }) =>
          ({ graph: buildFangameViews(graph), note }));
      snapshots.set(key, pending);
      pending.catch(() => snapshots.delete(key));
    }
    const result = await snapshots.get(key);
    return key === 'fangames' ? { graph: result.graph[view], note: result.note } : result;
  }
  mountExplorer(root, loaded.graph, { licenseUrl, note: loaded.note, menuImages: WIKI_MENU_IMAGES,
    loadView, directories: VIEW_DIRECTORIES });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
