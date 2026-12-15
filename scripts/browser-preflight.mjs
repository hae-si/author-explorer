import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { worldVersionStatus } from '../src/catalog.js';
import { encodeWikiGraph } from './wiki-wire.mjs';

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
      (path === '/wiki-test' ? '<div id="author-explorer">Wiki 图谱占位</div>' : '') +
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
const deadline = setTimeout(() => { browser.kill(); process.exit(1); }, 29000);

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
  async function coverage() {
    return evaluate("document.querySelector('#toggle-options').click(); document.querySelector('#coverage').click(); document.querySelector('#details').innerText");
  }

  await command('Page.enable');
  await command('Runtime.enable');
  await command('Emulation.setDeviceMetricsOverride', { width: 1250, height: 900, deviceScaleFactor: 1, mobile: false });
  await navigate('/ordinary');
  assert.equal(apiReads, 0);
  assert.equal(await evaluate("document.querySelector('#wiki-base').innerText"), '测试页正文');
  await navigate('/wiki-test');
  assert.equal(apiReads, 1);
  assert.match(await coverage(), /browser-live-test/);
  assert.equal(await evaluate("document.querySelector('#licenses').pathname"), '/license-page');
  assert.equal(await evaluate("document.querySelector('.snapshot-message') === null"), true);

  unavailable = true;
  await navigate('/wiki-test');
  assert.match(await coverage(), /browser-live-test/);
  assert.match(await evaluate("document.querySelector('.snapshot-message').innerText"), /上次成功/);
  await evaluate('localStorage.clear()');
  await navigate('/wiki-test');
  assert.ok((await coverage()).includes(fallback.manifest.id));
  assert.match(await evaluate("document.querySelector('.snapshot-message').innerText"), /随 Gadget/);

  await command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await navigate('/');
  assert.equal(await evaluate("document.querySelector('#author-select').options.length"), (fallback.catalog?.authors.length ?? fallback.nodes.length) + 1);
  const datedAuthor = fallback.nodes.find(author => author.timeline?.kind === 'joined');
  assert.ok(datedAuthor, 'Latest build includes author join dates');
  await evaluate(`window.yearGuides = new Set();
    const paintText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (label, ...args) {
      if (this.fillStyle === '#d7c5ec') window.yearGuides.add(label);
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
    document.querySelector('#layout-mode').dispatchEvent(new Event('change'))`);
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
  }
  assert.equal(await evaluate('document.documentElement.scrollWidth'), 390);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#extra-controls')).display"), 'none');
  assert.deepEqual(errors, []);
  console.log('Browser preflight passed: ordinary page, Wiki JSON and fallbacks, mobile standalone, and year layout.');
} finally {
  clearTimeout(deadline);
  socket?.close();
  browser.kill();
  server.close();
}
