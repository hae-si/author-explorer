import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { worldVersionStatus, compareVersions } from '../src/catalog.js';
import { validateGraph } from '../src/graph-format.js';
import { buildGraph } from './model.mjs';
import { attachThumbnails, fetchAndCacheThumbnails, snapshotDigest } from './wiki-thumbnails.mjs';
import { wikiAuthorIdentity, wikiAuthorKey } from './wiki-author-identity.mjs';
import { appendReviewedProxyFacts, proxyCoverageNote } from './wiki-proxy.mjs';

const root = new URL('../', import.meta.url);
const wiki = 'https://yume.wiki';
const home = 'Yume 2kki:Yume 2kki Wiki';
const worldCategory = 'Yume 2kki Locations';
const categories = [
  ['Yume 2kki Authors', '作者目录'], ['Yume 2kki Map Authors', '地图署名'],
  ['Yume 2kki BGM Authors', '作曲署名']
];
const categoryGroups = new Set(categories.map(([title]) => title));
const fields = ['Has primary author', 'Has contributing author', 'Japanese name',
  'Version added', 'Version removed', 'Version gaps', 'Has BGM', 'Date added'];
const stable = value => value.normalize('NFKC').trim().toLowerCase();
const key = (prefix, value) => prefix + '-' + Buffer.from(value).toString('base64url');
const named = value => typeof value === 'string' && value.trim() &&
  !/^(?:none|unknown|missing|anonymous|\?+|n\/a|不明)$/i.test(value.trim());
const list = values => [...new Set((values ?? []).filter(named).map(value => value.trim()))];
const categoryUrl = title => wiki + '/Category:' + encodeURIComponent(title.replaceAll(' ', '_'));
const wikiLicense = 'https://creativecommons.org/licenses/by-nc-sa/4.0/';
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

function authorDates({ text, revid }, latestYear) {
  const dates = new Map();
  const ambiguous = new Set();
  for (const section of text.split(/(?=<h[2-6]\b)/i)) {
    const heading = /^<h3\b[^>]*>(.*?)<\/h3>/is.exec(section);
    if (!heading) continue;
    const name = stable(heading[1].replace(/<[^>]*>/g, '').replace(/&#(?:39|x27);|&apos;/gi, "'")
      .replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&nbsp;', ' '));
    const year = Number(/Date joined:\s*<span[^>]*\btitle="(\d{4})-\d{2}-\d{2}"/i.exec(section)?.[1]);
    if (!name || !(year >= 2007 && year <= latestYear)) continue;
    if (dates.has(name) && dates.get(name) !== year) ambiguous.add(name);
    dates.set(name, year);
  }
  for (const name of ambiguous) dates.delete(name);
  if (!Number.isSafeInteger(revid) || dates.size < 25) throw Error('Yume Wiki author list is incomplete');
  return dates;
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

function normalize({ release, pages, categoryRows, authorPage, pilot, reviewedProxies, checked }) {
  const { version, revision } = release;
  const latestYear = Number(checked.slice(0, 4));
  const joined = authorDates(authorPage, latestYear);
  const sources = {
    release: { title: 'Yume Wiki · 最新版本', url: wiki + '/index.php?oldid=' + revision, license: wikiLicense },
    authors: { title: 'Yume Wiki · 作者目录', url: categoryUrl(categories[0][0]), license: wikiLicense },
    joined: { title: 'Yume Wiki · 作者列表（Date joined）',
      url: wiki + '/index.php?oldid=' + authorPage.revid, license: wikiLicense }
  };
  const historicalAuthors = new Map(pilot.authors.flatMap(author =>
    [author.name, ...author.aliases].map(name => [wikiAuthorKey(name), author])));
  const historicalWorlds = new Map(pilot.worlds.map(world => [stable(world.name), world]));
  const authors = new Map();
  function authorId(name, role) {
    const identity = wikiAuthorIdentity(name);
    const authorKey = wikiAuthorKey(name);
    const historical = historicalAuthors.get(authorKey);
    const id = historical?.id ?? key('wiki', authorKey);
    if (!authors.has(id)) authors.set(id, {
      id, name: historical?.name ?? identity?.name ?? name,
      aliases: [...new Set([...(historical?.aliases ?? []), ...(identity ? [identity.alias] : [])])],
      roles: new Set(), url: '', sources: new Set(), firstWorlds: [], firstWorldEvidence: []
    });
    const author = authors.get(id);
    author.roles.add(role);
    return id;
  }
  for (const { name, role } of categoryRows) {
    if (!named(name) || categoryGroups.has(name)) continue;
    const id = authorId(name, role);
    const author = authors.get(id);
    author.url = wikiAuthorIdentity(name)?.url ?? categoryUrl(name);
    author.sources.add('authors');
  }
  const catalogWorlds = [];
  const worlds = new Map();
  const tracks = new Map();
  const facts = [];
  const active = [];
  let unknown = 0;
  let missingPrimary = 0;
  let uncreditedMusic = 0;
  let thirdPartyMusic = 0;
  for (const [normal, { title, url, values }] of [...pages].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    const id = historicalWorlds.get(normal)?.id ?? key('world', normal);
    const primary = [...new Set(list(values['Has primary author']).map(name => authorId(name, '主创')))];
    const contributors = [...new Set(list(values['Has contributing author']).map(name => authorId(name, '贡献署名')))];
    const added = list(values['Version added'])[0] ?? '';
    const removed = list(values['Version removed'])[0] ?? '';
    const gaps = list(values['Version gaps']);
    const row = { title, url, names: list(values['Japanese name']), added, removed, gaps, primary, contributors };
    catalogWorlds.push(row);
    sources[id] = { title: 'Yume Wiki · ' + title, url, license: wikiLicense };
    for (const author of [...primary, ...contributors]) {
      if (!authors.get(author).sources.size) authors.get(author).sources.add(id);
    }
    const addedYear = values['Date added']?.[0]?.Year?.item?.[0];
    if (primary.length) worlds.set(id, { id, name: title, added, addedYear, authors: primary, sources: [id] });
    const status = worldVersionStatus(row, version);
    if (status === 'unknown') unknown++;
    if (status === 'present') {
      if (primary.length) active.push({ id, primary, contributors, music: values['Has BGM'] });
      else missingPrimary++;
    }
  }
  for (const world of worlds.values()) {
    if (compareVersions(world.added, world.added) === null || /^pre-/i.test(world.added)) continue;
    for (const id of world.authors) {
      const author = authors.get(id);
      const first = worlds.get(author.firstWorlds[0]);
      const earlier = first ? compareVersions(world.added, first.added) : -1;
      if (earlier < 0) author.firstWorlds = [world.id];
      if (earlier === 0) author.firstWorlds.push(world.id);
    }
    const historical = historicalWorlds.get(stable(world.name));
    if (historical?.image) {
      const refs = historical.image.sources.map(source => 'archived-' + source);
      historical.image.sources.forEach((source, index) => { sources[refs[index]] = pilot.sources[source]; });
      world.image = { ...historical.image, sources: refs };
    }
  }
  const activeIds = new Set(active.map(world => world.id));
  const authorByName = new Map([...authors.values()].flatMap(author =>
    [author.name, ...author.aliases].map(name => [wikiAuthorKey(name), author])));
  for (const { id, primary, contributors, music } of active) {
    for (const actor of contributors) {
      if (primary.every(owner => owner === actor)) continue;
      facts.push({ id: 'credit:' + id + ':' + actor, type: 'contribution', subtype: 'unspecified',
        status: 'verified', actor, version, world: id, sources: [id],
        observations: ['世界页「贡献作者」字段列有此署名。'] });
    }
    const used = new Set();
    for (const item of music) {
      const title = list(item['BGM/Title']?.item)[0];
      const names = list(item['BGM/Author']?.item);
      if (!title || !names.length) {
        uncreditedMusic++;
        continue;
      }
      const composers = [...new Set(names.map(name => authorByName.get(wikiAuthorKey(name))?.id).filter(Boolean))].sort();
      if (!composers.length) {
        thirdPartyMusic++;
        continue;
      }
      if (!primary.some(owner => composers.some(composer => composer !== owner))) continue;
      const track = key('track', JSON.stringify([stable(title), composers]));
      if (used.has(track)) continue;
      used.add(track);
      if (!tracks.has(track)) tracks.set(track, { id: track, name: title, authors: composers, sources: [id] });
      composers.forEach(composer => authors.get(composer).roles.add('作曲署名'));
      facts.push({ id: 'bgm:' + id + ':' + track, type: 'music', status: 'verified',
        version, world: id, track, sources: [id], observations: ['世界页 BGM 表列有此曲及其作曲署名。'] });
    }
  }
  // Proxy credit is a documented implementation event. Keep its original version and source.
  for (const fact of pilot.facts) {
    if (fact.type !== 'proxy' || fact.status !== 'verified' || !activeIds.has(fact.world) ||
        !worlds.get(fact.world).authors.includes(fact.recipient) || !authors.has(fact.actor)) continue;
    const refs = fact.sources.map(source => 'archived-' + source);
    fact.sources.forEach((source, index) => { sources[refs[index]] = pilot.sources[source]; });
    facts.push({ ...fact, sources: refs });
  }
  appendReviewedProxyFacts({ version, sources, authors: authors.values(), worlds: worlds.values(), activeIds, facts },
    reviewedProxies);
  const orderedAuthors = [...authors.values()].sort((a, b) => a.name.localeCompare(b.name, 'en'));
  for (const author of orderedAuthors) {
    const years = new Set([author.name, ...author.aliases].map(name => joined.get(stable(name))).filter(Boolean));
    if (years.size === 1) {
      author.timeline = { year: [...years][0], kind: 'joined', source: sources.joined };
      continue;
    }
    const debut = author.firstWorlds.map(id => worlds.get(id))
      .find(world => Number.isInteger(world.addedYear) && world.addedYear >= 2007 && world.addedYear <= latestYear);
    if (debut) author.timeline = { year: debut.addedYear, kind: 'first-world', source: sources[debut.id] };
  }
  const catalog = {
    checked, sources: [
      { title: 'Yume Wiki · 世界目录', url: categoryUrl(worldCategory), license: wikiLicense },
      ...categories.map(([title, role]) => ({ title: 'Yume Wiki · ' + role, url: categoryUrl(title), license: wikiLicense }))
    ],
    authors: orderedAuthors.map(({ id, name, roles, url }) => ({ id, name, roles: [...roles].sort(), url })),
    worlds: catalogWorlds
  };
  const digest = snapshotDigest({ sources, catalog, facts, authors: orderedAuthors });
  return {
    snapshot: {
      id: version.replaceAll(' ', '-') + '-' + digest, version, checked, releaseSource: 'release',
      coverage: '按 Yume Wiki 最新版本采集。全量目录含历史世界，自动关系取在当前版本、具备主创署名的世界。',
      gaps: [
        '贡献署名按世界计数。具体做了什么需查独立资料。',
        proxyCoverageNote,
        `世界在当前版本状态待核 ${unknown} 个；当前世界缺主创 ${missingPrimary} 个。`,
        `BGM 条目缺曲名或作曲署名 ${uncreditedMusic} 条；作曲者未在梦2记作者目录或世界署名中匹配 ${thirdPartyMusic} 条。`
      ]
    },
    sources, catalog,
    authors: orderedAuthors.map(({ roles, url, sources: refs, ...author }) => ({ ...author, sources: [...refs] })),
    worlds: [...worlds.values()], tracks: [...tracks.values()], passages: [], facts,
    coverageWorldIds: [...activeIds], independentCredits: true
  };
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
const current = normalize({ release, pages, categoryRows, authorPage, pilot, reviewedProxies, checked });
const { thumbnails, gaps } = await fetchAndCacheThumbnails(current.catalog.worlds, {
  request, log: message => console.log(message)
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
