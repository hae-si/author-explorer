import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { validateGraph } from '../src/graph-format.js';
import { validateFangames } from '../src/fangame-view.js';
import { buildGraph } from './model.mjs';
import {
  attachThumbnails, cacheThumbnails, collectFileThumbnails, normalizeFileTitle,
  thumbnailAssetDirectory, thumbnailCredit, thumbnailLabel, thumbnailRights,
  worldImageAssetSources
} from './wiki-thumbnails.mjs';

export const fangameAssetPrefix = 'assets/fangames/';
export const fangameAssetDirectory = new URL('../src/assets/fangames/', import.meta.url);
export const collectiveAssetPrefix = 'assets/thumbs/';

// Demencia's title image carries an explicit CC BY-SA 3.0 file-page licence. Other title images
// have no recorded licence and keep the generic rights wording.
export const fangameLicenseLabels = new Map([
  ['https://creativecommons.org/licenses/by-sa/3.0/', 'CC BY-SA 3.0']
]);

export function fangameRightsText(image) {
  const note = typeof image?.licenseNote === 'string' ? image.licenseNote.trim() : '';
  if (!note) return thumbnailRights;
  const label = fangameLicenseLabels.get(note);
  return label
    ? `图片许可按文件页为 ${label}（${note}）；版权归原作者所有，详见文件页。`
    : `图片许可按文件页为 ${note}；版权归原作者所有，详见文件页。`;
}

function remoteUrl(value) {
  return typeof value === 'string' && /^https:\/\/[^\s]+$/i.test(value);
}

// Collective Unconscious worlds already store their File: page in catalog.worlds[].imageSource.
// Resolve each file through prop=imageinfo (256px), cache into the shared thumbs directory while
// protecting the 2kki files, then attach images with the existing world thumbnail helper.
export async function attachCollectiveThumbnails(snapshot, {
  request, retries, log, assetsDir = thumbnailAssetDirectory, assetPrefix = collectiveAssetPrefix,
  fetchImage, convert, keep = [], prune = true, concurrency, collect = collectFileThumbnails
} = {}) {
  if (!Array.isArray(snapshot?.catalog?.worlds) || !Array.isArray(snapshot.worlds)) {
    throw new Error('Invalid Collective Unconscious snapshot');
  }
  const filesByWorld = new Map();
  const files = [];
  for (const world of snapshot.catalog.worlds) {
    const source = world.imageSource;
    if (!source?.title || !source?.url) throw new Error('Missing imageSource for world: ' + world.title);
    if (!remoteUrl(source.url) || !/^https:\/\/yume\.wiki\/File:/i.test(source.url)) {
      throw new Error('Invalid imageSource page for world: ' + world.title);
    }
    const fileTitle = normalizeFileTitle(source.title);
    filesByWorld.set(world.title, { fileTitle, page: source.url });
    files.push(fileTitle);
  }
  const infos = await collect(files, { request, retries, log });
  const pending = new Map();
  const gaps = [];
  for (const world of snapshot.catalog.worlds) {
    const source = filesByWorld.get(world.title);
    const info = infos.get(source.fileTitle);
    if (!info?.src || !remoteUrl(info.src)) {
      gaps.push({ title: world.title, reason: '文件页没有可用的 256px 缩略图' });
      continue;
    }
    pending.set(world.title, { fileTitle: source.fileTitle, src: info.src, page: source.page });
  }
  for (const world of snapshot.catalog.worlds) delete world.image;
  for (const world of snapshot.worlds) delete world.image;
  const cached = await cacheThumbnails(pending, {
    assetsDir, assetPrefix, fetchImage, convert, keep, prune, log, concurrency
  });
  const allGaps = [...gaps, ...cached.failures];
  attachThumbnails(snapshot, cached.thumbnails, { gaps: allGaps });
  return {
    thumbnails: cached.thumbnails,
    gaps: allGaps,
    stats: {
      worlds: snapshot.catalog.worlds.length,
      resolved: pending.size,
      assets: cached.stats.files,
      downloads: cached.stats.downloads,
      pruned: cached.stats.pruned,
      missing: allGaps.length
    }
  };
}

function imageTitleFile(value) {
  return typeof value === 'string' && /^File:/i.test(value) ? normalizeFileTitle(value) : null;
}

// Fangame works store image.title/page/revision/licenseNote from the Gamebox image. Their title
// image (image.thumb, falling back to image.url) is cached as 256x192 WebP under
// src/assets/fangames/; original image metadata is preserved and only src/label/credit/rights are
// added. Works without image (End, Late july, midsummer) are left alone and keep their placeholder.
export async function attachFangameThumbnails(fan, {
  assetsDir = fangameAssetDirectory, assetPrefix = fangameAssetPrefix,
  fetchImage, convert, keep = [], prune = true, log, concurrency
} = {}) {
  if (!Array.isArray(fan?.works)) throw new Error('Invalid fangame snapshot');
  const pending = new Map();
  const failures = [];
  for (const work of fan.works) {
    if (!work.image) continue;
    const remote = remoteUrl(work.image.thumb) ? work.image.thumb
      : (remoteUrl(work.image.url) ? work.image.url : null);
    const fileTitle = imageTitleFile(work.image.title);
    if (!remote || !fileTitle || !remoteUrl(work.image.page)) {
      failures.push({ title: work.title, reason: '标题图缺少文件页、页面或下载地址' });
      continue;
    }
    pending.set(String(work.id), { fileTitle, src: remote, page: work.image.page });
  }
  for (const work of fan.works) {
    if (!work.image) continue;
    delete work.image.src;
    delete work.image.label;
    delete work.image.credit;
    delete work.image.rights;
  }
  const cached = await cacheThumbnails(pending, {
    assetsDir, assetPrefix, fetchImage, convert, keep, prune, log, concurrency
  });
  for (const work of fan.works) {
    const image = work.image;
    if (!image) continue;
    const entry = cached.thumbnails.get(String(work.id));
    if (!entry) continue;
    image.src = entry.src;
    image.label = thumbnailLabel(image.title);
    image.credit = thumbnailCredit;
    image.rights = fangameRightsText(image);
  }
  const titleById = new Map(fan.works.map(work => [String(work.id), work.title]));
  const allFailures = [...failures, ...cached.failures.map(failure => ({
    title: titleById.get(failure.title) ?? failure.title, reason: failure.reason
  }))];
  const withImage = fan.works.filter(work => work.image).length;
  const cachedWorks = fan.works.filter(work => work.image?.src).length;
  const withoutImage = fan.works.filter(work => !work.image).length;
  return {
    thumbnails: cached.thumbnails,
    failures: allFailures,
    stats: {
      works: fan.works.length,
      withImage,
      cached: cachedWorks,
      withoutImage,
      attached: cached.thumbnails.size,
      assets: cached.stats.files,
      downloads: cached.stats.downloads,
      pruned: cached.stats.pruned,
      missing: allFailures.length
    }
  };
}

const root = new URL('../', import.meta.url);
const readJson = async name => JSON.parse(await readFile(new URL('data/' + name, root), 'utf8'));
async function writeJsonAtomic(name, data) {
  const target = new URL('data/' + name, root);
  const temporary = new URL('data/' + name + '.' + randomUUID() + '.tmp', root);
  try {
    await writeFile(temporary, JSON.stringify(data) + '\n');
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

const usage = 'Usage: node scripts/fetch-extra-thumbnails.mjs [--unconscious|--cu] [--fangames]';

export function parseExtraArgs(argv) {
  const options = { unconscious: false, fangames: false, help: false };
  for (const arg of argv) {
    if (arg === '--unconscious' || arg === '--cu') options.unconscious = true;
    else if (arg === '--fangames') options.fangames = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error('Unknown argument: ' + arg);
  }
  if (!options.unconscious && !options.fangames) options.unconscious = options.fangames = true;
  return options;
}

async function refreshCollective({ log }) {
  const snapshot = await readJson('unconscious.json');
  let keep = [];
  try {
    keep = worldImageAssetSources(await readJson('current.json'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const result = await attachCollectiveThumbnails(snapshot, { keep, log });
  const graph = validateGraph({ ...buildGraph(snapshot), catalog: snapshot.catalog });
  const missingCatalog = snapshot.catalog.worlds.filter(world => !world.image);
  const missingWorlds = snapshot.worlds.filter(world => !world.image);
  const missingFirst = graph.nodes.filter(node => node.firstWorld && !node.firstWorld.image);
  if (missingCatalog.length || missingWorlds.length || missingFirst.length) {
    console.warn('Collective Unconscious thumbnails missing: catalogue ' + missingCatalog.length +
      ', graph worlds ' + missingWorlds.length + ', first worlds ' + missingFirst.length +
      '; see snapshot gaps');
  }
  await writeJsonAtomic('unconscious.json', snapshot);
  console.log(`Collective Unconscious thumbnails: ${snapshot.catalog.worlds.length - missingCatalog.length}/` +
    `${snapshot.catalog.worlds.length} catalogue worlds, ${snapshot.worlds.length - missingWorlds.length}/` +
    `${snapshot.worlds.length} graph worlds, ${graph.nodes.filter(node => node.firstWorld?.image).length}/` +
    `${graph.nodes.filter(node => node.firstWorld).length} first worlds; assets ${result.stats.assets}, ` +
    `downloads ${result.stats.downloads}, pruned ${result.stats.pruned}, image sources ` +
    `${Object.keys(snapshot.sources).filter(id => id.startsWith('image-')).length}; snapshot ${snapshot.snapshot.id}`);
  const gapLines = snapshot.snapshot.gaps.filter(line => line.startsWith('缩略图缺失：'));
  if (gapLines.length) console.warn(gapLines.join('\n'));
}

async function refreshFangames({ log }) {
  const fan = await readJson('fangames.json');
  const result = await attachFangameThumbnails(fan, { log });
  validateFangames(fan);
  const withoutImage = fan.works.filter(work => !work.image).map(work => work.title);
  const notCached = fan.works.filter(work => work.image && !work.image.src).map(work => work.title);
  await writeJsonAtomic('fangames.json', fan);
  console.log(`Fangame title images: ${result.stats.cached}/${fan.works.length} works with cached image ` +
    `(${result.stats.withImage} have image metadata, ${result.stats.withoutImage} have no image), ` +
    `assets ${result.stats.assets}, downloads ${result.stats.downloads}, pruned ${result.stats.pruned}, ` +
    `missing ${result.stats.missing}; without image: ${withoutImage.join(', ') || 'none'}` +
    (notCached.length ? `; image not cached: ${notCached.join(', ')}` : ''));
  if (result.failures.length) {
    console.warn('Fangame images not cached: ' + result.failures.map(failure =>
      failure.title + '（' + failure.reason + '）').join('; '));
  }
}

async function main() {
  const options = parseExtraArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage);
    return;
  }
  const log = message => console.log(message);
  if (options.unconscious) await refreshCollective({ log });
  if (options.fangames) await refreshFangames({ log });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
