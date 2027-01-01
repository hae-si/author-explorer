import { execFileSync } from 'node:child_process';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { normalize } from './wiki-snapshot.mjs';
import { buildGraph } from './model.mjs';
import { validateGraph } from '../src/graph-format.js';
import { worldVersionStatus } from '../src/catalog.js';
import { attachCollectiveThumbnails } from './fetch-extra-thumbnails.mjs';
import { worldImageAssetSources } from './wiki-thumbnails.mjs';

const root = new URL('../', import.meta.url);
const read = async path => JSON.parse(await readFile(new URL(path, root), 'utf8'));
if (!process.argv.includes('--from-source')) {
  execFileSync('python', ['-B', '-X', 'utf8', 'scripts/collect-unconscious.py'], { stdio: 'inherit' });
}
const input = await read('dist/cu-sources/input.json');
const current = await read('data/current.json');
const fan = await read('data/fangames.json');
const roster = fan.works.find(work => work.title === 'Collective Unconscious');
const catalog = new Map(fan.authors.map(author => [author.id, author]));
const identities = new Map(current.authors.map(author => [author.id, author]));
for (const id of roster.authors) {
  if (!identities.has(id)) identities.set(id, catalog.get(id));
}
const pilot = { authors: [...identities.values()], worlds: [], facts: [] };
const pages = new Map(input.worlds.map(world => [world.title.normalize('NFKC').toLowerCase(), world]));
if (pages.size !== input.worlds.length) throw Error('Duplicate location');
const snapshot = normalize({ ...input, pages, pilot, collective: true });
snapshot.snapshot.gaps.push('消歧义页面不计为世界：' + input.excluded.join('、'));
const thumbnailResult = await attachCollectiveThumbnails(snapshot, {
  keep: worldImageAssetSources(current), log: message => console.log(message)
});
const graph = validateGraph({ ...buildGraph(snapshot), catalog: snapshot.catalog });
const active = snapshot.catalog.worlds.filter(world => worldVersionStatus(world, snapshot.snapshot.version) === 'present');
if (active.length < 300 || graph.nodes.length < 80 || !graph.links.some(edge => edge.type === 'music') ||
    !graph.links.some(edge => edge.type === 'contribution') || graph.links.some(edge => edge.type === 'proxy')) {
  throw new Error('Unexpected Collective Unconscious coverage');
}
const target = new URL('data/unconscious.json', root);
const temporary = new URL('data/unconscious.json.tmp', root);
await writeFile(temporary, JSON.stringify(snapshot) + '\n');
await rename(temporary, target);
console.log(graph.manifest.version, graph.nodes.length, 'authors', graph.catalog.worlds.length, 'worlds',
  graph.manifest.worlds, 'credited active worlds', graph.links.length, 'links', graph.manifest.counts);
console.log('Thumbnails:', graph.catalog.worlds.filter(world => world.image).length + '/' + graph.catalog.worlds.length,
  'catalogue worlds,', graph.nodes.filter(node => node.firstWorld?.image).length + '/' +
  graph.nodes.filter(node => node.firstWorld).length, 'first worlds; assets', thumbnailResult.stats.assets,
  'downloads', thumbnailResult.stats.downloads, 'missing', thumbnailResult.stats.missing,
  'snapshot', snapshot.snapshot.id);
console.log(graph.manifest.gaps);
