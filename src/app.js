import { nodeMetrics, nodeScales } from './node-size.js';
import { worldVersionStatus } from './catalog.js';
import ForceGraph from 'force-graph';
import { initGraphTouch } from './graph-touch.js';
import { drawExplorerCaption } from './explorer-ui.js';
import { connectedNodes, createCommunityLayout, layoutVelocityDecay, overviewEdgeStyles, relationshipCurvature } from './community-layout.js';
import { createYearLayout } from './year-layout.js';
import { buildChronicle, filterChronicleLinks } from './chronicle.js';
import { translate, translateControls } from './language.js';
import { defaultFontStyle, defaultMenuTheme, menuThemes } from './menu-themes.js';

const MIN_TEXT_CONTRAST = 4;
const settingsStorageKey = '2kki-author-explorer:settings';

function rgbChannels(value) {
  if (!Array.isArray(value) || value.length < 3) return null;
  const channels = value.slice(0, 3).map(channel => {
    const number = Number(channel);
    return Number.isFinite(number) ? Math.max(0, Math.min(255, Math.round(number))) : null;
  });
  return channels.includes(null) ? null : channels;
}

function rgba(color) {
  return `rgba(${color[0]}, ${color[1]}, ${color[2]}, 1)`;
}

function channelLuminance(channel) {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance(color) {
  return 0.2126 * channelLuminance(color[0]) + 0.7152 * channelLuminance(color[1]) + 0.0722 * channelLuminance(color[2]);
}

function contrastRatio(left, right) {
  const first = luminance(left);
  const second = luminance(right);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function blendColor(color, background, amount) {
  return color.map((channel, index) => Math.round(channel * (1 - amount) + background[index] * amount));
}

// Picks the first preferred colour that is readable on the given background, otherwise black/white.
function readableColor(preferred, background, minimum = MIN_TEXT_CONTRAST) {
  for (const candidate of preferred) {
    if (candidate && contrastRatio(candidate, background) >= minimum) return candidate;
  }
  const white = [255, 255, 255];
  const black = [0, 0, 0];
  return contrastRatio(white, background) >= contrastRatio(black, background) ? white : black;
}

const viewTypes = {
  '2kki': ['contribution', 'music', 'interaction'],
  collective: ['contribution', 'music'],
  works: ['sameOrigin', 'reference'],
  authors: ['collaboration', 'reference']
};
const viewNames = { '2kki': '梦2记作者', collective: '集体无意识作者', works: '派生作品', authors: '派生作者' };
const handshakePath = 'M2 8L7 3L11 6L8 10Q8 13 11 11L14 8L21 15L18 18L14 16L16 19L13 21L10 18L11 20L8 19L4 14Z M11 6L16 4L19 5L22 10L20 14 M1 7L5 2 M19 3L23 9 M5 15L7 13 M7 17L9 15 M9 19L11 17';

export function mountExplorer(root, data, { licenseUrl, note, menuImages, loadView, directories }) {
  const byId = id => root.querySelector('#' + id);
  const viewSelect = byId('graph-view');
  let view = '2kki';
  let chronicle = buildChronicle(data);
  let catalog, authors, authorDirectory, worldDirectory;
  const authorViews = Object.entries(directories).map(([name, ids]) => [name, new Map(ids)]);
  const eventYear = byId('event-year');
  const chronicleYear = byId('chronicle-year');
  const language = byId('language');
  const localize = text => translate(text, language.value);
  function prepareDirectory() {
    catalog = data.catalog;
    authors = new Map((catalog?.authors ?? []).map(author => [author.id, { ...author, aliases: [] }]));
    for (const author of data.nodes) authors.set(author.id, { ...authors.get(author.id), ...author });
    authorDirectory = [...authors.values()].sort((a, b) => a.name.localeCompare(b.name, 'en'));
    worldDirectory = data.fangames ? [...data.fangames.works.values()].map(work => ({
      ...work, searchText: normalized([work.title, work.creator, ...work.authors.flatMap(id => {
        const author = data.fangames.authors.get(id);
        return [author.name, ...author.aliases];
      })].join(' '))
    })) : (catalog?.worlds ?? []).map(world => ({
      ...world, inSnapshot: worldVersionStatus(world, data.manifest.version),
      searchText: normalized([world.title, ...world.names, ...world.primary.concat(world.contributors)
        .map(id => authors.get(id)?.name ?? '')].join(' '))
    }));
    byId('toggle-worlds').hidden = !catalog && !data.fangames;
  }
  prepareDirectory();
  let worldLimit = 45;
  const types = {
    music: { label: '音乐使用', color: '#e2cf8e', selectedColor: '#ffe9a8' },
    contribution: { label: '贡献', color: '#d5adb8', selectedColor: '#ffc7d8' },
    sameOrigin: { label: '同源', color: '#adcef6', selectedColor: '#c6e2ff' },
    collaboration: { label: '合作', color: '#adcef6', selectedColor: '#c6e2ff' },
    reference: { label: '致敬', color: '#e2cf8e', selectedColor: '#ffe9a8' },
    interaction: { label: '互动', color: '#b5d9ac', selectedColor: '#d6f5ce' }
  };
  const subtypeNames = { connection: '连接', unspecified: '内容未注明' };
  const state = { author: null, edge: null, panel: null, hover: null };
  let suggestionIndex = 0;
  const controls = byId('filters');
  const panelTitle = byId('panel-title');
  const authorList = byId('authors');
  const relationshipList = byId('relationships');
  const details = byId('details');
  const direction = byId('direction');
  const edgeDisplay = byId('edge-display');
  const kindButtons = [...root.querySelectorAll('.kind-toggle')];
  const enabledTypes = () => new Set(kindButtons.filter(button => !button.hidden && button.getAttribute('aria-pressed') === 'true')
    .map(button => button.dataset.type));
  let currentLinks = filterChronicleLinks(chronicle, enabledTypes(), eventYear.value);
  const search = byId('author-search');
  const surface = byId('graph');
  const sidebar = byId('sidebar');
  const authorSelect = byId('author-select');
  const searchResults = byId('search-results');
  const nodeSize = byId('node-size');
  const labelDisplay = byId('label-display');
  const layoutMode = byId('layout-mode');
  const showIsolated = byId('show-isolated');
  const uiThemeSelect = byId('ui-theme');
  const fontStyleSelect = byId('font-style');
  const options = byId('view-options');
  const optionsToggle = byId('toggle-options');
  let yearLayout = createYearLayout(authorDirectory);
  let byYear = false;
  const ignoreGraphTouchClick = initGraphTouch(surface);
  const nodeWidth = 47;
  const nodeHeight = 34;
  const assets = new URL((root.dataset.assetBase || '.').replace(/\/$/, '') + '/', document.baseURI);
  const showThumbnails = !menuImages || Boolean(root.dataset.assetBase);
  root.dataset.snapshot = data.manifest.id;
  root.dataset.settings = 'closed';
  root.addEventListener('error', thumbError, true);

  const themeOptions = (Array.isArray(menuThemes) ? menuThemes : []).filter(theme =>
    theme && typeof theme.id === 'string' && theme.id && Array.isArray(theme.fonts) && theme.fonts.length);
  const themeById = new Map(themeOptions.map(theme => [theme.id, theme]));
  const fallbackTheme = {
    id: 'Default_Custom', label: '默认（自定义）', baseBg: [49, 25, 29], altBg: [97, 73, 77],
    shadow: [0, 0, 0], fonts: Array.from({ length: 7 }, () => ({ base: [215, 215, 215], alt: [215, 171, 171] }))
  };
  const defaultThemeId = themeById.has(defaultMenuTheme) ? defaultMenuTheme
    : (themeOptions[0]?.id ?? fallbackTheme.id);
  const defaultFont = Number.isInteger(defaultFontStyle) && defaultFontStyle >= 0 && defaultFontStyle < 7
    ? defaultFontStyle : 0;
  const storedSettings = readStoredSettings();
  let sizeMode = [...nodeSize.options].some(option => option.value === storedSettings.nodeSize)
    ? storedSettings.nodeSize : 'pagerank';
  nodeSize.value = sizeMode;
  if ([...language.options].some(option => option.value === storedSettings.language)) language.value = storedSettings.language;
  const eventYears = [...new Set([...chronicle.yearsByEvidence.values()].flatMap(years => [...years]))].sort().reverse();
  for (const year of eventYears) eventYear.append(new Option(year, year));
  const updateLanguage = translateControls(root, language);
  const years = [...new Set(chronicle.releases.map(release => release.date.slice(0, 4)))].sort().reverse();
  chronicleYear.replaceChildren(...years.map(year => new Option(year, year)));
  let currentThemeId = typeof storedSettings.menuTheme === 'string' && themeById.has(storedSettings.menuTheme)
    ? storedSettings.menuTheme : defaultThemeId;
  let currentFontStyle = Number.isInteger(storedSettings.fontStyle) && storedSettings.fontStyle >= 0 &&
    storedSettings.fontStyle < 7 ? storedSettings.fontStyle : defaultFont;
  let canvasPalette = { base: '#f9f2ff', alt: '#fff1a3' };

  if (themeOptions.length) {
    for (const theme of themeOptions) {
      const option = element('option', theme.label || theme.id);
      option.value = theme.id;
      uiThemeSelect.append(option);
    }
  } else {
    const option = element('option', fallbackTheme.label);
    option.value = fallbackTheme.id;
    uiThemeSelect.append(option);
    themeById.set(fallbackTheme.id, fallbackTheme);
  }
  uiThemeSelect.value = currentThemeId;
  fontStyleSelect.value = String(currentFontStyle);
  applyMenuTheme(currentThemeId, currentFontStyle);

  function readStoredSettings() {
    try {
      const raw = window.localStorage?.getItem(settingsStorageKey);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function storeSettings() {
    try {
      window.localStorage?.setItem(settingsStorageKey, JSON.stringify({
        menuTheme: currentThemeId, fontStyle: currentFontStyle, language: language.value, nodeSize: sizeMode
      }));
    } catch {
      // Storage is optional (private mode, file URLs, embedded previews).
    }
  }

  function themeAsset(themeId, file) {
    if (menuImages) return menuImages[themeId]?.[file] ?? '';
    try {
      return new URL(`assets/ui/${encodeURIComponent(themeId)}/${file}`, assets).href;
    } catch {
      return '';
    }
  }

  function applyMenuTheme(themeId, fontStyle) {
    const theme = themeById.get(themeId) ?? themeById.get(defaultThemeId) ?? fallbackTheme;
    const baseBg = rgbChannels(theme.baseBg) ?? fallbackTheme.baseBg;
    const altBg = rgbChannels(theme.altBg) ?? fallbackTheme.altBg;
    const shadow = rgbChannels(theme.shadow) ?? fallbackTheme.shadow;
    const fonts = Array.isArray(theme.fonts) && theme.fonts.length ? theme.fonts : fallbackTheme.fonts;
    const safeFontStyle = Number.isInteger(fontStyle) && fontStyle >= 0 && fontStyle < fonts.length ? fontStyle : 0;
    const font = fonts[safeFontStyle] ?? fonts[0];
    const fontBase = rgbChannels(font?.base) ?? [255, 255, 255];
    const fontAlt = rgbChannels(font?.alt) ?? fontBase;
    // Theme fonts can be dark on dark or pale on light backgrounds; keep the selected style's
    // first readable colour, preferring its base/alt colours before a monochrome fallback.
    const baseText = readableColor([fontBase, fontAlt], baseBg);
    const altText = readableColor([fontAlt, fontBase], baseBg);
    const selectedText = readableColor([fontAlt, fontBase], altBg);
    const mutedText = readableColor([blendColor(baseText, baseBg, 0.32), baseText], baseBg);
    const containerBg = themeAsset(theme.id, 'containerbg.png');
    const borderImage = themeAsset(theme.id, 'border.png');
    const arrowUp = themeAsset(theme.id, 'arrowup.png');
    const arrowDown = themeAsset(theme.id, 'arrowdown.png');
    const variables = {
      '--theme-container-bg': containerBg ? `url("${containerBg}")` : 'none',
      '--theme-border': borderImage ? `url("${borderImage}")` : 'none',
      '--theme-arrow-up': arrowUp ? `url("${arrowUp}")` : 'none',
      '--theme-arrow-down': arrowDown ? `url("${arrowDown}")` : 'none',
      '--theme-base-bg': rgba(baseBg),
      '--theme-alt-bg': rgba(altBg),
      '--theme-shadow': rgba(shadow),
      '--theme-base': rgba(baseText),
      '--theme-alt': rgba(altText),
      '--theme-selected-text': rgba(selectedText),
      '--theme-muted': rgba(mutedText)
    };
    for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value);
    currentThemeId = theme.id;
    currentFontStyle = safeFontStyle;
    root.dataset.menuTheme = theme.id;
    root.dataset.fontStyle = String(safeFontStyle);
    if (uiThemeSelect) uiThemeSelect.value = theme.id;
    if (fontStyleSelect) fontStyleSelect.value = String(safeFontStyle);
    canvasPalette = { base: rgba(baseText), alt: rgba(altText) };
    if (document.body?.classList?.contains('author-explorer-page')) {
      document.body.style.backgroundColor = rgba(baseBg);
    }
  }

  const makeNodes = () => data.nodes.map(author => ({ ...author, roles: authors.get(author.id)?.roles ?? author.roles ?? [] }));
  let graphNodes = makeNodes();
  let metrics;
  let scales;
  function applyNodeSizes() {
    scales = nodeScales(metrics, nodeSize.value);
    for (const node of graphNodes) node.sizeScale = scales.get(node.id);
  }
  function measureView() {
    metrics = nodeMetrics(graphNodes, chronicle.links, catalog ? worldDirectory : []);
    applyNodeSizes();
  }
  measureView();
  let layoutNodes = connectedNodes(graphNodes, currentLinks);
  let layout = createCommunityLayout(layoutNodes, currentLinks, { nodeWidth, nodeHeight });
  let nodesById = new Map(layoutNodes.map(node => {
    const { x, y } = layout.authors.get(node.id);
    Object.assign(node, { x, y });
    return [node.id, node];
  }));
  const prioritized = () => layoutNodes.filter(node => layout.authors.get(node.id).priority)
    .sort((a, b) => layout.authors.get(a.id).rank - layout.authors.get(b.id).rank);
  let priorityNodes = prioritized();
  let sceneNodes = layoutNodes;
  let isolatedAuthor = null;
  const sceneLinks = () => currentLinks.map(edge => {
    const pair = layout.pairByLink.get(edge.id);
    return {
      ...edge, source: nodesById.get(edge.from), target: nodesById.get(edge.to),
      curve: relationshipCurvature(edge, pair),
      pairWeight: pair.normalized
    };
  });
  let graphLinks = sceneLinks();

  let activeNodes = new Set();
  let visibleLinks = new Map();
  let edgeStyles = new Map();
  let firstFit = true;
  const freePositions = new Map();
  const photos = new Map();
  const handshake = new Path2D(handshakePath);
  const graph = new ForceGraph(surface)
    .graphData({ nodes: sceneNodes, links: graphLinks })
    .backgroundColor('rgba(0,0,0,0)')
    .nodeRelSize(nodeWidth / 2)
    .nodeVal(node => node.sizeScale ** 2)
    .minZoom(0.035)
    .maxZoom(4.2)
    .nodeCanvasObject(drawNode)
    .nodePointerAreaPaint((node, color, ctx) => {
      ctx.fillStyle = color;
      const width = nodeWidth * node.sizeScale;
      const height = nodeHeight * node.sizeScale;
      ctx.fillRect(node.x - width / 2, node.y - height / 2, width, height);
    })
    .linkVisibility(link => state.edge === link.id || edgeStyles.has(link.id))
    .linkColor(link => {
      const type = types[link.type];
      if (state.edge === link.id) return type.selectedColor;
      return edgeStyles.get(link.id) === 'weak' ? type.color + '47' : type.color;
    })
    .linkWidth(link => {
      const width = Math.min(6, 1.25 + Math.log2(link.weight) + 1.6 * link.pairWeight);
      return state.edge !== link.id && edgeStyles.get(link.id) === 'weak' ? width * 0.65 : width;
    })
    .linkCurvature(link => link.curve)
    .linkCanvasObjectMode(() => 'after')
    .linkCanvasObject((link, ctx) => {
      if (!link.bidirectional) return;
      const dx = link.target.x - link.source.x;
      const dy = link.target.y - link.source.y;
      const t = 0.23;
      const bend = 2 * link.curve * t * (1 - t);
      const slope = 2 * link.curve * (1 - 2 * t);
      ctx.save();
      ctx.translate(link.source.x + t * dx + bend * dy, link.source.y + t * dy - bend * dx);
      ctx.rotate(Math.atan2(dy - slope * dx, dx + slope * dy));
      ctx.fillStyle = graph.linkColor()(link);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(6, -2.6);
      ctx.lineTo(6, 2.6);
      ctx.fill();
      ctx.restore();
    })
    .linkDirectionalArrowLength(6)
    .linkDirectionalArrowRelPos(0.77)
    .onRenderFramePre(drawYearGuides)
    .onRenderFramePost(drawOverviewLabels)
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
        if (!state.author) fitView(0);
      }
    })
    .d3VelocityDecay(layoutVelocityDecay)
    .warmupTicks(55)
    .cooldownTicks(145);

  graph.d3Force('link', null).d3Force('center', null);
  function applyLayout() {
    graph.d3Force('author-pairs', layout.createSpringForce())
      .d3Force('collide', layout.createCollisionForce())
      .d3Force('placement', layout.createPlacementForce({ isYear: () => byYear, yearLayout }));
    graph.d3Force('charge').strength(layout.charge).distanceMax(500);
  }
  applyLayout();

  function rebuildLayout() {
    currentLinks = filterChronicleLinks(chronicle, enabledTypes(), eventYear.value);
    layoutNodes = showIsolated.getAttribute('aria-pressed') === 'true'
      ? graphNodes : connectedNodes(graphNodes, currentLinks);
    nodesById = new Map(layoutNodes.map(node => [node.id, node]));
    layout = createCommunityLayout(layoutNodes, currentLinks, { nodeWidth, nodeHeight });
    for (const node of layoutNodes) {
      const { x, y } = layout.authors.get(node.id);
      node.x = x;
      node.y = byYear ? yearLayout.target(node) : y;
      if (byYear) freePositions.set(node.id, { x, y });
      node.vx = 0;
      node.vy = 0;
    }
    graphLinks = sceneLinks();
    priorityNodes = prioritized();
    applyLayout();
    isolatedAuthor = null;
    sceneNodes = layoutNodes;
    graph.graphData({ nodes: sceneNodes, links: graphLinks });
    firstFit = true;
    graph.d3ReheatSimulation();
    render();
  }
  edgeDisplay.addEventListener('click', () => {
    edgeDisplay.setAttribute('aria-pressed', String(edgeDisplay.getAttribute('aria-pressed') !== 'true'));
    render();
  });
  showIsolated.addEventListener('click', () => {
    showIsolated.setAttribute('aria-pressed', String(showIsolated.getAttribute('aria-pressed') !== 'true'));
    rebuildLayout();
    fitView();
  });
  layoutMode.addEventListener('change', () => {
    const nextByYear = layoutMode.value === 'year';
    if (nextByYear === byYear) return;
    byYear = nextByYear;
    for (const node of layoutNodes) {
      if (byYear) {
        freePositions.set(node.id, { x: node.x, y: node.y });
        node.y = yearLayout.target(node);
      } else {
        Object.assign(node, freePositions.get(node.id));
      }
      node.vx = 0;
      node.vy = 0;
    }
    if (isolatedAuthor) {
      const [node] = sceneNodes;
      node.y = node.fy = byYear ? yearLayout.target(node) : 0;
    }
    fitView(0);
    firstFit = true;
    graph.d3ReheatSimulation();
  });
  const observer = new ResizeObserver(entries => {
    const { width, height } = entries[0].contentRect;
    if (width > 0 && height > 0) {
      graph.width(width).height(height);
      if (!state.author) fitView(0);
    }
  });
  observer.observe(surface);
  const toolbarObserver = new ResizeObserver(() => {
    root.style.setProperty('--toolbar-bottom', controls.offsetTop + controls.offsetHeight + 10 + 'px');
  });
  toolbarObserver.observe(controls);

  function loadPhotos() {
    photos.clear();
    for (const author of data.nodes) {
      const photo = author.firstWorld?.image ?? author.image;
      const src = imageUrl(photo?.src);
      if (!src) continue;
      const bitmap = new Image();
      bitmap.addEventListener('load', () => graph.nodeCanvasObject(drawNode), { once: true });
      bitmap.addEventListener('error', () => {
        if (photos.get(author.id) === bitmap) photos.delete(author.id);
        graph.nodeCanvasObject(drawNode);
      }, { once: true });
      bitmap.src = src;
      photos.set(author.id, bitmap);
    }
  }
  loadPhotos();

  function drawNode(node, ctx, scale) {
    const selected = state.author === node.id;
    const hovered = state.hover === node.id;
    const image = photos.get(node.id);
    const width = nodeWidth * node.sizeScale;
    const height = nodeHeight * node.sizeScale;
    const x = node.x - width / 2;
    const y = node.y - height / 2;
    ctx.save();
    ctx.globalAlpha = activeNodes.has(node.id) || hovered ? 1 : 0.2;
    ctx.fillStyle = '#332746';
    ctx.fillRect(x, y, width, height);
    if (image?.complete && image.naturalWidth) {
      const cropHeight = Math.min(image.naturalHeight, image.naturalWidth * nodeHeight / nodeWidth);
      const cropWidth = cropHeight * nodeWidth / nodeHeight;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(image, (image.naturalWidth - cropWidth) / 2, (image.naturalHeight - cropHeight) / 2,
        cropWidth, cropHeight, x, y, width, height);
    } else {
      ctx.fillStyle = '#483858';
      for (let step = 4; step < width - 4; step += 6) ctx.fillRect(x + step, y + 4, 1, height - 8);
      if (isContributorWithoutWorld(node)) {
        ctx.translate(node.x - 12, node.y - 12);
        ctx.strokeStyle = '#e9d9ff';
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.lineWidth = 1.7;
        ctx.stroke(handshake);
        ctx.translate(12 - node.x, 12 - node.y);
      } else if (isComposerWithoutWorld(node) || data.fangames) {
        ctx.fillStyle = '#e9d9ff';
        ctx.font = 'bold 18px "MS Gothic", Consolas, "Microsoft YaHei", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(data.fangames ? firstGlyph(node.name) : '♪', node.x, node.y);
      }
    }
    ctx.strokeStyle = selected ? '#fff1a3' : (hovered ? '#f5e9ff' : '#a797c7');
    ctx.lineWidth = (selected || hovered ? 2.2 : 1.1) / scale;
    ctx.strokeRect(x, y, width, height);
    if (labelVisible(node, selected, hovered, scale)) {
      drawExplorerCaption(ctx, node.name, node.x, node.y, width - 3,
        Math.max(7, 12 / scale), selected || hovered ? canvasPalette.alt : canvasPalette.base);
    }
    ctx.restore();
  }

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = localize(text);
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
      if (source.revision && !source.license) item.append(element('div', 'Wiki · ' + source.revision, 'muted'));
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

  function rolesOf(author) {
    return Array.isArray(author?.roles) ? author.roles : [];
  }

  function pureRole(author, role) {
    const roles = rolesOf(author);
    return !author?.firstWorld && roles.includes(role) && roles.every(value => value === role || value === '作者目录');
  }

  const isComposerWithoutWorld = author => pureRole(author, '作曲署名');
  const isContributorWithoutWorld = author => pureRole(author, '贡献署名');

  function labelVisible(node, selected, hovered, scale) {
    const mode = labelDisplay.value;
    if (mode === 'never') return false;
    if (mode === 'hover') return hovered;
    if (mode === 'select') return selected;
    if (mode === 'always' || selected || hovered) return true;
    return activeNodes.has(node.id) && scale >= 0.85;
  }

  function drawOverviewLabels(ctx, scale) {
    if (labelDisplay.value !== 'priority' || scale >= 0.85 || isolatedAuthor) return;
    const boxes = [];
    ctx.save();
    ctx.font = 10 / scale + 'px "MS Gothic", Consolas, monospace';
    ctx.fillStyle = canvasPalette.base;
    ctx.strokeStyle = '#110b1d';
    ctx.lineWidth = 2 / scale;
    ctx.lineJoin = 'round';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const node of priorityNodes) {
      if (!activeNodes.has(node.id) || node.id === state.author || node.id === state.hover) continue;
      if (scale < 0.24 && layout.authors.get(node.id).rank !== 0) continue;
      const y = node.y + nodeHeight * node.sizeScale / 2 + 7 / scale;
      const width = Math.min(76 / scale, ctx.measureText(node.name).width);
      const box = { x: node.x, y, width };
      if (boxes.some(other => Math.abs(other.x - box.x) < (other.width + box.width) / 2 + 4 / scale &&
        Math.abs(other.y - box.y) < 12 / scale)) continue;
      boxes.push(box);
      ctx.strokeText(node.name, node.x, y, width);
      ctx.fillText(node.name, node.x, y, width);
    }
    ctx.restore();
  }

  function firstGlyph(value) {
    return Array.from(String(value ?? '').trim())[0] ?? '·';
  }

  function imageUrl(src) {
    if (!showThumbnails || typeof src !== 'string' || !src.trim()) return '';
    try {
      const url = new URL(src, assets);
      return ['https:', 'http:', 'file:', 'blob:'].includes(url.protocol) ? url.href : '';
    } catch {
      return '';
    }
  }

  function imagePageUrl(image) {
    const page = image?.page;
    const href = typeof page === 'string' ? page : page?.url;
    return typeof href === 'string' && /^https?:\/\//i.test(href) ? href : '';
  }

  function externalLink(text, href, className) {
    const link = element('a', text, className);
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }

  function thumbFrame(glyph, kind, { decorative = false, title = '' } = {}) {
    const frame = element('span', '', 'thumb thumb-' + kind);
    if (decorative) frame.setAttribute('aria-hidden', 'true');
    if (title) frame.title = title;
    const fallback = element('span', glyph, 'thumb-fallback');
    fallback.setAttribute('aria-hidden', 'true');
    if (glyph === 'handshake') {
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('viewBox', '0 0 24 24');
      const path = document.createElementNS(icon.namespaceURI, 'path');
      path.setAttribute('d', handshakePath);
      icon.append(path);
      fallback.replaceChildren(icon);
    }
    frame.append(fallback);
    return frame;
  }

  function appendThumbImage(frame, image, alt = '') {
    const src = imageUrl(image?.src);
    if (!src) return false;
    const img = element('img', '', 'thumb-image');
    img.alt = alt;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.draggable = false;
    img.src = src;
    frame.append(img);
    return true;
  }

  // One capture-phase listener handles every thumbnail, including lists that are re-rendered often.
  function thumbError(event) {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.classList.contains('thumb-image')) return;
    const frame = image.closest('.thumb');
    if (frame) frame.classList.add('thumb-failed');
    const scope = image.closest('.thumb-figure, .catalog-world, #authors li');
    if (scope) for (const note of scope.querySelectorAll('.thumb-error')) note.hidden = false;
    image.remove();
  }

  function thumbAlt(image, fallbackName) {
    return typeof image?.label === 'string' && image.label.trim() ? image.label : fallbackName + ' 缩略图';
  }

  // The catalogue list stays compact: credit and the Yume Wiki marker are visible, while the
  // full credit/rights text is exposed through title (and in full in the author detail panel).
  function attributionLine(image) {
    const attribution = element('small', '', 'thumb-attribution');
    const credit = typeof image?.credit === 'string' ? image.credit.trim() : '';
    const rights = typeof image?.rights === 'string' ? image.rights.trim() : '';
    const page = imagePageUrl(image);
    const full = [credit, rights].filter(Boolean).join(' · ');
    if (full) attribution.title = full;
    const linked = text => {
      if (!page) return element('span', text);
      const link = externalLink(text, page);
      if (full) link.title = full;
      return link;
    };
    attribution.append(element('span', '图 · '));
    if (credit && /yume\s*wiki/i.test(credit)) {
      attribution.append(linked(credit));
    } else {
      attribution.append(linked('Yume Wiki'));
      if (credit) attribution.append(element('span', ' · '), linked(credit));
    }
    return attribution;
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
      ctx.fillText(localize(name), start, y - 4 / scale);
    }
    ctx.restore();
  }

  function fitView(ms = 300) {
    if (sceneNodes.length) graph.zoomToFit(ms, 55, node => activeNodes.has(node.id));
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
    if (kind === 'authors') renderAuthors();
    byId('toggle-authors').setAttribute('aria-expanded', String(kind === 'authors'));
    byId('toggle-evidence').setAttribute('aria-expanded', String(kind === 'relations'));
    renderPanel();
  }

  function clearSelection() {
    if (!state.author && !state.edge && !search.value) return;
    state.author = null;
    state.edge = null;
    search.value = '';
    direction.value = 'all';
    closeSuggestions();
    render();
  }

  function selectAuthor(id, moveFocus = true, zoom = true) {
    state.author = id;
    state.edge = null;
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
    const event = chronicle.evidence[visibleLinks.get(id)[0]]?.event;
    if (event) chronicleYear.value = event.date.slice(0, 4);
    showPanel('relations');
    graph.linkVisibility(graph.linkVisibility());
    graph.linkWidth(graph.linkWidth());
    graph.linkColor(graph.linkColor());
    if (moveFocus) panelTitle.focus();
  }

  function updateGraph() {
    const isolated = state.author && !nodesById.has(state.author) ? state.author : null;
    if (isolated !== isolatedAuthor) {
      isolatedAuthor = isolated;
      if (isolated) {
        const author = authors.get(isolated);
        const y = byYear ? yearLayout.target(author) : 0;
        sceneNodes = [{ ...author, sizeScale: scales.get(isolated) ?? 1, x: 0, y, fx: 0, fy: y }];
      } else {
        sceneNodes = layoutNodes;
        if (byYear) for (const node of sceneNodes) node.y = yearLayout.limit(node, node.y);
      }
      graph.graphData({ nodes: sceneNodes, links: isolated ? [] : graphLinks });
    }
    const matches = new Set(matchingAuthors().map(author => author.id));
    const eligible = [];
    activeNodes = state.author ? new Set([state.author]) : new Set(matches);
    visibleLinks = new Map();
    direction.disabled = !state.author;
    for (const link of currentLinks) {
      if (!state.author && !matches.has(link.from) && !matches.has(link.to)) continue;
      if (state.author) {
        const outgoing = link.from === state.author;
        const incoming = link.to === state.author;
        if (!(outgoing || incoming)) continue;
        if (!link.bidirectional && direction.value === 'out' && !outgoing) continue;
        if (!link.bidirectional && direction.value === 'in' && !incoming) continue;
      }
      if (link.evidence.length === 0) continue;
      eligible.push(link);
      visibleLinks.set(link.id, link.evidence);
      if (state.author || !normalized(search.value)) {
        activeNodes.add(link.from);
        activeNodes.add(link.to);
      }
    }
    edgeStyles = overviewEdgeStyles(eligible, layout.pairByLink, {
      showAll: edgeDisplay.getAttribute('aria-pressed') === 'true', focused: Boolean(state.author)
    });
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
      const control = button('', () => selectAuthor(author.id));
      control.dataset.id = author.id;
      control.setAttribute('aria-pressed', String(state.author === author.id));
      const first = author.firstWorld;
      const image = first?.image ?? author.image;
      const composer = isComposerWithoutWorld(author);
      let glyph = firstGlyph(author.name);
      let hint = '无投稿世界';
      let note = '无投稿世界';
      if (data.fangames) {
        hint = author.imageWork?.title ?? author.name;
        note = '';
      } else if (isContributorWithoutWorld(author)) {
        glyph = 'handshake';
        hint = note = '贡献作者';
      } else if (image) {
        glyph = firstGlyph(first.name);
        hint = `首作 · ${first.name}`;
        note = '';
      } else if (composer) {
        glyph = '♪';
        hint = '乐曲作者 · 无投稿世界';
        note = '乐曲作者';
      } else if (first) {
        glyph = firstGlyph(first.name);
        hint = `首作 · ${first.name}（缩略图暂未提供）`;
        note = '';
      }
      const thumb = thumbFrame(glyph, 'author', { decorative: true, title: hint });
      if (image) appendThumbImage(thumb, image, '');
      control.append(thumb, element('span', author.name, 'author-name'));
      if (note) {
        const label = element('span', note, 'author-note');
        label.setAttribute('aria-hidden', 'true');
        control.append(label);
      }
      control.title = localize(hint);
      item.append(control);
      authorList.append(item);
    }
    if (!authorList.children.length) authorList.append(element('li', '没有匹配的署名。', 'muted'));
  }

  function imageFigure(first) {
    const image = first.image;
    const figure = element('figure', '', 'thumb-figure');
    const frame = thumbFrame(firstGlyph(first.name), 'detail', {
      title: [image.label, image.credit, image.rights].filter(Boolean).join(' · ')
    });
    const shown = appendThumbImage(frame, image, thumbAlt(image, first.name));
    figure.append(frame);
    const caption = element('figcaption');
    const credit = typeof image.credit === 'string' ? image.credit.trim() : '';
    const rights = typeof image.rights === 'string' ? image.rights.trim() : '';
    const page = imagePageUrl(image);
    if (credit) caption.append(element('p', '图片署名：' + credit, 'thumb-credit'));
    if (rights) caption.append(element('p', rights, 'muted'));
    if (page) {
      const line = element('p', '', 'muted');
      line.append(externalLink('Yume Wiki 文件页', page));
      caption.append(line);
    }
    if (!shown && showThumbnails) caption.append(element('p', '缩略图地址无效，已显示占位。', 'muted'));
    const failure = element('p', '缩略图加载失败，已显示占位。', 'thumb-error');
    failure.hidden = true;
    caption.append(failure);
    figure.append(caption);
    return figure;
  }

  function renderAuthor(id) {
    const author = authors.get(id);
    const first = author.firstWorld;
    details.append(element('h3', author.name));
    if (author.aliases.length) details.append(element('p', author.aliases.join(' · '), 'muted'));
    if (view !== 'works') {
      for (const [name, ids] of authorViews) {
        if (name !== view && ids.has(id)) details.append(button(viewNames[name], () => switchView(name, ids.get(id))));
      }
    }
    if (data.fangames) {
      renderFangame(author);
      return;
    }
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
      const composer = isComposerWithoutWorld(author);
      const contributor = isContributorWithoutWorld(author);
      const empty = element('div', '', 'thumb-empty');
      empty.append(thumbFrame(contributor ? 'handshake' : composer ? '♪' : firstGlyph(author.name), 'detail', {
        decorative: true,
        title: contributor ? localize('贡献作者') : composer ? '乐曲作者 · 无投稿世界' : '无投稿世界'
      }));
      details.append(empty,
        element('p', contributor ? '贡献作者' : composer ? '首作 · 乐曲作者（无投稿世界）' : '首作 · 无投稿世界或待核'),
        element('p', composer
          ? '目录记录了其作曲署名，但没有作为主创投稿的世界；不显示首作缩略图。'
          : '目录未记录其作为主创的投稿世界（可能待核或未收录）；不显示首作缩略图。', 'muted'));
      return;
    }
    details.append(element('p', `首作 · ${first.name} · ${first.added}`));
    if (first.jointDebuts.length > 1) {
      details.append(element('p', '同批首作：' + first.jointDebuts.join('、'), 'muted'));
    }
    if (first.image) {
      details.append(imageFigure(first));
      const imageSources = Array.isArray(first.image.sources) ? first.image.sources : [];
      if (imageSources.length) {
        const sources = element('details', '', 'thumb-sources');
        sources.append(element('summary', '缩略图来源与许可'), sourceList(imageSources));
        details.append(sources);
      }
    } else {
      const empty = element('div', '', 'thumb-empty');
      empty.append(thumbFrame(firstGlyph(first.name), 'detail', {
        decorative: true,
        title: `首作 · ${first.name}（缩略图暂未提供）`
      }));
      details.append(empty, element('p', '首作缩略图暂不可用', 'muted'));
      const source = worldDirectory.find(world => world.title === first.name)?.imageSource;
      if (source) details.append(sourceList([source]));
    }
    details.append(sourceList(first.sources));
  }

  function renderFangame(node) {
    const work = node.imageWork;
    const timeline = node.timeline;
    const yearLabel = view === 'works' ? '发行年份' : '首作发行年份';
    details.append(element('p', localize(yearLabel) + ' · ' + (timeline?.year ?? localize('未知')), 'muted'));
    if (timeline && view === 'authors') {
      details.append(button(timeline.work.title, () => switchView('works', String(timeline.work.id))));
      details.append(sourceList([timeline.source]));
    }
    const frame = thumbFrame(firstGlyph(node.name), 'detail', { title: work?.title ?? node.name });
    if (work?.image?.src) {
      appendThumbImage(frame, work.image, thumbAlt(work.image, work.title));
      details.append(frame, element('p', localize('标题画面') + ' · ' + work.title), attributionLine(work.image));
      details.append(element('p', work.image.rights, 'muted'));
    } else details.append(frame);
    if (view === 'authors') {
      details.append(sourceList([node.source, node.identitySource].filter(Boolean)));
      for (const game of node.works) {
        if (game !== timeline?.work && game !== work) {
          details.append(button(game.title, () => switchView('works', String(game.id))));
        }
      }
      return;
    }
    const count = work.status === 'review' ? '已确认人数' : '制作者';
    details.append(element('p', [work.date, work.creator].filter(Boolean).join(' · ')));
    details.append(element('p', localize(count) + ' · ' + work.authors.length));
    if (work.status === 'review') details.append(element('p', '署名待核', 'muted'));
    if (work.status === 'large') details.append(element('p', '大型合作派生', 'muted'));
    for (const id of work.authors) {
      details.append(button(data.fangames.authors.get(id).name, () => switchView('authors', id)));
    }
    const sources = [work.dateSource ?? work.source, ...work.sources];
    if (work.image) {
      sources.push({ title: work.image.title, url: work.image.page, revision: work.image.revision });
      if (work.image.licenseNote) details.append(externalLink('CC BY-SA 3.0', work.image.licenseNote));
      if (!work.image.src) details.append(element('p', '标题画面暂不可用', 'muted'));
    }
    details.append(sourceList(sources));
  }

  function worldItem(world, authorId) {
    if (data.fangames) {
      const item = element('li', '', 'catalog-world');
      const image = world.image && typeof world.image === 'object' ? world.image : null;
      const frame = thumbFrame(firstGlyph(world.title), 'world', { title: world.title });
      const shown = image ? appendThumbImage(frame, image, thumbAlt(image, world.title)) : false;
      const info = element('div', '', 'world-info');
      info.append(button(world.title, () => switchView('works', String(world.id))));
      info.append(element('small', world.creator, 'muted'), externalLink('Yume Wiki', world.source.url));
      if (image) {
        info.append(attributionLine(image));
        const failure = element('small', shown ? '缩略图加载失败' : '缩略图地址无效', 'thumb-error');
        failure.hidden = shown || !showThumbnails;
        info.append(failure);
      }
      item.append(frame, info);
      return item;
    }
    const item = element('li', '', 'catalog-world');
    const image = world.image;
    const imageMeta = image && typeof image === 'object' ? image : null;
    let thumbShown = false;
    if (imageMeta) {
      const frame = thumbFrame(firstGlyph(world.title), 'world', {
        title: [imageMeta.credit, imageMeta.rights].filter(Boolean).join(' · ')
      });
      thumbShown = appendThumbImage(frame, imageMeta, thumbAlt(imageMeta, world.title));
      const thumbLink = externalLink('', world.url, 'world-thumb-link');
      thumbLink.setAttribute('aria-label', '在 Yume Wiki 查看 ' + world.title);
      thumbLink.tabIndex = -1;
      thumbLink.title = [imageMeta.label, imageMeta.credit, imageMeta.rights].filter(Boolean).join(' · ');
      thumbLink.append(frame);
      item.append(thumbLink);
    } else {
      const placeholder = element('span', '', 'world-thumb-link');
      placeholder.append(thumbFrame(firstGlyph(world.title), 'world', {
        decorative: true, title: '暂无 Yume Wiki 缩略图'
      }));
      item.append(placeholder);
    }
    const info = element('div', '', 'world-info');
    info.append(externalLink(world.title, world.url, 'world-title'));
    const primary = world.primary.map(id => authors.get(id)?.name ?? id).join('、');
    const contributors = world.contributors.map(id => authors.get(id)?.name ?? id).join('、');
    const version = world.added ? '加入 ' + world.added : '加入版本未注明';
    const scope = world.inSnapshot === 'present' ? '在 ' + data.manifest.version : world.inSnapshot === 'absent'
      ? '不在 ' + data.manifest.version : '快照状态待核';
    const credit = authorId ? (world.primary.includes(authorId) ? '主创' : '贡献署名') :
      (primary ? '主创 ' + primary : '主创未注明');
    info.append(element('small', [version, scope, credit].join(' · '), 'muted'));
    if (!authorId && contributors) info.append(element('small', '贡献署名 ' + contributors, 'muted'));
    if (imageMeta) {
      info.append(attributionLine(imageMeta));
      const failure = element('small', thumbShown ? '缩略图加载失败' : '缩略图地址无效', 'thumb-error');
      failure.hidden = thumbShown || !showThumbnails;
      info.append(failure);
    }
    if (world.imageSource) info.append(externalLink(world.imageSource.title, world.imageSource.url));
    item.append(info);
    return item;
  }

  function renderWorlds() {
    const term = normalized(byId('world-search').value);
    const scope = data.fangames ? 'all' : byId('world-scope').value;
    const matches = worldDirectory.filter(world => world.searchText.includes(term) &&
      (scope === 'all' || world.inSnapshot === (scope === 'snapshot' ? 'present' : 'unknown')));
    const shown = matches.slice(0, worldLimit);
    byId('world-results').replaceChildren(...shown.map(world => worldItem(world)));
    byId('world-count').textContent = localize('显示 ' + shown.length + ' / ' + matches.length + (data.fangames ? ' 部作品' : ' 个世界'));
    byId('world-next').hidden = matches.length <= worldLimit;
  }

  function edgeTitle(link) {
    return [authors.get(link.from).name, authors.get(link.to).name].join(link.bidirectional ? ' ↔ ' : ' → ');
  }

  function renderEvidence(link) {
    const facts = visibleLinks.get(link.id).map(id => chronicle.evidence[id]);
    details.append(element('h3', edgeTitle(link)), element('p',
      `${localize(types[link.type].label)} · ${localize(facts.length + ' 条证据')}`));
    if (link.type === 'music' && !facts[0]?.event) {
      const worlds = new Set(facts.map(fact => fact.world.id)).size;
      const tracks = new Set(facts.map(fact => fact.track)).size;
      details.append(element('p', `${worlds} 个使用世界 · ${tracks} 首曲目`, 'muted'));
    }
    for (const fact of facts) {
      const item = element('article', '', 'evidence');
      if (data.fangames) {
        item.append(element('h3', fact.title), ...fact.lines.map(line => element('p', line)), sourceList(fact.sources));
        details.append(item);
        continue;
      }
      if (fact.event) {
        appendEvent(item, fact.event);
        details.append(item);
        continue;
      }
      const descriptor = [fact.world.name, fact.destination, fact.track].filter(Boolean).join(' · ');
      item.append(element('h3', descriptor));
      if (fact.type === 'proxy') item.append(element('p', '代为实装', 'muted'));
      if (fact.subtype) item.append(element('p', subtypeNames[fact.subtype] ?? fact.subtype, 'muted'));
      for (const observation of fact.observations) {
        item.append(element('p', `${observation.version} · ${observation.text}`));
      }
      item.append(sourceList(fact.sources));
      details.append(item);
    }
  }

  function appendEvent(item, event) {
    const categories = { permission: '个别许可', decision: '本人决定', consultation: '协商',
      contact: '联络', request: '受托', joint: '共作' };
    const subtype = event.kind === 'proxy' ? '代为实装' : categories[event.interaction];
    const category = subtype ? localize('互动') + ' · ' + localize(subtype) : types[event.kind]?.label ?? '日志记录';
    item.append(element('h3', event.title), element('p',
      `${event.date} · ${event.version} · ${localize(category)}`, 'muted'),
    element('p', event.detail), sourceList(event.sources));
  }

  function renderChronicle() {
    const year = chronicleYear.value;
    const selected = currentLinks.find(link => link.id === state.edge);
    const events = chronicle.events.filter(event => event.date.startsWith(year) &&
      (!state.author || event.source === state.author || event.target === state.author) &&
      (!selected || (event.source === selected.from && event.target === selected.to)));
    byId('chronicle-events').replaceChildren(...(events.length ? events.map(event => {
      const item = element('li');
      item.append(element('p', `${authors.get(event.source).name} → ${authors.get(event.target).name}`));
      appendEvent(item, event);
      return item;
    }) : [element('li', '该年份没有匹配的事件')]));
    byId('chronicle-releases').replaceChildren(...chronicle.releases
      .filter(release => release.date.startsWith(year)).map(release => {
        const item = element('li', `${release.date} · ${release.v}`);
        item.append(sourceList([{ title: 'G3 更新日志', locator: `G3 ${release.page}:${release.line}`,
          url: `https://wikiwiki.jp/yumenikki-g3/changelog/${release.page}` }]));
        return item;
      }));
  }

  function renderPanel() {
    details.replaceChildren();
    relationshipList.replaceChildren();
    const status = byId('status');
    status.textContent = '';
    panelTitle.textContent = localize(state.panel === 'authors' ? (view === 'works' ? '作品' : '作者')
      : state.panel === 'worlds' ? (data.fangames ? '作品目录' : '世界目录') : '关系证据');
    if (state.panel !== 'relations') return;
    if (state.edge) renderEvidence(currentLinks.find(link => link.id === state.edge));
    else if (state.author) renderAuthor(state.author);
    if (view === '2kki' && byId('chronicle-panel').open) renderChronicle();
    for (const link of currentLinks) {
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
      const hasConnections = chronicle.links.some(link => link.from === state.author || link.to === state.author);
      status.textContent = localize(state.author && !hasConnections
        ? '这位作者已进入目录，关系快照暂未核验其跨作者关系。'
        : '当前搜索或筛选没有显示关系。');
    }
  }

  function render() {
    updateGraph();
    authorSelect.value = state.author ?? '';
    if (state.panel === 'authors') renderAuthors();
    else if (authorList.children.length) {
      for (const control of authorList.querySelectorAll('button')) {
        control.setAttribute('aria-pressed', String(control.dataset.id === state.author));
      }
    }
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
  direction.addEventListener('change', render);
  search.addEventListener('input', () => {
    state.author = null;
    state.edge = null;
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
  function fillDirectory() {
    authorSelect.replaceChildren(new Option(localize('全部'), ''));
    for (const author of authorDirectory) authorSelect.append(new Option(author.name, author.id));
  }
  fillDirectory();
  const banner = element('p', '', 'snapshot-message pixel-panel');
  banner.setAttribute('role', 'status');
  root.append(banner);
  function showMessage(text) {
    banner.hidden = !text;
    banner.textContent = localize(text);
  }

  function updateViewControls() {
    const works = view === 'works';
    const fan = Boolean(data.fangames);
    nodeSize.options[2].disabled = works;
    nodeSize.value = works && sizeMode === 'works' ? 'pagerank' : sizeMode;
    byId('toggle-authors').textContent = localize(works ? '作品' : '作者');
    byId('toggle-worlds').textContent = localize(fan ? '作品目录' : '世界');
    authorSelect.parentElement.firstChild.nodeValue = localize(works ? '作品' : '作者') + ' ';
    byId('world-search').parentElement.firstChild.nodeValue = localize(fan ? '搜索作品或作者' : '搜索世界或作者') + ' ';
    labelDisplay.options[0].textContent = localize(works ? '优先显示重要作品' : '优先显示重要作者');
    authorSelect.options[0].textContent = localize('全部');
    byId('world-scope').parentElement.hidden = fan;
    eventYear.parentElement.hidden = view !== '2kki';
    byId('chronicle-panel').hidden = view !== '2kki';
    layoutMode.options[1].textContent = localize(works ? '按发行年份' : fan ? '按首作发行年份' : '按加入年份');
    for (const button of kindButtons) button.hidden = !viewTypes[view].includes(button.dataset.type);
  }

  let request = 0;
  async function switchView(next, id) {
    const ticket = ++request;
    viewSelect.value = next;
    if (next === view) {
      showMessage(note);
      if (id) selectAuthor(id);
      return;
    }
    showMessage('正在加载视图…');
    let loaded;
    try {
      loaded = await loadView(next);
    } catch {
      if (ticket !== request) return;
      viewSelect.value = view;
      showMessage('视图数据读取或校验失败，请重试。');
      return;
    }
    if (ticket !== request) return;
    data = loaded.graph;
    note = loaded.note;
    view = next;
    root.dataset.snapshot = data.manifest.id;
    root.dataset.view = view;
    chronicle = view === '2kki' ? buildChronicle(data) : { ...data, yearsByEvidence: new Map() };
    Object.assign(state, { author: null, edge: null, hover: null });
    showPanel(null);
    authorList.replaceChildren();
    byId('world-results').replaceChildren();
    closeSuggestions();
    search.value = '';
    byId('world-search').value = '';
    byId('world-scope').value = 'all';
    worldLimit = 45;
    eventYear.value = 'all';
    direction.value = 'all';
    byId('chronicle-panel').open = false;
    for (const button of kindButtons) button.setAttribute('aria-pressed', 'true');
    prepareDirectory();
    fillDirectory();
    updateViewControls();
    yearLayout = createYearLayout(authorDirectory);
    freePositions.clear();
    graphNodes = makeNodes();
    measureView();
    loadPhotos();
    renderSnapshotLabel();
    showMessage(note);
    rebuildLayout();
    fitView(0);
    if (id && authors.has(id)) selectAuthor(id);
    else if (id) showMessage('当前快照中没有匹配的署名。');
  }
  root.dataset.view = view;
  updateViewControls();
  viewSelect.addEventListener('change', () => switchView(viewSelect.value));
  authorSelect.addEventListener('change', () => {
    if (authorSelect.value) selectAuthor(authorSelect.value, false);
    else clearSelection();
  });
  byId('clear-focus').addEventListener('click', () => {
    request++;
    controls.reset();
    edgeDisplay.setAttribute('aria-pressed', 'false');
    showIsolated.setAttribute('aria-pressed', 'false');
    layoutMode.value = byYear ? 'year' : 'free';
    viewSelect.value = view;
    showMessage(note);
    direction.value = 'all';
    for (const button of kindButtons) button.setAttribute('aria-pressed', 'true');
    labelDisplay.value = 'priority';
    clearSelection();
    rebuildLayout();
    fitView();
  });
  eventYear.addEventListener('change', () => {
    if (years.includes(eventYear.value)) chronicleYear.value = eventYear.value;
    rebuildLayout();
  });
  chronicleYear.addEventListener('change', renderChronicle);
  byId('chronicle-panel').addEventListener('toggle', event => {
    if (view === '2kki' && event.currentTarget.open) renderChronicle();
  });
  language.addEventListener('change', () => {
    updateLanguage();
    updateViewControls();
    showMessage(note);
    byId('toggle-controls').setAttribute('aria-label', localize(root.dataset.controls === 'open' ? '收起筛选' : '展开筛选'));
    renderSnapshotLabel();
    storeSettings();
    render();
    if (state.panel === 'worlds') renderWorlds();
  });
  byId('toggle-controls').addEventListener('click', event => {
    const open = root.dataset.controls !== 'open';
    root.dataset.controls = open ? 'open' : 'closed';
    event.currentTarget.setAttribute('aria-expanded', String(open));
    event.currentTarget.setAttribute('aria-label', localize(open ? '收起筛选' : '展开筛选'));
  });
  byId('toggle-authors').addEventListener('click', () => {
    showPanel(state.panel === 'authors' ? null : 'authors');
    if (state.panel) panelTitle.focus();
  });
  byId('toggle-evidence').addEventListener('click', () => {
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
  const syncOptionsOffset = () => {
    if (options.hidden) {
      root.style.removeProperty('--options-height');
      return;
    }
    root.style.setProperty('--options-height', options.offsetHeight + 46 + 'px');
  };
  const setOptionsOpen = open => {
    options.hidden = !open;
    root.dataset.settings = open ? 'open' : 'closed';
    optionsToggle.setAttribute('aria-expanded', String(open));
    syncOptionsOffset();
  };
  optionsToggle.addEventListener('click', () => setOptionsOpen(options.hidden));
  const closeSettingsOnEscape = event => {
    if (event.key !== 'Escape' || options.hidden) return;
    event.preventDefault();
    setOptionsOpen(false);
    optionsToggle.focus();
  };
  root.addEventListener('keydown', closeSettingsOnEscape);
  document.addEventListener('keydown', closeSettingsOnEscape);
  new ResizeObserver(() => syncOptionsOffset()).observe(options);
  syncOptionsOffset();

  for (const button of kindButtons) {
    button.addEventListener('click', () => {
      const pressed = button.getAttribute('aria-pressed') === 'true';
      button.setAttribute('aria-pressed', String(!pressed));
      rebuildLayout();
    });
  }
  uiThemeSelect.addEventListener('change', () => {
    applyMenuTheme(uiThemeSelect.value, Number(fontStyleSelect.value));
    storeSettings();
    graph.nodeCanvasObject(drawNode);
  });
  fontStyleSelect.addEventListener('change', () => {
    applyMenuTheme(currentThemeId, Number(fontStyleSelect.value));
    storeSettings();
    graph.nodeCanvasObject(drawNode);
  });
  nodeSize.addEventListener('change', () => {
    sizeMode = nodeSize.value;
    storeSettings();
    applyNodeSizes();
    rebuildLayout();
    fitView();
  });
  labelDisplay.addEventListener('change', () => graph.nodeCanvasObject(drawNode));
  byId('fit-view').addEventListener('click', () => fitView());
  function renderSnapshotLabel() {
    byId('version').textContent = data.manifest.version ? localize('Wiki 快照') + ' ' + data.manifest.version
      : localize(viewNames[view]);
    byId('version').title = localize('快照批次') + ' ' + data.manifest.id;
    byId('data-date').textContent = localize('采集') + ' ' + data.manifest.checked;
  }
  renderSnapshotLabel();
  byId('licenses').href = licenseUrl ?? new URL('third-party.txt', assets).href;
  showMessage(note);
  render();
}
