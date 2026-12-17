import { mountExplorer } from './app.js';
import { licensePage } from './graph-format.js';
import { decodeWikiGraph, loadWikiGraph } from './wiki-data.js';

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
  mountExplorer(root, loaded.graph, { licenseUrl, note: loaded.note, menuImages: WIKI_MENU_IMAGES });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
