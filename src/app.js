import { worldVersionStatus } from './catalog.js';
import ForceGraph from 'force-graph';
import { initGraphTouch } from './graph-touch.js';
import { drawExplorerCaption } from './explorer-ui.js';
import { createYearLayout } from './year-layout.js';

export function mountExplorer(root, data, { licenseUrl, note }) {
  const byId = id => root.querySelector('#' + id);
  const catalog = data.catalog;
  const authors = new Map((catalog?.authors ?? []).map(author => [author.id, { ...author, aliases: [] }]));
  for (const author of data.nodes) authors.set(author.id, { ...authors.get(author.id), ...author });
  const authorDirectory = [...authors.values()].sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const worldDirectory = (catalog?.worlds ?? []).map(world => ({
    ...world, inSnapshot: worldVersionStatus(world, data.manifest.version),
    searchText: normalized([world.title, ...world.names, ...world.primary.concat(world.contributors)
      .map(id => authors.get(id)?.name ?? '')].join(' '))
  }));
  let worldLimit = 45;
  byId('toggle-worlds').hidden = !catalog;
  const types = {
    music: { label: '音乐使用', color: '#e2cf8e', selectedColor: '#ffe9a8' },
    contribution: { label: '贡献', color: '#d5adb8', selectedColor: '#ffc7d8' },
    proxy: { label: '代理实装', color: '#adcef6', selectedColor: '#c6e2ff' }
  };
  const subtypeNames = { connection: '连接', unspecified: '内容未注明' };
  const state = { author: null, edge: null, coverage: false, panel: null, hover: null };
  let suggestionIndex = 0;
  const controls = byId('filters');
  const panelTitle = byId('panel-title');
  const authorList = byId('authors');
  const relationshipList = byId('relationships');
  const details = byId('details');
  const direction = byId('direction');
  const contribution = byId('contribution');
  const contributionSubtypes = new Set(Object.values(data.evidence)
    .filter(record => record.type === 'contribution').map(record => record.subtype));
  for (const option of contribution.options) {
    if (option.value !== 'all' && !contributionSubtypes.has(option.value)) option.disabled = true;
  }
  const search = byId('author-search');
  const surface = byId('graph');
  const sidebar = byId('sidebar');
  const authorSelect = byId('author-select');
  const searchResults = byId('search-results');
  const labelDisplay = byId('label-display');
  const layoutMode = byId('layout-mode');
  const yearLayout = createYearLayout(authorDirectory);
  let byYear = false;
  const ignoreGraphTouchClick = initGraphTouch(surface);
  const nodeWidth = 47;
  const nodeHeight = 34;
  const assets = new URL((root.dataset.assetBase ?? '.').replace(/\/$/, '') + '/', document.baseURI);

  const graphNodes = data.nodes.map(author => ({ ...author }));
  let sceneNodes = graphNodes;
  let isolatedAuthor = null;
  const graphLinks = data.links.map(edge => ({ ...edge, source: edge.from, target: edge.to }));
  const pairs = new Map();
  for (const link of graphLinks) {
    const pair = [link.from, link.to].sort();
    const key = JSON.stringify(pair);
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key).push(link);
  }
  for (const links of pairs.values()) {
    for (const [index, link] of links.entries()) {
      const curve = (index - (links.length - 1) / 2) * 0.28;
      link.curve = link.from < link.to ? curve : -curve;
      link.layout = index === 0;
    }
  }

  let activeNodes = new Set();
  let visibleLinks = new Map();
  let firstFit = true;
  const photos = new Map();
  const graph = new ForceGraph(surface)
    .graphData({ nodes: graphNodes, links: graphLinks })
    .backgroundColor('rgba(0,0,0,0)')
    .nodeRelSize(nodeWidth / 2)
    .minZoom(0.35)
    .maxZoom(4.2)
    .nodeCanvasObject(drawNode)
    .nodePointerAreaPaint((node, color, ctx) => {
      ctx.fillStyle = color;
      ctx.fillRect(node.x - nodeWidth / 2, node.y - nodeHeight / 2, nodeWidth, nodeHeight);
    })
    .linkVisibility(link => visibleLinks.has(link.id))
    .linkColor(link => state.edge === link.id ? types[link.type].selectedColor : types[link.type].color)
    .linkWidth(link => Math.min(5.5, 1.65 + Math.log2(visibleLinks.get(link.id)?.length ?? 1)))
    .linkCurvature(link => link.curve)
    .linkDirectionalArrowLength(6)
    .linkDirectionalArrowRelPos(0.77)
    .onRenderFramePre(drawYearGuides)
    .linkHoverPrecision(7)
    .nodeLabel('')
    .linkLabel('')
    .onNodeHover(node => {
      state.hover = node?.id ?? null;
      graph.nodeCanvasObject(drawNode);
    })
    .onNodeDrag(node => {
      if (byYear) node.fy = yearLayout.limit(node, node.fy);
    })
    .onNodeClick((node, event) => {
      if (ignoreGraphTouchClick(event)) return;
      if (state.author === node.id) focusNode(node);
      else selectAuthor(node.id, false, false);
    })
    .onLinkClick((link, event) => {
      if (!ignoreGraphTouchClick(event)) openEdge(link.id, false);
    })
    .onBackgroundClick(event => {
      if (!ignoreGraphTouchClick(event)) clearSelection();
    })
    .onEngineStop(() => {
      if (firstFit) {
        firstFit = false;
        fitView(0);
      }
    })
    .cooldownTicks(110);

  const neighborCounts = new Map(graphNodes.map(node => [node.id, 0]));
  for (const links of pairs.values()) {
    const { from, to } = links[0];
    neighborCounts.set(from, neighborCounts.get(from) + 1);
    neighborCounts.set(to, neighborCounts.get(to) + 1);
  }
  graph.d3Force('link').strength(link => link.layout ? 0.52 : 0)
    .distance(link => Math.max(116, 11 * Math.max(neighborCounts.get(link.from), neighborCounts.get(link.to))));
  graph.d3Force('gather-components', alpha => {
    for (const node of sceneNodes) {
      node.vx -= node.x * alpha * 0.025;
      if (byYear) {
        node.y = yearLayout.limit(node, node.y);
        node.vy += (yearLayout.target(node) - node.y) * alpha * 0.45;
        node.vy = yearLayout.limit(node, node.y + node.vy) - node.y;
      } else {
        node.vy -= node.y * alpha * 0.025;
      }
    }
  });
  graph.d3Force('charge').strength(-165);
  layoutMode.addEventListener('change', () => {
    byYear = layoutMode.value === 'year';
    for (const node of sceneNodes) {
      if (byYear) node.y = yearLayout.target(node);
      if (node.id === isolatedAuthor) node.fy = byYear ? yearLayout.target(node) : 0;
      node.vy = 0;
    }
    fitView(0);
    firstFit = true;
    graph.d3ReheatSimulation();
  });
  const observer = new ResizeObserver(entries => {
    const { width, height } = entries[0].contentRect;
    if (width > 0 && height > 0) {
      graph.width(width).height(height);
      if (!firstFit && !state.author) fitView(0);
    }
  });
  observer.observe(surface);
  const toolbarObserver = new ResizeObserver(() => {
    root.style.setProperty('--toolbar-bottom', controls.offsetTop + controls.offsetHeight + 10 + 'px');
  });
  toolbarObserver.observe(controls);

  for (const author of data.nodes) {
    const photo = author.firstWorld?.image;
    if (photo) {
      const bitmap = new Image();
      bitmap.addEventListener('load', () => graph.nodeCanvasObject(drawNode), { once: true });
      bitmap.src = new URL(photo.src, assets).href;
      photos.set(author.id, bitmap);
    }
  }

  function drawNode(node, ctx, scale) {
    const selected = state.author === node.id;
    const hovered = state.hover === node.id;
    const image = photos.get(node.id);
    const x = node.x - nodeWidth / 2;
    const y = node.y - nodeHeight / 2;
    ctx.save();
    ctx.globalAlpha = activeNodes.has(node.id) || hovered ? 1 : 0.2;
    ctx.fillStyle = '#332746';
    ctx.fillRect(x, y, nodeWidth, nodeHeight);
    if (image?.complete && image.naturalWidth) {
      const cropHeight = Math.min(image.naturalHeight, image.naturalWidth * nodeHeight / nodeWidth);
      const cropWidth = cropHeight * nodeWidth / nodeHeight;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(image, (image.naturalWidth - cropWidth) / 2, (image.naturalHeight - cropHeight) / 2,
        cropWidth, cropHeight, x, y, nodeWidth, nodeHeight);
    } else {
      ctx.fillStyle = '#483858';
      for (let step = 4; step < nodeWidth - 4; step += 6) ctx.fillRect(x + step, y + 4, 1, nodeHeight - 8);
    }
    ctx.strokeStyle = selected ? '#fff1a3' : (hovered ? '#f5e9ff' : '#a797c7');
    ctx.lineWidth = (selected || hovered ? 2.2 : 1.1) / scale;
    ctx.strokeRect(x, y, nodeWidth, nodeHeight);
    if (labelDisplay.value === 'all' || (labelDisplay.value === 'focus' && (selected || hovered))) {
      drawExplorerCaption(ctx, node.name, node.x, node.y, nodeWidth - 3,
        Math.max(7, 12 / scale), selected ? '#fff1a3' : '#f9f2ff');
    }
    ctx.restore();
  }

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function button(text, callback) {
    const node = element('button', text);
    node.type = 'button';
    node.addEventListener('click', callback);
    return node;
  }

  function sourceList(sources) {
    const list = element('ul', '', 'sources');
    for (const source of sources) {
      const item = element('li');
      const link = element('a', source.title);
      link.href = source.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      item.append(link);
      if (source.locator) item.append(element('div', source.locator, 'muted'));
      if (source.excerpt) {
        const quote = element('blockquote', source.excerpt);
        quote.cite = source.url;
        item.append(quote);
      }
      for (const [label, value] of Object.entries(source.fields ?? {})) {
        item.append(element('div', label + ' · ' + value, 'muted'));
      }
      if (source.license) {
        const credit = element('a', 'Yume Wiki 贡献者 · CC BY-NC-SA 4.0 · 修订 ' + source.revision);
        credit.href = source.license;
        credit.target = '_blank';
        credit.rel = 'noopener noreferrer';
        credit.className = 'muted';
        item.append(credit);
      }
      list.append(item);
    }
    return list;
  }

  function normalized(value) {
    return value.normalize('NFKC').toLocaleLowerCase().trim();
  }

  function matchingAuthors() {
    const query = normalized(search.value);
    return authorDirectory.filter(author =>
      [author.name, ...author.aliases].some(name => normalized(name).includes(query)));
  }

  function drawYearGuides(ctx, scale) {
    if (!byYear) return;
    const start = graph.screen2GraphCoords(12, 0).x;
    const end = graph.screen2GraphCoords(graph.width() - 12, 0).x;
    ctx.save();
    ctx.lineWidth = 1 / scale;
    ctx.strokeStyle = 'rgba(191, 171, 218, 0.22)';
    ctx.fillStyle = '#d7c5ec';
    ctx.font = `${12 / scale}px sans-serif`;
    for (const { name, y } of yearLayout.labels) {
      ctx.beginPath();
      ctx.moveTo(start, y);
      ctx.lineTo(end, y);
      ctx.stroke();
      ctx.fillText(name, start, y - 4 / scale);
    }
    ctx.restore();
  }

  function fitView(ms = 300) {
    graph.zoomToFit(ms, 55, node => activeNodes.has(node.id));
  }

  function focusNode(node) {
    const zoom = Math.min(3.4, Math.max(graph.zoom(), 2.1));
    const panelWidth = surface.clientWidth > 650 && !sidebar.hidden ? sidebar.offsetWidth : 0;
    graph.centerAt(node.x + panelWidth / (2 * zoom), node.y, 420);
    graph.zoom(zoom, 420);
  }

  function showPanel(kind) {
    state.panel = kind;
    sidebar.hidden = !kind;
    byId('author-panel').hidden = kind !== 'authors';
    byId('relation-panel').hidden = kind !== 'relations';
    byId('world-panel').hidden = kind !== 'worlds';
    byId('toggle-worlds').setAttribute('aria-expanded', String(kind === 'worlds'));
    if (kind === 'worlds') renderWorlds();
    byId('toggle-authors').setAttribute('aria-expanded', String(kind === 'authors'));
    byId('toggle-evidence').setAttribute('aria-expanded', String(kind === 'relations'));
    renderPanel();
  }

  function clearSelection() {
    if (!state.author && !state.edge && !search.value) return;
    state.author = null;
    state.edge = null;
    state.coverage = false;
    search.value = '';
    direction.value = 'all';
    closeSuggestions();
    render();
  }

  function selectAuthor(id, moveFocus = true, zoom = true) {
    state.author = id;
    state.edge = null;
    state.coverage = false;
    search.value = authors.get(id).name;
    closeSuggestions();
    render();
    showPanel('relations');
    if (zoom) focusNode(sceneNodes.find(node => node.id === id));
    if (moveFocus) panelTitle.focus();
  }

  function openEdge(id, moveFocus = true) {
    if (!visibleLinks.has(id)) return;
    state.edge = id;
    state.coverage = false;
    showPanel('relations');
    graph.linkColor(graph.linkColor());
    if (moveFocus) panelTitle.focus();
  }

  function updateGraph() {
    const isolated = state.author && !graphNodes.some(node => node.id === state.author) ? state.author : null;
    if (isolated !== isolatedAuthor) {
      isolatedAuthor = isolated;
      if (isolated) {
        const author = authors.get(isolated);
        const y = byYear ? yearLayout.target(author) : 0;
        sceneNodes = [{ ...author, x: 0, y, fx: 0, fy: y }];
      } else {
        sceneNodes = graphNodes;
        if (byYear) for (const node of sceneNodes) node.y = yearLayout.limit(node, node.y);
      }
      graph.graphData({ nodes: sceneNodes, links: isolated ? [] : graphLinks });
    }
    const checked = new Set(new FormData(controls).getAll('type'));
    const matches = new Set(matchingAuthors().map(author => author.id));
    activeNodes = state.author ? new Set([state.author]) : new Set(matches);
    visibleLinks = new Map();
    direction.disabled = !state.author;
    for (const link of data.links) {
      if (!checked.has(link.type)) continue;
      if (!state.author && !matches.has(link.from) && !matches.has(link.to)) continue;
      if (state.author) {
        const outgoing = link.from === state.author;
        const incoming = link.to === state.author;
        if (!(outgoing || incoming)) continue;
        if (direction.value === 'out' && !outgoing) continue;
        if (direction.value === 'in' && !incoming) continue;
      }
      const ids = link.evidence.filter(id =>
        link.type !== 'contribution' || contribution.value === 'all' ||
        data.evidence[id].subtype === contribution.value);
      if (ids.length === 0) continue;
      visibleLinks.set(link.id, ids);
      if (state.author || !normalized(search.value)) {
        activeNodes.add(link.from);
        activeNodes.add(link.to);
      }
    }
    if (!visibleLinks.has(state.edge)) state.edge = null;
    graph.linkVisibility(graph.linkVisibility());
    graph.linkWidth(graph.linkWidth());
    graph.linkColor(graph.linkColor());
    graph.nodeCanvasObject(drawNode);
  }

  function renderAuthors() {
    authorList.replaceChildren();
    for (const author of state.author ? authorDirectory : matchingAuthors()) {
      const item = element('li');
      const control = button(author.name, () => selectAuthor(author.id));
      control.setAttribute('aria-pressed', String(state.author === author.id));
      item.append(control);
      authorList.append(item);
    }
    if (!authorList.children.length) authorList.append(element('li', '没有匹配的署名。', 'muted'));
  }

  function renderAuthor(id) {
    const author = authors.get(id);
    const first = author.firstWorld;
    details.append(element('h3', author.name));
    const timeline = author.timeline;
    const dateLabel = timeline?.kind === 'first-world' ? '首作发表年份（估算）' : '加入年份';
    details.append(element('p', `${dateLabel} · ${timeline?.year ?? '未知'}`, 'muted'));
    if (timeline) details.append(sourceList([timeline.source]));
    if (author.roleNote) details.append(element('p', author.roleNote, 'muted'));
    if (author.roles?.length) details.append(element('p', author.roles.join(' · '), 'muted'));
    if (author.url) details.append(sourceList([{ title: 'Yume Wiki 作者分类', url: author.url }]));
    const works = worldDirectory.filter(world => world.primary.includes(id) || world.contributors.includes(id));
    if (works.length) {
      const section = element('details');
      section.append(element('summary', '目录中的署名世界 · ' + works.length));
      section.addEventListener('toggle', () => {
        if (section.open && section.children.length === 1) {
          const list = element('ul');
          list.append(...works.map(world => worldItem(world, id)));
          section.append(list);
        }
      }, { once: true });
      details.append(section);
    }
    if (!first) {
      details.append(element('p', '首作世界待核或未收录。', 'muted'));
      return;
    }
    details.append(element('p', `首作 · ${first.name} · ${first.added}`));
    if (first.jointDebuts.length > 1) {
      details.append(element('p', '同批首作：' + first.jointDebuts.join('、'), 'muted'));
    }
    if (first.image) {
      const image = element('img', '', 'node-photo');
      image.alt = first.image.label;
      image.src = new URL(first.image.src, assets).href;
      image.addEventListener('error', () => image.remove(), { once: true });
      details.append(image, element('p', first.image.credit, 'muted'), element('p', first.image.rights, 'muted'));
    }
    if (!first.image) details.append(element('p', 'Yume Wiki 缩略图许可待核。', 'muted'));
    details.append(sourceList(first.sources));
  }

  function worldItem(world, authorId) {
    const item = element('li', '', 'catalog-world');
    const link = element('a', world.title);
    link.href = world.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    item.append(link);
    const primary = world.primary.map(id => authors.get(id)?.name ?? id).join('、');
    const contributors = world.contributors.map(id => authors.get(id)?.name ?? id).join('、');
    const version = world.added ? '加入 ' + world.added : '加入版本未注明';
    const scope = world.inSnapshot === 'present' ? '在 ' + data.manifest.version : world.inSnapshot === 'absent'
      ? '不在 ' + data.manifest.version : '快照状态待核';
    const credit = authorId ? (world.primary.includes(authorId) ? '主创' : '贡献署名') :
      (primary ? '主创 ' + primary : '主创未注明');
    item.append(element('small', [version, scope, credit].join(' · '), 'muted'));
    if (!authorId && contributors) item.append(element('small', '贡献署名 ' + contributors, 'muted'));
    return item;
  }

  function renderWorlds() {
    const term = normalized(byId('world-search').value);
    const scope = byId('world-scope').value;
    const matches = worldDirectory.filter(world => world.searchText.includes(term) &&
      (scope === 'all' || world.inSnapshot === (scope === 'snapshot' ? 'present' : 'unknown')));
    const shown = matches.slice(0, worldLimit);
    byId('world-results').replaceChildren(...shown.map(world => worldItem(world)));
    byId('world-count').textContent = '显示 ' + shown.length + ' / ' + matches.length + ' 个世界';
    byId('world-next').hidden = matches.length <= worldLimit;
  }

  function edgeTitle(link) {
    return `${authors.get(link.from).name} → ${authors.get(link.to).name}`;
  }

  function renderEvidence(link) {
    const facts = visibleLinks.get(link.id).map(id => data.evidence[id]);
    details.append(element('h3', edgeTitle(link)), element('p', `${types[link.type].label} · ${facts.length} 条证据`));
    if (link.type === 'music') {
      const worlds = new Set(facts.map(fact => fact.world.id)).size;
      const tracks = new Set(facts.map(fact => fact.track)).size;
      details.append(element('p', `${worlds} 个使用世界 · ${tracks} 首曲目`, 'muted'));
    }
    for (const fact of facts) {
      const item = element('article', '', 'evidence');
      const descriptor = [fact.world.name, fact.destination, fact.track].filter(Boolean).join(' · ');
      item.append(element('h3', descriptor));
      if (fact.subtype) item.append(element('p', subtypeNames[fact.subtype] ?? fact.subtype, 'muted'));
      for (const observation of fact.observations) {
        item.append(element('p', `${observation.version} · ${observation.text}`));
      }
      item.append(sourceList(fact.sources));
      details.append(item);
    }
  }

  function renderCoverage() {
    const manifest = data.manifest;
    if (note) details.append(element('p', note, 'muted'));
    details.append(element('p', manifest.coverage),
      element('p', `${manifest.worlds} 个世界 · ${manifest.authors} 位作者 · ${manifest.links} 条边`));
    if (catalog) {
      details.append(element('p', '全量公开目录 · ' + catalog.worlds.length + ' 个世界 · ' + catalog.authors.length + ' 个署名'),
        element('p', 'Wiki 采集日期 ' + catalog.checked, 'muted'),
        sourceList(catalog.sources));
    }
    const worlds = element('details');
    worlds.append(element('summary', '查看关系采集范围'), element('p', manifest.worldNames.join('、'), 'muted'));
    details.append(element('p', '数据批次 · ' + manifest.id, 'muted'), worlds);
    for (const [type, counts] of Object.entries(manifest.counts)) {
      details.append(element('p', `${types[type].label}：${counts.verified} 条已核，${counts.pending} 条待核`, 'muted'));
    }
    for (const gap of manifest.gaps) details.append(element('p', gap, 'muted'));
    details.append(sourceList([manifest.releaseSource]));
    for (const fact of data.pending) {
      const item = element('article', '', 'evidence');
      item.append(element('h3', `${fact.world.name} · 待核`));
      for (const observation of fact.observations) item.append(element('p', observation, 'muted'));
      item.append(sourceList(fact.sources));
      details.append(item);
    }
  }

  function renderPanel() {
    details.replaceChildren();
    relationshipList.replaceChildren();
    const status = byId('status');
    status.textContent = '';
    panelTitle.textContent = state.panel === 'authors' ? '作者' : state.panel === 'worlds' ? '世界目录' : (state.coverage ? '快照与来源' : '关系证据');
    if (state.panel !== 'relations') return;
    if (state.coverage) {
      renderCoverage();
      return;
    }
    if (state.edge) renderEvidence(data.links.find(link => link.id === state.edge));
    else if (state.author) renderAuthor(state.author);
    for (const link of data.links) {
      if (!visibleLinks.has(link.id)) continue;
      const item = element('li');
      const control = button('', () => openEdge(link.id));
      const label = element('span', edgeTitle(link));
      label.append(element('small', types[link.type].label, link.type));
      control.append(label, element('span', String(visibleLinks.get(link.id).length)));
      control.setAttribute('aria-pressed', String(state.edge === link.id));
      item.append(control);
      relationshipList.append(item);
    }
    if (!visibleLinks.size) {
      const hasConnections = data.links.some(link => link.from === state.author || link.to === state.author);
      status.textContent = state.author && !hasConnections
        ? '这位作者已进入目录，关系快照暂未核验其跨作者关系。'
        : '当前搜索或筛选没有显示关系。';
    }
  }

  function render() {
    updateGraph();
    authorSelect.value = state.author ?? '';
    renderAuthors();
    renderPanel();
  }

  function closeSuggestions() {
    searchResults.hidden = true;
    search.setAttribute('aria-expanded', 'false');
    search.removeAttribute('aria-activedescendant');
  }

  function renderSuggestions() {
    const matches = search.value.trim() ? matchingAuthors().slice(0, 45) : [];
    searchResults.replaceChildren();
    if (!matches.length) {
      closeSuggestions();
      return;
    }
    searchResults.hidden = false;
    search.setAttribute('aria-expanded', 'true');
    for (const [index, author] of matches.entries()) {
      const option = element('li', author.name);
      option.id = 'author-result-' + index;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(index === suggestionIndex));
      option.addEventListener('pointerdown', event => event.preventDefault());
      option.addEventListener('click', () => selectAuthor(author.id));
      searchResults.append(option);
      if (index === suggestionIndex) search.setAttribute('aria-activedescendant', option.id);
    }
  }

  controls.addEventListener('submit', event => {
    event.preventDefault();
    const author = matchingAuthors()[suggestionIndex];
    if (author) selectAuthor(author.id);
  });
  controls.addEventListener('change', render);
  search.addEventListener('input', () => {
    state.author = null;
    state.edge = null;
    state.coverage = false;
    suggestionIndex = 0;
    render();
    renderSuggestions();
  });
  search.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Enter' && !searchResults.hidden) {
      const author = matchingAuthors()[suggestionIndex];
      if (author) {
        event.preventDefault();
        selectAuthor(author.id);
      }
      return;
    }
    if (event.key === 'Escape') {
      closeSuggestions();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const count = Math.min(45, matchingAuthors().length);
    if (!count || !search.value.trim()) return;
    event.preventDefault();
    suggestionIndex = (suggestionIndex + count + (event.key === 'ArrowDown' ? 1 : -1)) % count;
    renderSuggestions();
    searchResults.children[suggestionIndex]?.scrollIntoView({ block: 'nearest' });
  });
  search.addEventListener('blur', closeSuggestions);
  for (const author of authorDirectory) {
    const option = element('option', author.name);
    option.value = author.id;
    authorSelect.append(option);
  }
  authorSelect.addEventListener('change', () => {
    if (authorSelect.value) selectAuthor(authorSelect.value, false);
    else clearSelection();
  });
  byId('clear-focus').addEventListener('click', () => {
    controls.reset();
    labelDisplay.value = 'all';
    clearSelection();
    render();
    fitView();
  });
  byId('toggle-controls').addEventListener('click', event => {
    const open = root.dataset.controls !== 'open';
    root.dataset.controls = open ? 'open' : 'closed';
    event.currentTarget.setAttribute('aria-expanded', String(open));
    event.currentTarget.setAttribute('aria-label', open ? '收起筛选' : '展开筛选');
  });
  byId('toggle-authors').addEventListener('click', () => {
    showPanel(state.panel === 'authors' ? null : 'authors');
    if (state.panel) panelTitle.focus();
  });
  byId('toggle-evidence').addEventListener('click', () => {
    state.coverage = false;
    showPanel(state.panel === 'relations' ? null : 'relations');
    if (state.panel) panelTitle.focus();
  });
  byId('toggle-worlds').addEventListener('click', () => {
    showPanel(state.panel === 'worlds' ? null : 'worlds');
    if (state.panel) byId('world-search').focus();
  });
  for (const control of [byId('world-search'), byId('world-scope')]) {
    control.addEventListener(control.type === 'search' ? 'input' : 'change', () => {
      worldLimit = 45;
      renderWorlds();
    });
  }
  byId('world-next').addEventListener('click', () => {
    worldLimit += 45;
    renderWorlds();
  });
  byId('close-panel').addEventListener('click', () => {
    const trigger = byId(state.panel === 'authors' ? 'toggle-authors' : state.panel === 'worlds' ? 'toggle-worlds' : 'toggle-evidence');
    showPanel(null);
    trigger.focus();
  });
  const options = byId('view-options');
  byId('toggle-options').addEventListener('click', event => {
    options.hidden = !options.hidden;
    event.currentTarget.setAttribute('aria-expanded', String(!options.hidden));
  });
  labelDisplay.addEventListener('change', () => graph.nodeCanvasObject(drawNode));
  byId('coverage').addEventListener('click', () => {
    state.coverage = true;
    options.hidden = true;
    byId('toggle-options').setAttribute('aria-expanded', 'false');
    showPanel('relations');
    panelTitle.focus();
  });
  byId('fit-view').addEventListener('click', () => fitView());
  byId('version').textContent = 'Wiki 快照 ' + data.manifest.version;
  byId('data-date').textContent = '采集 ' + data.manifest.checked;
  byId('licenses').href = licenseUrl ?? new URL('third-party.txt', assets).href;
  if (note) {
    const banner = element('p', note, 'snapshot-message pixel-panel');
    banner.setAttribute('role', 'status');
    root.append(banner);
  }
  render();
}
