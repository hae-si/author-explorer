import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { compareVersions } from '../src/catalog.js';
import { normalize } from './wiki-snapshot.mjs';
import { validateGraph } from '../src/graph-format.js';
import { buildGraph } from './model.mjs';
import { attachThumbnails, fetchAndCacheThumbnails, worldImageAssetSources } from './wiki-thumbnails.mjs';

const root = new URL('../', import.meta.url);
const wiki = 'https://yume.wiki';
const home = 'Yume 2kki:Yume 2kki Wiki';
const worldCategory = 'Yume 2kki Locations';
const categories = [
  ['Yume 2kki Authors', '作者目录'], ['Yume 2kki Map Authors', '地图署名'],
  ['Yume 2kki BGM Authors', '作曲署名']
];
const fields = ['Has primary author', 'Has contributing author', 'Japanese name',
  'Version added', 'Version removed', 'Version gaps', 'Has BGM', 'Date added'];
const stable = value => value.normalize('NFKC').trim().toLowerCase();
const read = async name => JSON.parse(await readFile(new URL(name, root), 'utf8'));
const run = promisify(execFile);

async function request(url) {
  if (process.platform === 'win32') {
    try {
      const { stdout } = await run('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        '$ErrorActionPreference = "Stop"; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ' +
        '(Invoke-WebRequest -Uri $env:AUTHOR_EXPLORER_UPSTREAM_REQUEST -TimeoutSec 35).Content'
      ], {
        env: { ...process.env, AUTHOR_EXPLORER_UPSTREAM_REQUEST: url.href },
        windowsHide: true, timeout: 45000, maxBuffer: 12 * 1024 * 1024
      });
      return JSON.parse(stdout);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const response = await fetch(url, {
    headers: { 'User-Agent': 'Yume2kkiAuthorExplorer/0.1 (public author-credit snapshot)' },
    signal: AbortSignal.timeout(45000)
  });
  if (!response.ok) throw Error('HTTP ' + response.status);
  return response.json();
}

async function api(params) {
  const url = new URL('/api.php', wiki);
  url.search = new URLSearchParams(params).toString().replaceAll('+', '%20');
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await request(url);
      if (result.error) throw Error(result.error.code);
      return result;
    } catch (error) {
      if (attempt === 2) throw Error('Yume Wiki API ' + (params.query ?? params.cmtitle ?? params.action) +
        ': ' + (error.cause?.message ?? error.message), { cause: error });
      await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1)));
    }
  }
}

async function latestRelease() {
  const { parse } = await api({ action: 'parse', page: home, prop: 'sections|revid', format: 'json', formatversion: '2' });
  const version = parse?.sections?.map(section =>
    /^Latest Version:\s*(0\.\d+[a-z]?(?: patch \d+)?)$/i.exec(section.line)?.[1]).find(Boolean);
  if (!version || !Number.isInteger(parse.revid)) throw Error('Latest version not found on Yume Wiki');
  return { version, revision: parse.revid };
}

async function readAuthorDates() {
  const { parse } = await api({ action: 'parse', page: 'Yume 2kki:Authors',
    prop: 'text|revid', format: 'json', formatversion: '2' });
  return parse;
}

function addWorlds(worlds, pages) {
  for (const page of pages) {
    if (page.namespace !== 3002 || !page.fulltext.startsWith('Yume 2kki:') ||
        new URL(page.fullurl).origin !== wiki || fields.some(field => field !== 'Date added' &&
          !Array.isArray(page.printouts?.[field]))) {
      throw Error('Invalid world page or missing field: ' + page.fulltext);
    }
    const title = page.fulltext.slice('Yume 2kki:'.length);
    if (worlds.has(stable(title))) throw Error('Duplicate world: ' + title);
    worlds.set(stable(title), { title, url: page.fullurl, values: page.printouts });
  }
}

async function readWorlds() {
  const worlds = new Map();
  const limit = 200;
  let offset = 0;
  for (;;) {
    const result = await api({ action: 'ask', format: 'json', query: [
      '[[Category:' + worldCategory + ']]', ...fields.map(field => '?' + field),
      'limit=' + limit, 'offset=' + offset
    ].join('|') });
    const pages = Object.values(result.query?.results ?? {});
    if (!pages.length && (!offset || result['query-continue-offset'] !== undefined)) {
      throw Error('Empty Yume Wiki world results');
    }
    addWorlds(worlds, pages);
    console.log('World catalogue downloaded: ' + worlds.size);
    const next = result['query-continue-offset'];
    if (next === undefined || next === null) break;
    if (Number(next) !== offset + pages.length || !pages.length) throw Error('Unexpected world pagination offset: ' + next);
    offset = Number(next);
  }
  return worlds;
}

async function readAuthors(title, role) {
  const rows = [];
  let continuation = {};
  do {
    const result = await api({
      format: 'json', list: 'categorymembers', action: 'query', cmtype: 'subcat',
      cmlimit: '500', cmtitle: 'Category:' + title, ...continuation
    });
    if (!Array.isArray(result.query?.categorymembers)) throw Error('Invalid category results: ' + title);
    for (const page of result.query.categorymembers) {
      if (page.ns !== 14 || !page.title.startsWith('Category:')) throw Error('Invalid author category page');
      rows.push({ name: page.title.slice(9), role });
    }
    continuation = result.continue;
  } while (continuation);
  if (!rows.length) throw Error('Empty author category: ' + title);
  return rows;
}

async function acquire() {
  const args = process.argv.slice(2);
  if (args.length === 2 && args[0] === '--from-source') {
    const input = JSON.parse(await readFile(args[1], 'utf8'));
    const pages = new Map();
    addWorlds(pages, input.worlds);
    return { pages, release: input.release, categoryRows: input.categoryRows,
      authorPage: input.authorPage ?? await readAuthorDates() };
  }
  if (args.length) throw Error('Usage: npm run wiki:refresh -- [--from-source FILE]');
  const release = await latestRelease();
  const [pages, authorPage, ...categoryRows] = await Promise.all([
    readWorlds(), readAuthorDates(), ...categories.map(([title, role]) => readAuthors(title, role))
  ]);
  const end = await latestRelease();
  if (release.version !== end.version) throw Error('Yume Wiki version changed during fetch; run refresh again');
  return { pages, release: end, categoryRows: categoryRows.flat(), authorPage };
}

const [pilot, baseline, reviewedProxies, { release, pages, categoryRows, authorPage }] = await Promise.all([
  read('data/pilot.json'), read('data/catalog.json'), read('data/reviewed-proxies.json'), acquire()
]);
if (compareVersions(release.version, release.version) === null || !Number.isSafeInteger(release.revision)) {
  throw Error('Invalid Yume Wiki release metadata');
}
if (pages.size < baseline.worlds.length * 0.95) throw Error('Worlds received below prior catalogue coverage: ' + pages.size);
const checked = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' }).format(new Date());
const current = normalize({ release, pages, categoryRows, authorPage, pilot, reviewedProxies, checked, categories, worldCategory });
let keep = [];
try {
  keep = worldImageAssetSources(await read('data/unconscious.json'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const { thumbnails, gaps } = await fetchAndCacheThumbnails(current.catalog.worlds, {
  request, keep, log: message => console.log(message)
});
attachThumbnails(current, thumbnails, { gaps });
const graph = validateGraph({ ...buildGraph(current), catalog: current.catalog });
if (graph.nodes.length < baseline.authors.length * 0.9 || !graph.links.some(link => link.type === 'contribution') ||
    !graph.links.some(link => link.type === 'music')) throw Error('Author or relationship coverage unexpectedly low');
const destination = new URL('data/current.json', root);
const temporary = new URL('data/current.json.' + randomUUID() + '.tmp', root);
try {
  await writeFile(temporary, JSON.stringify(current) + '\n');
  await rename(temporary, destination);
} finally {
  await rm(temporary, { force: true });
}
console.log(`Wiki ${release.version}: ${current.catalog.worlds.length} worlds, ${graph.nodes.length} authors, ${graph.links.length} edges`);
