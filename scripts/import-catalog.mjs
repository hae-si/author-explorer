import { readFile, writeFile } from 'node:fs/promises';
import { wikiAuthorIdentity, wikiAuthorKey } from './wiki-author-identity.mjs';

const root = new URL('../', import.meta.url);
const readJson = async path => JSON.parse((await readFile(new URL(path, root), 'utf8')).replace(/^\uFEFF/, ''));
const writeJson = (path, value) => writeFile(new URL(path, root), JSON.stringify(value, null, 2) + '\n');
const [wiki, explorer, pilot] = await Promise.all([
  readJson('dist/wiki-catalog-source.json'), readJson('dist/catalog-explorer.json'), readJson('data/pilot.json')
]);
const key = value => value.normalize('NFKC').trim().toLowerCase();
const validName = value => typeof value === 'string' && value.trim() && !/^(?:none|unknown|missing|\?|n\/a|不明)$/i.test(value.trim());
const list = values => Array.isArray(values) ? values.filter(validName).map(value => value.trim()) : [];
const authors = new Map();
for (const author of pilot.authors) {
  authors.set(wikiAuthorKey(author.name), { id: author.id, name: author.name, roles: new Set(), category: false });
}
function assignAuthor(name, role) {
  const normal = wikiAuthorKey(name);
  if (!authors.has(normal)) authors.set(normal, {
    id: 'wiki-' + Buffer.from(normal).toString('base64url'), name: wikiAuthorIdentity(name)?.name ?? name,
    roles: new Set(), category: false
  });
  const author = authors.get(normal);
  author.roles.add(role);
  return author;
}
for (const row of wiki.authorCategories) {
  if (!validName(row.name)) continue;
  const author = assignAuthor(row.name, row.role);
  author.category = true;
}
const legacy = new Map(explorer.worldData.map(world => [key(world.title), world]));
const parsed = new Map();
for (const page of wiki.worlds) {
  if (page.namespace !== 3002 || !page.fulltext.startsWith('Yume 2kki:') || new URL(page.fullurl).hostname !== 'yume.wiki') {
    throw Error('Unexpected page in Yume 2kki catalogue');
  }
  const title = page.fulltext.slice('Yume 2kki:'.length);
  const normal = key(title);
  if (parsed.has(normal)) throw Error('Duplicate catalogue title: ' + title);
  const values = page.printouts;
  const explorerEntry = legacy.get(normal);
  const primary = list(values['Has primary author']);
  const contributors = list(values['Has contributing author']);
  const added = list(values['Version added'])[0] ?? explorerEntry?.verAdded ?? '';
  const removed = list(values['Version removed'])[0] ?? explorerEntry?.verRemoved ?? '';
  const gaps = list(values['Version gaps']);
  parsed.set(normal, {
    title, url: page.fullurl, names: list(values['Japanese name']),
    added, removed, gaps,
    primary: [...new Set(primary.map(name => assignAuthor(name, '主创').id))],
    contributors: [...new Set(contributors.map(name => assignAuthor(name, '贡献署名').id))],
    removedFlag: explorerEntry?.removed === true
  });
}
const unmatched = explorer.worldData.filter(world => !parsed.has(key(world.title)));
if (unmatched.length) throw Error('Explorer worlds missing from Wiki catalogue: ' + unmatched.map(world => world.title).join(', '));
const catalog = {
  checked: '2026-12-12', explorerDataUpdated: explorer.lastUpdate,
  explorerWorlds: explorer.worldData.length,
  sources: [
    { title: 'Yume Wiki · 世界目录', url: 'https://yume.wiki/Category:Yume_2kki_Locations' },
    { title: 'Yume Wiki · 作者目录', url: 'https://yume.wiki/Category:Yume_2kki_Authors' },
    { title: 'Yume Wiki · 作曲署名分类', url: 'https://yume.wiki/Category:Yume_2kki_BGM_Authors' },
    { title: 'Yume 2kki Explorer · 公开目录', url: 'https://explorer.yume.wiki/' }
  ],
  authors: [...authors.values()].map(({ roles, category, ...author }) => ({
    ...author, roles: [...roles].sort(),
    url: category ? (wikiAuthorIdentity(author.name)?.url ??
      'https://yume.wiki/Category:' + encodeURIComponent(author.name.replaceAll(' ', '_'))) : ''
  })).sort((a, b) => a.name.localeCompare(b.name, 'en')),
  worlds: [...parsed.values()].sort((a, b) => a.title.localeCompare(b.title, 'en'))
};
await writeJson('data/catalog.json', catalog);
console.log(`Wiki catalogue: ${catalog.worlds.length} worlds and ${catalog.authors.length} credited authors; includes all ${catalog.explorerWorlds} Explorer entries`);
