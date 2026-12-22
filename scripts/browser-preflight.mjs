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
import { aggregateAuthorPairs, overviewEdgeStyles } from '../src/community-layout.js';

const dist = new URL('../dist/', import.meta.url);
const fallback = JSON.parse(await readFile(new URL('graph.json', dist), 'utf8'));
const mock = { ...fallback, manifest: { ...fallback.manifest, id: 'browser-live-test' } };
const json = JSON.stringify({ query: { pages: [{ revisions: [{ slots: { main: {
  content: JSON.stringify(encodeWikiGraph(mock))
} } }] }] } });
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
    assert.equal(new URL(request.url, 'http://localhost').searchParams.get('titles'), '梦2记作者关系图/数据.json');
    response.writeHead(unavailable ? 503 : 200, { 'Content-Type': 'application/json' })
      .end(unavailable ? '{}' : json);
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
  console.error('Browser preflight exceeded its 55-second deadline.');
  browser.kill();
  process.exit(1);
}, 55000);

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
  assert.equal(await evaluate("document.querySelector('.snapshot-message') === null"), true);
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
  assert.equal(await evaluate("document.querySelector('#author-select').options.length"), (fallback.catalog?.authors.length ?? fallback.nodes.length) + 1);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.kind-toggle')].map(button => button.dataset.type)"),
    ['contribution', 'music', 'proxy', 'interaction']);
  assert.equal(await evaluate("document.querySelectorAll('input[name=type]').length"), 0);
  assert.equal(await evaluate("document.querySelector('#contribution') === null"), true);
  assert.equal(await evaluate("document.querySelector('#coverage') === null"), true);
  assert.equal(await evaluate("document.querySelectorAll('.kind-toggle[aria-pressed=true]').length"), 4);
  assert.equal(await evaluate("document.querySelectorAll('.kind-toggle .kind-square').length"), 4);
  assert.ok(await evaluate(`[...document.querySelectorAll('.kind-toggle')].every(button =>
    getComputedStyle(button).backgroundColor === getComputedStyle(document.querySelector('#edge-display')).backgroundColor &&
    getComputedStyle(button.querySelector('.kind-square')).backgroundColor !== 'rgba(0, 0, 0, 0)')`));
  await evaluate("document.querySelector('.kind-toggle[data-type=music]').click()");
  assert.equal(await evaluate("document.querySelector('.kind-toggle[data-type=music]').getAttribute('aria-pressed')"), 'false');
  await evaluate("document.querySelector('.kind-toggle[data-type=music]').click()");
  assert.equal(await evaluate("document.querySelector('.kind-toggle[data-type=music]').getAttribute('aria-pressed')"), 'true');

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
  await changeSelect('edge-display', 'all');
  const catalogue = buildChronicle(fallback);
  const snapshotLinks = catalogue.links;
  const { pairByLink } = aggregateAuthorPairs(snapshotLinks);
  assert.equal(overviewCount, overviewEdgeStyles(snapshotLinks, pairByLink).size);
  await waitFor(`window.relationArrows?.strong + window.relationArrows?.weak === ${snapshotLinks.length}`,
    'Full view did not paint all relationship arrows');
  assert.equal(await evaluate('window.relationArrows.strong'), overviewCount);
  assert.ok(await evaluate('window.relationArrows.weak > 0'));
  await changeSelect('edge-display', 'overview');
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
  const settingsText = await evaluate("document.querySelector('#view-options').innerText");
  for (const label of ['语言', '菜单样式', '字体样式', '陈列方式', '方向', '名称显示']) assert.ok(settingsText.includes(label), 'Missing setting: ' + label);
  for (const excluded of ['渲染模式', '连线方式', '旧版本要素', '路径规划模式', '尺寸差值', '堆叠阈值', '快照与来源']) {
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
  assert.equal(await evaluate("document.querySelector('#graph-view') === null"), true);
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
  console.log('Browser preflight passed: Wiki fallbacks, mobile, arrows, year layout, thumbnails, menu themes, chronicle, interaction evidence and language controls.');
} finally {
  clearTimeout(deadline);
  socket?.close();
  browser.kill();
  server.close();
}
