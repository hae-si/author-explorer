import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { worldVersionStatus } from '../src/catalog.js';
import { encodeWikiGraph } from './wiki-wire.mjs';
import { buildChronicle, filterChronicleLinks } from '../src/chronicle.js';
import { nodeMetrics, nodeScales } from '../src/node-size.js';
import { aggregateAuthorPairs, connectedNodes, overviewEdgeStyles } from '../src/community-layout.js';
import { buildFangameViews } from '../src/fangame-view.js';

const dist = new URL('../dist/', import.meta.url);
const fallback = JSON.parse(await readFile(new URL('graph.json', dist), 'utf8'));
const mock = { ...fallback, manifest: { ...fallback.manifest, id: 'browser-live-test' } };
const json = JSON.stringify({ query: { pages: [{ revisions: [{ slots: { main: {
  content: JSON.stringify(encodeWikiGraph(mock))
} } }] }] } });
const supplements = new Map();
for (const [name, file] of [['集体无意识', 'collective'], ['派生', 'fangames']]) {
  const content = await readFile(new URL('wiki/' + file + '.json', dist), 'utf8');
  supplements.set('梦2记作者关系图/' + name + '.json', JSON.stringify({
    query: { pages: [{ revisions: [{ slots: { main: { content } } }] }] }
  }));
}
const pages = new Map([
  ['/', ['index.html', 'text/html']], ['/style.css', ['style.css', 'text/css']],
  ['/explorer.js', ['explorer.js', 'text/javascript']],
  ['/gadget.js', ['wiki/Gadget-author-explorer.js', 'text/javascript']],
  ['/gadget.css', ['wiki/Gadget-author-explorer.css', 'text/css']]
]);
let unavailable = false;
let apiReads = 0;
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (path.startsWith('/assets/')) {
    try {
      const body = await readFile(new URL('.' + path, dist));
      const type = { '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' }[
        path.slice(path.lastIndexOf('.'))] ?? 'application/octet-stream';
      response.writeHead(200, { 'Content-Type': type }).end(body);
    } catch {
      response.writeHead(404).end();
    }
    return;
  }
  if (path === '/api.php') {
    apiReads++;
    const title = new URL(request.url, 'http://localhost').searchParams.get('titles');
    assert.ok(title === '梦2记作者关系图/数据.json' || supplements.has(title));
    response.writeHead(unavailable ? 503 : 200, { 'Content-Type': 'application/json' })
      .end(unavailable ? '{}' : supplements.get(title) ?? json);
    return;
  }
  if (path === '/wiki-test' || path === '/ordinary') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
      '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<link rel="stylesheet" href="/gadget.css"><p id="wiki-base">测试页正文</p>' +
      '<style>.skin-cosmos #mw-content select, .skin-cosmos #mw-content ' +
      'input:not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"])' +
      ':not([type="hidden"]):not([type="range"]):not([type="color"]) ' +
      '{ background-color: white !important; color: #202122 !important; }</style>' +
      (path === '/wiki-test' ? '<div class="skin-cosmos"><div id="mw-content">' +
        '<div id="author-explorer">Wiki 图谱占位</div></div></div>' : '') +
      '<script>window.mw={util:{wikiScript:()=>"/api.php",getUrl:()=>"/license-page"}};</script>' +
      '<script src="/gadget.js"></script>');
    return;
  }
  const file = pages.get(path);
  if (!file) { response.writeHead(404).end(); return; }
  try { response.writeHead(200, { 'Content-Type': file[1] + '; charset=utf-8' }).end(await readFile(new URL(file[0], dist))); }
  catch { response.destroy(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port;
const profile = await mkdtemp(join(tmpdir(), 'author-explorer-preflight-'));
const binary = process.env.AUTHOR_EXPLORER_BROWSER ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const browser = spawn(binary, ['--headless=new', '--no-first-run', '--disable-gpu',
  '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'],
{ windowsHide: true, stdio: 'ignore' });
let launchError;
browser.on('error', error => { launchError = error; });
let socket;
const deadline = setTimeout(() => {
  console.error('Browser preflight exceeded its 90-second deadline.');
  browser.kill();
  process.exit(1);
}, 90000);

try {
  let port;
  for (let attempt = 0; attempt < 100 && !port; attempt++) {
    if (launchError) throw launchError;
    port = await readFile(join(profile, 'DevToolsActivePort'), 'utf8')
      .then(contents => Number(contents.split(/\s+/)[0])).catch(() => null);
    if (!port) await delay(100);
  }
  assert.ok(port, 'Browser did not open a DevTools port');
  const targets = await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json());
  socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  const callbacks = new Map();
  const errors = [];
  let sequence = 0;
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
    const callback = callbacks.get(message.id);
    if (callback) {
      callbacks.delete(message.id);
      callback(message);
    }
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  function command(method, params) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      callbacks.set(id, message => message.error ? reject(new Error(message.error.message)) : resolve(message.result));
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const response = await command('Runtime.evaluate', { expression, returnByValue: true });
    if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails));
    return response.result.value;
  }
  async function waitFor(expression, message, attempts = 100) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (await evaluate(expression)) return;
      await delay(100);
    }
    throw new Error(message ?? 'Timed out waiting for: ' + expression);
  }
  let navigation = 0;
  async function navigate(path) {
    const url = base + path + '?preflight=' + ++navigation;
    await command('Page.navigate', { url });
    const marker = path === '/ordinary' ? '#wiki-base' : '#version';
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await evaluate(`location.href === ${JSON.stringify(url)} &&
        document.readyState === 'complete' && !!document.querySelector('${marker}')?.textContent`)) return;
      await delay(100);
    }
    throw new Error('Page did not finish mounting: ' + path);
  }
  async function snapshotId() {
    return evaluate("document.querySelector('#author-explorer')?.dataset.snapshot");
  }
  async function hookThumbDraws() {
    await evaluate(`(() => {
      if (window.thumbDraws) return;
      window.thumbDraws = new Set();
      const paintImage = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
        if (source && source.src) window.thumbDraws.add(source.src);
        return paintImage.call(this, source, ...args);
      };
    })()`);
  }
  async function thumbnailDrawn(source) {
    await waitFor(`[...window.thumbDraws].some(src => src.endsWith(${JSON.stringify(source)}))`,
      'Canvas thumbnail did not draw: ' + source);
  }

  await command('Page.enable');
  await command('Runtime.enable');
  await command('Emulation.setDeviceMetricsOverride', { width: 1250, height: 900, deviceScaleFactor: 1, mobile: false });
  await navigate('/ordinary');
  assert.equal(apiReads, 0);
  assert.equal(await evaluate("document.querySelector('#wiki-base').innerText"), '测试页正文');
  await navigate('/wiki-test');
  assert.equal(apiReads, 1);
  assert.equal(await snapshotId(), 'browser-live-test');
  assert.equal(await evaluate("document.querySelector('#licenses').pathname"), '/license-page');
  assert.equal(await evaluate("document.querySelector('.snapshot-message').hidden"), true);
  assert.match(await evaluate("getComputedStyle(document.querySelector('.menu-tab-arrow')).backgroundImage"),
    /data:image\/png;base64,/);
  await evaluate("document.querySelector('#toggle-options').click()");
  assert.equal(await evaluate("document.querySelector('#view-options').hidden"), false);
  assert.equal(await evaluate(`(() => {
    const select = document.querySelector('#ui-theme');
    const option = getComputedStyle(select.options[0]);
    return ['#ui-theme', '#author-search', '#world-search'].every(selector => {
      const control = getComputedStyle(document.querySelector(selector));
      return control.backgroundColor !== 'rgb(255, 255, 255)' &&
        control.backgroundColor === option.backgroundColor && control.color === option.color;
    });
  })()`), true);
  assert.match(await evaluate("getComputedStyle(document.querySelector('.menu-tab-arrow')).backgroundImage"),
    /data:image\/png;base64,/);

  // Without data-asset-base the wiki build disables local thumbnails instead of requesting broken URLs.
  await evaluate("document.querySelector('#toggle-options').click()");
  await waitFor("document.querySelector('#view-options').hidden", 'Settings panel did not close');
  const wikiPictured = fallback.nodes.find(node => node.firstWorld?.image);
  assert.ok(wikiPictured, 'Fallback graph includes author first-world thumbnails');
  assert.equal(await evaluate("document.querySelectorAll('#authors img.thumb-image').length"), 0);
  await evaluate("(() => { const select=document.querySelector('#author-select'); select.value=" + JSON.stringify(wikiPictured.id) +
    "; select.dispatchEvent(new Event('change',{bubbles:true})); })()");
  await waitFor("document.querySelector('#details .thumb-figure .thumb')", 'Wiki no-base author placeholder missing');
  assert.equal(await evaluate("document.querySelector('#details img.thumb-image') === null"), true);
  assert.equal(await evaluate("document.querySelector('#details .thumb-error:not([hidden])') === null"), true);
  await evaluate("document.querySelector('#toggle-worlds').click()");
  await waitFor("document.querySelector('#world-results .catalog-world')", 'Wiki no-base world list did not render');
  assert.equal(await evaluate("document.querySelector('#world-results img.thumb-image') === null"), true);
  assert.ok(await evaluate("document.querySelector('#world-results .catalog-world .thumb-fallback') !== null"));
  assert.equal(await evaluate("document.querySelector('#world-results .thumb-error:not([hidden])') === null"), true);

  unavailable = true;
  await navigate('/wiki-test');
  assert.equal(await snapshotId(), 'browser-live-test');
  assert.match(await evaluate("document.querySelector('.snapshot-message').innerText"), /上次成功/);
  await evaluate('localStorage.clear()');
  await navigate('/wiki-test');
  assert.equal(await snapshotId(), fallback.manifest.id);
  assert.match(await evaluate("document.querySelector('.snapshot-message').innerText"), /随 Gadget/);

  await command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await navigate('/');
  await hookThumbDraws();
  assert.equal(await evaluate("document.querySelector('#author-select').options.length"), (fallback.catalog?.authors.length ?? fallback.nodes.length) + 1);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.kind-toggle:not([hidden])')].map(button => button.dataset.type)"),
    ['contribution', 'music', 'interaction']);
  assert.equal(await evaluate("document.querySelectorAll('input[name=type]').length"), 0);
  assert.equal(await evaluate("document.querySelector('#contribution') === null"), true);
  assert.equal(await evaluate("document.querySelector('#coverage') === null"), true);
  assert.equal(await evaluate("document.querySelectorAll('.kind-toggle:not([hidden])[aria-pressed=true]').length"), 3);
  assert.equal(await evaluate("document.querySelectorAll('.kind-toggle:not([hidden]) .kind-square').length"), 3);
  assert.ok(await evaluate(`[...document.querySelectorAll('.kind-toggle')].every(button =>
    getComputedStyle(button).backgroundColor === getComputedStyle(document.querySelector('#edge-display')).backgroundColor &&
    getComputedStyle(button.querySelector('.kind-square')).backgroundColor !== 'rgba(0, 0, 0, 0)')`));
  await evaluate("document.querySelector('.kind-toggle[data-type=music]').click()");
  assert.equal(await evaluate("document.querySelector('.kind-toggle[data-type=music]').getAttribute('aria-pressed')"), 'false');
  await evaluate("document.querySelector('.kind-toggle[data-type=music]').click()");
  assert.equal(await evaluate("document.querySelector('.kind-toggle[data-type=music]').getAttribute('aria-pressed')"), 'true');
  await thumbnailDrawn(wikiPictured.firstWorld.image.src);

  await evaluate(`(() => {
    const ctx = document.querySelector('#graph canvas').getContext('2d');
    const clear = ctx.clearRect.bind(ctx);
    const fill = ctx.fill.bind(ctx);
    ctx.clearRect = (...args) => {
      window.relationArrows = { strong: 0, weak: 0 };
      return clear(...args);
    };
    ctx.fill = (...args) => {
      if (window.relationArrows) {
        if (['#e2cf8e', '#d5adb8', '#adcef6', '#b5d9ac'].includes(ctx.fillStyle)) window.relationArrows.strong++;
        if (/^rgba\\((226, 207, 142|213, 173, 184|173, 206, 246|181, 217, 172),/.test(ctx.fillStyle)) window.relationArrows.weak++;
      }
      return fill(...args);
    };
    document.querySelector('#toggle-controls').click();
  })()`);
  await waitFor('window.relationArrows?.strong > 0', 'Overview did not paint relationship arrows');
  const overviewCount = await evaluate('window.relationArrows.strong');
  assert.equal(await evaluate('window.relationArrows.weak'), 0);
  assert.equal(await evaluate("document.querySelector('#edge-display').getBoundingClientRect().width > 0"), true);
  const changeSelect = (id, value) => evaluate(`(() => {
    const select = document.getElementById(${JSON.stringify(id)});
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  assert.ok(await evaluate("document.querySelector('#edge-display').nextElementSibling.id === 'show-isolated' && [...document.querySelectorAll('.display-toggles button')].every(el => el.getAttribute('aria-pressed') === 'false')"));
  await evaluate("document.querySelector('#edge-display').click()");
  const catalogue = buildChronicle(fallback);
  const snapshotLinks = catalogue.links;
  const { pairByLink } = aggregateAuthorPairs(snapshotLinks);
  assert.equal(overviewCount, overviewEdgeStyles(snapshotLinks, pairByLink).size);
  await waitFor(`window.relationArrows?.strong + window.relationArrows?.weak === ${snapshotLinks.length}`,
    'Full view did not paint all relationship arrows');
  assert.equal(await evaluate('window.relationArrows.strong'), overviewCount);
  assert.ok(await evaluate('window.relationArrows.weak > 0'));
  await evaluate("document.querySelector('#edge-display').click()");
  const focusAuthor = fallback.links[0].from;
  const focusName = fallback.nodes.find(node => node.id === focusAuthor).name;
  const directCount = snapshotLinks.filter(link => link.from === focusAuthor || link.to === focusAuthor).length;
  await evaluate(`(() => {
    const search = document.querySelector('#author-search');
    search.value = ${JSON.stringify(focusName)};
    search.dispatchEvent(new Event('input', { bubbles: true }));
    [...document.querySelectorAll('#search-results [role=option]')]
      .find(option => option.textContent === search.value).click();
  })()`);
  assert.equal(await evaluate("document.querySelector('#author-select').value"), focusAuthor);
  await waitFor(`window.relationArrows?.strong === ${directCount} && window.relationArrows?.weak === 0`,
    'Author focus did not paint all direct relationship arrows');
  assert.equal(await evaluate("document.querySelectorAll('#relationships button').length"), directCount);
  const outgoingCount = snapshotLinks.filter(link => link.from === focusAuthor).length;
  assert.equal(await evaluate("document.querySelector('#direction').closest('#view-options').id"), 'view-options');
  await evaluate("document.querySelector('#toggle-options').click()");
  assert.ok(await evaluate("document.querySelector('#direction').getBoundingClientRect().width > 0"));
  await changeSelect('direction', 'out');
  await waitFor(`window.relationArrows?.strong === ${outgoingCount}`, 'Outgoing filter did not apply to the focused author');
  await evaluate("document.querySelector('#clear-focus').click(); document.querySelector('#toggle-options').click(); document.querySelector('#toggle-controls').click()");
  assert.equal(await evaluate("document.querySelector('#direction').value"), 'all');

  await evaluate("document.querySelector('#toggle-options').click()");
  await waitFor("document.querySelector('#view-options') && !document.querySelector('#view-options').hidden",
    'Settings panel did not open');
  assert.equal(await evaluate("document.querySelector('#toggle-options').getAttribute('aria-expanded')"), 'true');
  assert.equal(await evaluate("document.querySelectorAll('#ui-theme option').length"), 51);
  assert.equal(await evaluate("document.querySelector('#ui-theme').value"), 'Default_Custom');
  assert.equal(await evaluate("document.querySelector('#ui-theme').selectedOptions[0].textContent"), '默认（自定义）');
  assert.equal(await evaluate("document.querySelectorAll('#font-style option').length"), 7);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#label-display option')].map(option => option.value)"),
    ['priority', 'never', 'hover', 'select', 'always']);
  assert.equal(await evaluate("document.querySelector('#label-display').value"), 'priority');
  assert.equal(await evaluate("document.querySelector('#node-size').value"), 'pagerank');
  await evaluate(`window.widths = new Set();
    const ctx = document.querySelector('#graph canvas').getContext('2d');
    const stroke = ctx.strokeRect.bind(ctx);
    ctx.strokeRect = (...args) => {
      window.widths.add(args[2]);
      return stroke(...args);
    };`);
  await changeSelect('node-size', 'uniform');
  await waitFor('window.widths.has(47)', 'Uniform node width missing');
  const metrics = nodeMetrics(fallback.nodes, snapshotLinks, fallback.catalog.worlds.map(world => ({
    ...world, inSnapshot: worldVersionStatus(world, fallback.manifest.version)
  })));
  const visibleNodes = connectedNodes(fallback.nodes, snapshotLinks);
  for (const mode of ['edges', 'works', 'pagerank']) {
    await evaluate('window.widths.clear()');
    await changeSelect('node-size', mode);
    const scales = nodeScales(metrics, mode);
    const widths = visibleNodes.map(node => scales.get(node.id) * 47);
    await waitFor(`window.widths.has(${Math.max(...widths)}) && window.widths.has(${Math.min(...widths)})`,
      'Missing scaled nodes for ' + mode);
  }
  const toggleMusic = "document.querySelector('.kind-toggle[data-type=music]').click()";
  const rankScales = nodeScales(metrics, 'pagerank');
  const filteredWidths = connectedNodes(fallback.nodes, snapshotLinks.filter(link => link.type !== 'music'))
    .map(node => rankScales.get(node.id) * 47);
  await evaluate('window.widths.clear()');
  await evaluate(toggleMusic);
  await waitFor(`window.widths.has(${Math.max(...filteredWidths)}) && window.widths.has(${Math.min(...filteredWidths)})`,
    'Filtering changed the PageRank sizes');
  await evaluate(toggleMusic);
  const settingsText = await evaluate("document.querySelector('#view-options').innerText");
  for (const label of ['语言', '菜单样式', '字体样式', '方向', '节点大小', '名称显示']) assert.ok(settingsText.includes(label), 'Missing setting: ' + label);
  for (const excluded of ['陈列方式', '渲染模式', '连线方式', '旧版本要素', '路径规划模式', '尺寸差值', '堆叠阈值', '快照与来源']) {
    assert.ok(!settingsText.includes(excluded), 'Unexpected setting: ' + excluded);
  }
  assert.equal(await evaluate("document.querySelector('#coverage') === null"), true);
  await evaluate("(() => { const select=document.querySelector('#ui-theme'); select.value='Snowy_Village'; select.dispatchEvent(new Event('change',{bubbles:true})); })()");
  await waitFor("document.querySelector('#author-explorer').dataset.menuTheme === 'Snowy_Village'", 'Menu theme value did not apply');
  await waitFor("getComputedStyle(document.querySelector('.toolbar')).backgroundImage.includes('/assets/ui/Snowy_Village/containerbg.png')",
    'Menu theme background did not apply');
  await evaluate("(() => { const select=document.querySelector('#ui-theme'); select.value='Default_Custom'; select.dispatchEvent(new Event('change',{bubbles:true})); })()");
  await waitFor("document.querySelector('#author-explorer').dataset.menuTheme === 'Default_Custom'", 'Menu theme did not reset');
  await evaluate("(() => { const select=document.querySelector('#font-style'); select.value='1'; select.dispatchEvent(new Event('change',{bubbles:true})); })()");
  await waitFor("document.querySelector('#author-explorer').dataset.fontStyle === '1'", 'Font style did not apply');
  await evaluate("(() => { const select=document.querySelector('#font-style'); select.value='0'; select.dispatchEvent(new Event('change',{bubbles:true})); })()");
  await evaluate("document.querySelector('#toggle-options').click()");
  await waitFor("document.querySelector('#view-options').hidden", 'Settings panel did not close');
  assert.equal(await evaluate("document.querySelector('#toggle-options').getAttribute('aria-expanded')"), 'false');

  const datedAuthor = fallback.nodes.find(author => author.timeline?.kind === 'joined');
  assert.ok(datedAuthor, 'Latest build includes author join dates');
  await evaluate(`window.yearGuides = new Set();
    const paintText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (label, ...args) {
      if (/^(?:19|20)\\d{2}$|^年份未知$/.test(label) && /sans-serif/.test(this.font)) window.yearGuides.add(label);
      return paintText.call(this, label, ...args);
    };
    document.querySelector('#toggle-options').click();
    document.querySelector('#layout-mode').value = 'year';
    document.querySelector('#layout-mode').dispatchEvent(new Event('change'))`);
  for (let attempt = 0; attempt < 20; attempt++) {
    if (await evaluate(`window.yearGuides.has(${JSON.stringify(String(datedAuthor.timeline.year))})`)) break;
    await delay(50);
  }
  assert.ok(await evaluate(`window.yearGuides.has(${JSON.stringify(String(datedAuthor.timeline.year))})`));
  await evaluate(`document.querySelector('#author-select').value = ${JSON.stringify(datedAuthor.id)};
    document.querySelector('#author-select').dispatchEvent(new Event('change'))`);
  assert.ok((await evaluate("document.querySelector('#details').innerText")).includes('加入年份 · ' + datedAuthor.timeline.year));
  await evaluate(`document.querySelector('#layout-mode').value = 'free';
    document.querySelector('#layout-mode').dispatchEvent(new Event('change'));
    if (!document.querySelector('#view-options').hidden) document.querySelector('#toggle-options').click()`);
  if (fallback.catalog) {
    await evaluate("document.querySelector('#toggle-worlds').click()");
    assert.match(await evaluate("document.querySelector('#world-count').innerText"), new RegExp(String(fallback.catalog.worlds.length)));
    const removed = fallback.catalog.worlds.find(world => worldVersionStatus(world, fallback.manifest.version) === 'absent');
    await evaluate("document.querySelector('#world-search').value=" + JSON.stringify(removed.title) +
      "; document.querySelector('#world-search').dispatchEvent(new Event('input'))");
    assert.ok((await evaluate("document.querySelector('#world-results').innerText")).includes(removed.title));
    await evaluate("document.querySelector('#world-scope').value='snapshot'; document.querySelector('#world-scope').dispatchEvent(new Event('change'))");
    assert.ok(!(await evaluate("document.querySelector('#world-results').innerText")).includes(removed.title));
    const connected = new Set(fallback.links.flatMap(link => [link.from, link.to]));
    const isolated = fallback.catalog.authors.find(author => !connected.has(author.id));
    await evaluate("const select=document.querySelector('#author-select');select.value=" + JSON.stringify(isolated.id) +
      ";select.dispatchEvent(new Event('change',{bubbles:true}))");
    assert.ok((await evaluate("document.querySelector('#details').innerText")).includes(isolated.name));
    assert.match(await evaluate("document.querySelector('#status').innerText"), /关系快照暂未核验/);
    const credit = fallback.links.find(link => link.type === 'contribution' &&
      link.evidence.some(id => fallback.evidence[id].subtype === 'unspecified'));
    await evaluate("select.value=" + JSON.stringify(credit.from) + ";select.dispatchEvent(new Event('change'))");
    const edgeTitle = fallback.nodes.find(node => node.id === credit.to).name;
    await evaluate("[...document.querySelectorAll('#relationships button')].find(button => button.innerText.includes(" +
      JSON.stringify(edgeTitle) + ") && button.innerText.includes('贡献')).click()");
    assert.match(await evaluate("document.querySelector('#details').innerText"), /贡献作者/);

    const picturedAuthor = fallback.nodes.find(node => node.firstWorld?.image);
    const composerAuthor = fallback.nodes.find(node => !node.firstWorld &&
      fallback.catalog.authors.some(author => author.id === node.id && author.roles.includes('作曲署名')));
    const thumbWorld = fallback.catalog.worlds.find(world => world.image);
    assert.ok(picturedAuthor, 'Latest build includes author first-world thumbnails');
    assert.ok(composerAuthor, 'Latest build includes music-only authors without a submitted world');
    assert.ok(thumbWorld, 'Latest build includes world thumbnails');

    await evaluate("document.querySelector('#toggle-authors').click()");
    await waitFor("document.querySelectorAll('#authors .thumb-image').length > 0", 'Author list has no thumbnails');
    await waitFor("[...document.querySelectorAll('#authors img.thumb-image')].some(image => image.complete && image.naturalWidth > 0)",
      'Author list thumbnails did not load');

    await evaluate("(() => { const select=document.querySelector('#author-select'); select.value=" + JSON.stringify(picturedAuthor.id) +
      "; select.dispatchEvent(new Event('change',{bubbles:true})); })()");
    await waitFor("document.querySelector('#details img.thumb-image')?.complete && document.querySelector('#details img.thumb-image')?.naturalWidth > 0",
      'Author detail thumbnail did not load');
    assert.match(await evaluate("document.querySelector('#details').innerText"), /图片署名/);
    assert.match(await evaluate("document.querySelector('#details').innerText"), /Yume Wiki 文件页/);
    assert.match(await evaluate("document.querySelector('#details .thumb-image').getAttribute('src')"),
      /\/assets\/thumbs\/[\w-]+\.webp$/);

    await evaluate("(() => { const select=document.querySelector('#author-select'); select.value=" + JSON.stringify(composerAuthor.id) +
      "; select.dispatchEvent(new Event('change',{bubbles:true})); })()");
    await waitFor("document.querySelector('#details .thumb-empty .thumb-fallback')?.textContent === '♪'",
      'Music-only author did not show the placeholder');
    assert.match(await evaluate("document.querySelector('#details').innerText"), /乐曲作者/);
    assert.equal(await evaluate("document.querySelector('#details img.thumb-image') === null"), true);
    assert.equal(await evaluate("document.querySelector('#authors button[aria-pressed=true] .thumb-fallback')?.textContent"), '♪');

    await evaluate("document.querySelector('#toggle-worlds').click()");
    await evaluate("(() => { const scope=document.querySelector('#world-scope'); scope.value='all'; scope.dispatchEvent(new Event('change')); })()");
    await evaluate("(() => { const search=document.querySelector('#world-search'); search.value=" + JSON.stringify(thumbWorld.title) +
      "; search.dispatchEvent(new Event('input')); })()");
    await waitFor("document.querySelector('#world-results img.thumb-image')?.complete && document.querySelector('#world-results img.thumb-image')?.naturalWidth > 0",
      'World catalogue thumbnail did not load');
    assert.match(await evaluate("document.querySelector('#world-results img.thumb-image').getAttribute('src')"),
      /\/assets\/thumbs\/[\w-]+\.webp$/);
    assert.ok(await evaluate("document.querySelector('#world-results').innerText.includes(" + JSON.stringify(thumbWorld.title) + ")"));
    assert.match(await evaluate("document.querySelector('#world-results').innerText"), /Yume Wiki/);
  }
  assert.equal(await evaluate('document.documentElement.scrollWidth'), 390);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#extra-controls')).display"), 'none');
  const fan = JSON.parse(await readFile(new URL('fangames.json', dist), 'utf8'));
  const collective = JSON.parse(await readFile(new URL('collective.json', dist), 'utf8'));
  const fangameViews = buildFangameViews(fan);
  const cuConnected = new Set(collective.links.flatMap(link => [link.from, link.to]));
  const cuPictured = collective.nodes.find(node => node.firstWorld?.image && cuConnected.has(node.id));
  const cuUnpictured = collective.nodes.find(node => !node.firstWorld?.image);
  const cuWorld = collective.catalog?.worlds?.find(world => world.image);
  const picturedWork = fan.works.find(w => w.title === '(COLD)');
  const missingWork = fan.works.find(w => w.title === 'End');
  const expectedAuthor = fangameViews.authors.fangames.authors.get('2i9');
  assert.ok(cuPictured?.firstWorld?.image?.src, 'CU build includes first-world author thumbnails');
  assert.ok(cuUnpictured, 'CU build includes authors without a first-world thumbnail');
  assert.ok(cuWorld, 'CU build includes world catalogue thumbnails');
  assert.ok(picturedWork?.image?.src, 'Fangame data includes the (COLD) title image');
  assert.ok(missingWork && !missingWork.image, 'End keeps its text placeholder (no borrowed image)');
  assert.ok(expectedAuthor?.imageWork?.image?.src, 'Fangame author 2i9 has an imageWork');
  const changeView = async view => {
    await changeSelect('graph-view', view);
    await waitFor("document.querySelector('#author-explorer').dataset.view === " + JSON.stringify(view),
      'View did not load: ' + view);
  };
  const kinds = () => evaluate("[...document.querySelectorAll('.kind-toggle:not([hidden])')].map(el => el.dataset.type)");
  const work = title => String(fan.works.find(w => w.title === title).id);
  const selectNode = id => changeSelect('author-select', id);
  await evaluate('window.thumbDraws?.clear()');
  await changeView('collective');
  assert.deepEqual(await kinds(), ['contribution', 'music']);
  assert.equal(await snapshotId(), collective.manifest.id);
  assert.equal(await evaluate("document.querySelector('#author-select').options.length"), collective.nodes.length + 1);
  assert.ok(await evaluate("document.querySelector('#chronicle-panel').hidden && document.querySelector('#event-year').parentElement.hidden"));
  assert.equal(await evaluate("document.querySelector('#event-year').value"), 'all');
  await thumbnailDrawn(cuPictured.firstWorld.image.src);
  const music = collective.links.find(link => link.type === 'music');
  await selectNode(music.from);
  await evaluate("document.querySelector('#relationships .music').closest('button').click()");
  assert.ok(await evaluate("document.querySelector('#details .evidence a[href*=\"oldid=\"]') !== null"));
  await evaluate("document.querySelector('#toggle-authors').click()");
  await waitFor("document.querySelectorAll('#authors img.thumb-image').length > 0", 'CU author list has no thumbnails');
  await waitFor("[...document.querySelectorAll('#authors img.thumb-image')].some(image => image.complete && image.naturalWidth > 0)",
    'CU author list thumbnails did not load');
  await selectNode(cuPictured.id);
  await waitFor("document.querySelector('#details img.thumb-image')?.complete && document.querySelector('#details img.thumb-image')?.naturalWidth > 0",
    'CU author detail thumbnail did not load');
  assert.match(await evaluate("document.querySelector('#details .thumb-image').getAttribute('src')"),
    /\/assets\/thumbs\/[\w-]+\.webp$/);
  assert.match(await evaluate("document.querySelector('#details').innerText"), /图片署名/);
  assert.match(await evaluate("document.querySelector('#details').innerText"), /Yume Wiki 文件页/);
  await selectNode(cuUnpictured.id);
  await waitFor("document.querySelector('#details .thumb-empty .thumb-fallback')", 'CU author without a first world did not show a placeholder');
  assert.equal(await evaluate("document.querySelector('#details img.thumb-image') === null"), true);
  await evaluate("document.querySelector('#toggle-worlds').click()");
  await evaluate("(() => { const scope=document.querySelector('#world-scope'); scope.value='all'; scope.dispatchEvent(new Event('change')); })()");
  await evaluate("(() => { const search=document.querySelector('#world-search'); search.value=" + JSON.stringify(cuWorld.title) +
    "; search.dispatchEvent(new Event('input')); })()");
  await waitFor("document.querySelector('#world-results img.thumb-image')?.complete && document.querySelector('#world-results img.thumb-image')?.naturalWidth > 0",
    'CU world catalogue thumbnail did not load');
  assert.match(await evaluate("document.querySelector('#world-results img.thumb-image').getAttribute('src')"),
    /\/assets\/thumbs\/[\w-]+\.webp$/);
  assert.ok(await evaluate("document.querySelector('#world-results').innerText.includes(" + JSON.stringify(cuWorld.title) + ")"));
  await evaluate('window.thumbDraws?.clear()');
  await changeSelect('node-size', 'works');
  await changeView('works');
  assert.ok(await evaluate("document.querySelector('#node-size option[value=works]').disabled"));
  assert.equal(await evaluate("document.querySelector('#node-size').value"), 'pagerank');
  await thumbnailDrawn(picturedWork.image.src);
  assert.deepEqual(await kinds(), ['sameOrigin', 'reference']);
  assert.ok(await evaluate("document.querySelector('#layout-mode').closest('#filters') && document.querySelector('#show-isolated').closest('#filters')"));
  assert.equal(await evaluate("document.querySelector('#layout-mode').options[1].textContent"), '按发行年份');
  await evaluate("window.yearGuides.clear()");
  await changeSelect('layout-mode', 'year');
  await waitFor("window.yearGuides.has('2027') && window.yearGuides.has('年份未知')", 'Work release years not drawn');
  await changeSelect('layout-mode', 'free');
  await selectNode(work('(COLD)'));
  await waitFor("document.querySelector('#details img.thumb-image')?.complete && document.querySelector('#details img.thumb-image')?.naturalWidth > 0",
    'Fangame work detail thumbnail did not load');
  assert.match(await evaluate("document.querySelector('#details .thumb-image').getAttribute('src')"),
    /\/assets\/fangames\/[\w-]+\.webp$/);
  assert.ok(await evaluate("document.querySelector('#details .thumb-image').getAttribute('alt')"));
  assert.ok(await evaluate("document.querySelector('#details').innerText.includes(" + JSON.stringify('标题画面 · ' + picturedWork.title) + ")"));
  assert.equal(await evaluate("document.querySelector('#details .thumb-attribution a')?.href"), picturedWork.image.page);
  assert.ok((await evaluate("document.querySelector('#details').innerText")).includes(picturedWork.image.title));
  assert.ok((await evaluate("document.querySelector('#details').innerText")).includes(picturedWork.image.rights));
  await selectNode(work('End'));
  assert.equal(await evaluate("document.querySelector('#details img.thumb-image') === null"), true);
  assert.equal(await evaluate("document.querySelector('#details .thumb-fallback')?.textContent"), 'E');
  await evaluate("document.querySelector('#toggle-worlds').click()");
  await evaluate("(() => { const search=document.querySelector('#world-search'); search.value=" + JSON.stringify(picturedWork.title) +
    "; search.dispatchEvent(new Event('input')); })()");
  await waitFor("document.querySelector('#world-results img.thumb-image')?.complete && document.querySelector('#world-results img.thumb-image')?.naturalWidth > 0",
    'Fangame work catalogue thumbnail did not load');
  assert.match(await evaluate("document.querySelector('#world-results img.thumb-image').getAttribute('src')"),
    /\/assets\/fangames\/[\w-]+\.webp$/);
  assert.ok(await evaluate("document.querySelector('#world-results').innerText.includes(" + JSON.stringify(picturedWork.title) + ")"));
  assert.equal(await evaluate('document.documentElement.scrollWidth'), 390);
  await evaluate("document.querySelector('#show-isolated').click()");
  assert.equal(await evaluate("document.querySelector('#show-isolated').getAttribute('aria-pressed')"), 'true');
  await evaluate("document.querySelector('#show-isolated').click()");
  assert.equal(await evaluate("document.querySelector('#show-isolated').getAttribute('aria-pressed')"), 'false');
  const noEdges = fan.works.find(w => !fan.references.some(r => r.from === w.id || r.to === w.id) &&
    !fan.works.some(other => other !== w && other.authors.some(id => w.authors.includes(id))));
  await selectNode(String(noEdges.id));
  assert.ok((await evaluate("document.querySelector('#details').innerText")).includes(noEdges.title));
  await evaluate("document.querySelector('#clear-focus').click()");
  assert.equal(await evaluate("document.querySelector('#show-isolated').getAttribute('aria-pressed')"), 'false');
  assert.equal(await evaluate("document.querySelector('#author-select').options.length"), fan.works.length + 1);
  await selectNode(work('Dream Factory'));
  await evaluate("document.querySelector('.kind-toggle[data-type=reference]').click()");
  const sharedCount = await evaluate("document.querySelectorAll('#relationships .sameOrigin').length");
  assert.ok(sharedCount > 0);
  await waitFor('window.relationArrows?.strong === ' + sharedCount * 2, 'Shared works did not draw two arrows per link');
  await evaluate("document.querySelector('.kind-toggle[data-type=reference]').click()");
  await changeSelect('direction', 'in');
  assert.ok(await evaluate("document.querySelector('#relationships .sameOrigin') !== null"));
  await changeSelect('direction', 'out');
  assert.ok(await evaluate("document.querySelector('#relationships .sameOrigin') !== null"));
  await evaluate("[...document.querySelectorAll('#relationships .sameOrigin')].find(el=>el.parentNode.innerText.includes('Yume 2kki')).closest('button').click()");
  assert.match(await evaluate("document.querySelector('#details').innerText"), /Samenika/);
  assert.match(await evaluate("document.querySelector('#details').innerText"), /Kontena/);
  await selectNode(work('Demencia'));
  const demencia = fan.works.find(w => w.title === 'Demencia');
  if (demencia.image?.src) {
    await waitFor("document.querySelector('#details img.thumb-image')?.complete && document.querySelector('#details img.thumb-image')?.naturalWidth > 0",
      'Demencia title image did not load');
    assert.match(await evaluate("document.querySelector('#details .thumb-image').getAttribute('src')"),
      /\/assets\/fangames\/[\w-]+\.webp$/);
    assert.ok(await evaluate("document.querySelector('#details a[href*=DemenciaTS]') !== null"));
    assert.match(await evaluate("document.querySelector('#details').innerText"), /CC BY-SA 3\.0/);
  } else {
    assert.ok(await evaluate("document.querySelector('#details .thumb-fallback').textContent === 'D' && !!document.querySelector('#details a[href*=DemenciaTS]')"));
  }
  await selectNode(work('(COLD)'));
  await evaluate("[...document.querySelectorAll('#relationships .reference')].find(el=>el.parentNode.innerText.includes('If Nil then')).closest('button').click()");
  assert.match(await evaluate("document.querySelector('#details').innerText"), /Nozomi/);
  assert.match(await evaluate("document.querySelector('#details').innerText"), /Smiling/);
  await selectNode(work('Dream Factory'));
  await evaluate('window.thumbDraws?.clear()');
  await evaluate("[...document.querySelectorAll('#details button')].find(el=>el.textContent==='2i9').click()");
  await waitFor("document.querySelector('#author-select').value === '2i9'", 'Work to creator navigation failed');
  await thumbnailDrawn(expectedAuthor.imageWork.image.src);
  assert.deepEqual(await kinds(), ['collaboration', 'reference']);
  assert.equal(await evaluate("document.querySelector('#node-size').value"), 'works');
  await changeSelect('node-size', 'pagerank');
  assert.equal(await evaluate("document.querySelector('#layout-mode').options[1].textContent"), '按首作发行年份');
  assert.match(await evaluate("document.querySelector('#details').innerText"), /首作发行年份 · 2007/);
  await evaluate("window.yearGuides.clear()");
  await changeSelect('layout-mode', 'year');
  await waitFor("window.yearGuides.has('2007') && window.yearGuides.has('年份未知')", 'First release years not drawn');
  await changeSelect('layout-mode', 'free');
  await waitFor("document.querySelector('#details img.thumb-image')?.complete && document.querySelector('#details img.thumb-image')?.naturalWidth > 0",
    'Fangame author detail thumbnail did not load');
  const authorImageSrc = await evaluate("document.querySelector('#details .thumb-image').getAttribute('src')");
  assert.match(authorImageSrc, /\/assets\/fangames\/[\w-]+\.webp$/);
  assert.ok(authorImageSrc.endsWith(expectedAuthor.imageWork.image.src), 'Fangame author image is not the earliest available imageWork');
  assert.ok(await evaluate("document.querySelector('#details .thumb-image').getAttribute('alt')"));
  assert.ok(await evaluate("document.querySelector('#details').innerText.includes(" + JSON.stringify('标题画面 · ' + expectedAuthor.imageWork.title) + ")"));
  assert.equal(await evaluate("document.querySelector('#details .thumb-attribution a')?.href"), expectedAuthor.imageWork.image.page);
  assert.ok((await evaluate("document.querySelector('#details').innerText")).includes(expectedAuthor.imageWork.image.rights));
  await evaluate("document.querySelector('#toggle-authors').click()");
  await waitFor("[...document.querySelectorAll('#authors img.thumb-image')].some(image => image.complete && image.naturalWidth > 0)",
    'Fangame author list thumbnails did not load');
  assert.match(await evaluate("document.querySelector('#authors img.thumb-image').getAttribute('src')"),
    /\/assets\/fangames\/[\w-]+\.webp$/);
  await evaluate("document.querySelector('#toggle-evidence').click()");
  await waitFor("document.querySelector('#relation-panel') && !document.querySelector('#relation-panel').hidden",
    'Evidence panel did not reopen after the author list');
  assert.ok(await evaluate("document.querySelector('#relationships .collaboration') !== null"));
  await evaluate("document.querySelector('.kind-toggle[data-type=reference]').click()");
  await waitFor('window.relationArrows?.strong === 22', 'Dream Factory collaboration did not draw 11 double arrows');
  await evaluate("document.querySelector('.kind-toggle[data-type=reference]').click()");
  await evaluate("document.querySelector('#clear-focus').click()");
  assert.equal(await evaluate("document.querySelector('#graph-view').value"), 'authors');
  await evaluate("const input=document.querySelector('#author-search'); input.value='Samenika'; input.dispatchEvent(new Event('input',{bubbles:true}))");
  assert.equal(await evaluate("document.querySelector('#search-results li').textContent"), '2i9');
  await evaluate("document.querySelector('#search-results li').click()");
  await evaluate("[...document.querySelectorAll('#details button')].find(el=>el.textContent==='梦2记作者').click()");
  await waitFor("document.querySelector('#author-select').value === '2i9' && document.querySelector('#graph-view').value === '2kki'", 'Cross-game navigation failed');
  const contributor = fallback.catalog.authors.find(a => a.roles.includes('贡献署名') &&
    a.roles.every(r => ['作者目录', '贡献署名'].includes(r)));
  await selectNode(contributor.id);
  assert.ok(await evaluate("document.querySelector('#details svg path') !== null"));
  await evaluate("document.querySelector('#toggle-authors').click()");
  assert.equal(await evaluate("document.querySelectorAll('#authors svg path').length"), 29);

  const ferdy = fallback.nodes.find(node => node.name === 'Ferdy');
  await selectNode(ferdy.id);
  await evaluate("[...document.querySelectorAll('#details button')].find(el=>el.textContent==='派生作者').click()");
  await waitFor("document.querySelector('#author-select').value === 'stheven'", 'Alias navigation failed');
  await evaluate('window.thumbDraws?.clear()');
  await changeView('2kki');
  await thumbnailDrawn(wikiPictured.firstWorld.image.src);
  const proxy = snapshotLinks.find(link => link.evidence.some(id => catalogue.evidence[id].type === 'proxy'));
  await selectNode(proxy.from);
  await evaluate("[...document.querySelectorAll('#relationships .interaction')].find(el=>el.parentNode.innerText.includes(" +
    JSON.stringify(fallback.nodes.find(node => node.id === proxy.to).name) + ")).closest('button').click()");
  assert.match(await evaluate("document.querySelector('#details').innerText"), /互动.*证据/);
  assert.match(await evaluate("document.querySelector('#details').innerText"), /代为实装/);
  unavailable = false;
  await navigate('/wiki-test');
  const before = apiReads;
  await changeView('collective');
  await changeView('authors');
  await changeView('works');
  assert.equal(apiReads, before + 2);
  const noBaseWork = fan.works.find(w => w.image?.src);
  if (noBaseWork) {
    await selectNode(String(noBaseWork.id));
    assert.equal(await evaluate("document.querySelector('#details img.thumb-image') === null"), true);
    assert.ok(await evaluate("document.querySelector('#details .thumb-fallback') !== null"));
    assert.equal(await evaluate("document.querySelector('#details .thumb-error:not([hidden])') === null"), true);
    await evaluate("document.querySelector('#clear-focus').click(); document.querySelector('#close-panel').click()");
  }
  await evaluate("document.querySelector('#toggle-controls').click()");
  await changeSelect('language', 'en');
  assert.equal(await evaluate("document.querySelector('#toggle-worlds').textContent"), 'Game catalogue');
  assert.equal(await evaluate("document.querySelector('#toggle-authors').textContent"), 'Works');
  assert.equal(await evaluate("document.documentElement.scrollWidth"), 390);
  await changeSelect('language', 'zh-Hans');
  assert.ok(await evaluate("document.querySelector('.snapshot-message').hidden"));
  assert.equal(await evaluate("document.querySelector('#author-explorer').dataset.view"), 'works');
  unavailable = true;
  await evaluate('localStorage.clear()');
  await navigate('/wiki-test');
  await changeView('collective');
  assert.match(await evaluate("document.querySelector('.snapshot-message').innerText"), /随 Gadget/);
  await changeView('works');
  assert.match(await evaluate("document.querySelector('.snapshot-message').innerText"), /随 Gadget/);
  const beforeOffline = apiReads;
  await command('Page.navigate', { url: new URL('index.html', dist).href });
  await waitFor("location.protocol === 'file:' && document.querySelector('#version')?.textContent", 'Offline package failed to open');
  await hookThumbDraws();
  await changeView('works');
  await thumbnailDrawn(picturedWork.image.src);
  await selectNode(work('(COLD)'));
  await waitFor("document.querySelector('#details img.thumb-image')?.complete && document.querySelector('#details img.thumb-image')?.naturalWidth > 0",
    'Offline fangame work thumbnail did not load');
  assert.match(await evaluate("document.querySelector('#details .thumb-image').getAttribute('src')"),
    /\/assets\/fangames\/[\w-]+\.webp$/);
  await evaluate('window.thumbDraws?.clear()');
  await changeView('authors');
  await thumbnailDrawn(expectedAuthor.imageWork.image.src);
  await selectNode('2i9');
  await waitFor("document.querySelector('#details .thumb-image')?.complete && document.querySelector('#details .thumb-image')?.naturalWidth > 0",
    'Offline fangame author thumbnail did not load');
  await evaluate('window.thumbDraws?.clear()');
  await changeView('collective');
  await thumbnailDrawn(cuPictured.firstWorld.image.src);
  await evaluate('window.thumbDraws?.clear()');
  await changeView('2kki');
  await thumbnailDrawn(wikiPictured.firstWorld.image.src);
  assert.equal(apiReads, beforeOffline);
  assert.deepEqual(errors, []);
  await changeSelect('language', 'en');
  assert.equal(await evaluate("document.querySelector('#clear-focus').textContent"), 'Reset');
  assert.equal(await evaluate("document.querySelector('#language').previousElementSibling.textContent"), 'Language');
  await changeSelect('language', 'ja');
  assert.equal(await evaluate("document.querySelector('#clear-focus').textContent"), 'リセット');
  await changeSelect('language', 'zh-Hant');
  assert.equal(await evaluate("document.querySelector('#clear-focus').textContent"), '重設');
  await changeSelect('language', 'zh-Hans');
  await evaluate("document.querySelector('#clear-focus').click()");
  assert.equal(await evaluate("document.querySelector('#graph-view').options.length === 4"), true);
  await changeSelect('event-year', '2024');
  await evaluate(`(() => {
    if (document.querySelector('#relation-panel').hidden || document.querySelector('#sidebar').hidden)
      document.querySelector('#toggle-evidence').click();
    document.querySelector('#chronicle-panel').open = true;
  })()`);
  await changeSelect('chronicle-year', '2024');
  assert.ok(await evaluate("document.querySelector('#chronicle-events a[href^=\"https://wikiwiki.jp/\"]') !== null"));
  const interactionCount = filterChronicleLinks(catalogue, new Set(['interaction']), '2024').length;
  assert.equal(await evaluate("document.querySelectorAll('#relationships small.interaction').length"), interactionCount);
  await evaluate("document.querySelector('#relationships small.interaction').closest('button').click()");
  assert.ok(await evaluate("document.querySelector('#details .evidence a[href^=\"https://wikiwiki.jp/\"]') !== null"));
  await evaluate("document.querySelector('.kind-toggle[data-type=interaction]').click()");
  assert.equal(await evaluate("document.querySelectorAll('#relationships small.interaction').length"), 0);
  await evaluate("document.querySelector('.kind-toggle[data-type=interaction]').click()");
  await changeSelect('event-year', 'known');
  const knownInteractions = filterChronicleLinks(catalogue, new Set(['interaction']), 'known').length;
  assert.equal(await evaluate("document.querySelectorAll('#relationships small.interaction').length"), knownInteractions);
  assert.equal(await evaluate("document.querySelectorAll('#relationships small.contribution').length"), 0);
  assert.deepEqual(errors, []);
  console.log('Browser preflight passed: four views, cross-links, dual arrows, evidence, Wiki fallbacks, mobile, offline, year layout, thumbnails, themes and languages.');
} finally {
  clearTimeout(deadline);
  socket?.close();
  browser.kill();
  server.close();
}
