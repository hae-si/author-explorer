import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { validateGraph } from '../src/graph-format.js';
import { buildGraph } from './model.mjs';
import { attachThumbnails, fetchAndCacheThumbnails, worldImageAssetSources } from './wiki-thumbnails.mjs';

const root = new URL('../', import.meta.url);
const destination = new URL('data/current.json', root);

async function main() {
  const current = JSON.parse(await readFile(destination, 'utf8'));
  if (!Array.isArray(current.catalog?.worlds) || !current.catalog.worlds.length) {
    throw new Error('Snapshot has no catalogue worlds');
  }
  const before = current.snapshot.id;
  let keep = [];
  try {
    keep = worldImageAssetSources(JSON.parse(await readFile(new URL('data/unconscious.json', root), 'utf8')));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const { thumbnails, gaps, stats } = await fetchAndCacheThumbnails(current.catalog.worlds, {
    keep, log: message => console.log(message)
  });
  attachThumbnails(current, thumbnails, { gaps });
  const graph = validateGraph({ ...buildGraph(current), catalog: current.catalog });
  const missingCatalog = current.catalog.worlds.filter(world => !world.image);
  const missingWorlds = current.worlds.filter(world => !world.image);
  const imageSources = Object.keys(current.sources).filter(id => id.startsWith('image-'));
  const assetSrcs = new Set(current.catalog.worlds.flatMap(world => world.image ? [world.image.src] : []));
  if (missingCatalog.length || missingWorlds.length) {
    console.warn('Worlds without a thumbnail: catalogue ' + missingCatalog.length + ', graph ' +
      missingWorlds.length + '; see snapshot gaps');
  }
  const temporary = new URL('data/current.json.' + randomUUID() + '.tmp', root);
  try {
    await writeFile(temporary, JSON.stringify(current) + '\n');
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(`Thumbnails: ${current.catalog.worlds.length - missingCatalog.length}/${current.catalog.worlds.length} catalogue worlds, ` +
    `${current.worlds.length - missingWorlds.length}/${current.worlds.length} graph worlds; ` +
    `pageimages ${stats.pageImages}, fallback ${stats.fallbacks}, missing ${stats.missing}; ` +
    `assets ${stats.assets} files (${assetSrcs.size} referenced by catalogue), downloads ${stats.downloads}, ` +
    `pruned ${stats.pruned}; ${imageSources.length} image sources; snapshot ${before} -> ${current.snapshot.id}`);
  const gapLines = current.snapshot.gaps.filter(gap => gap.startsWith('缩略图缺失：'));
  if (gapLines.length) console.warn(gapLines.join('\n'));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
