import { createHash } from 'node:crypto';
import { access, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

export const wikiOrigin = 'https://yume.wiki';
export const thumbnailSize = 320;
export const thumbnailWidth = 256;
export const thumbnailHeight = 192;
export const thumbnailQuality = 75;
export const thumbnailAssetPrefix = 'assets/thumbs/';
export const thumbnailAssetDirectory = new URL('../src/assets/thumbs/', import.meta.url);
export const titlePrefix = 'Yume 2kki:';
export const pageImageBatchSize = 50;
export const fallbackBatchSize = 50;
export const fallbackMinRatio = 1.25;
export const fallbackMaxRatio = 1.4;
export const thumbnailGapPrefix = '缩略图缺失：';
export const thumbnailCredit = 'Yume Wiki 社区贡献者（详见文件页修订记录）';
export const thumbnailRights = '图片版权归原作者所有；Yume Wiki 收录，授权状态以文件页为准。';
export const imageReferer = 'https://explorer.yume.wiki/';
export const imageAccept = 'image/avif,image/webp,image/*,*/*;q=0.8';
export const browserUserAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const httpsUrl = value => typeof value === 'string' && /^https:\/\/[^\s]+$/i.test(value);
const localAssetUrl = value => typeof value === 'string' &&
  (/^assets\/[\w-]+\.(?:png|webp|jpe?g)$/i.test(value) || /^assets\/thumbs\/[\w-]+\.webp$/i.test(value));
const imageSrcUrl = value => httpsUrl(value) || localAssetUrl(value);
const fileName = fileTitle => fileTitle.replace(/^File:/i, '');

export const stableTitle = value => value.normalize('NFKC').trim().toLowerCase();
export const imageSourceId = fileTitle =>
  'image-' + Buffer.from(stableTitle(fileTitle)).toString('base64url');
export const imageSourceTitle = fileTitle => 'Yume Wiki · ' + fileTitle;
export const thumbnailLabel = fileTitle => 'Yume Wiki 缩略图 · ' + fileName(fileTitle);

// MediaWiki's canonical file-page URL keeps underscores, percent-encodes apostrophes and leaves
// punctuation such as ! , ( ) : @ $ * ; / readable. Matching it keeps labels, sources and page
// links consistent with the imageinfo `descriptionurl` returned by the API.
export function filePageUrl(fileTitle) {
  if (typeof fileTitle !== 'string' || !/^File:/i.test(fileTitle)) {
    throw new Error('Invalid thumbnail file title: ' + fileTitle);
  }
  const encoded = encodeURIComponent(fileName(fileTitle).replaceAll(' ', '_'))
    .replaceAll("'", '%27')
    .replaceAll('%2F', '/').replaceAll('%3A', ':').replaceAll('%24', '$')
    .replaceAll('%2A', '*').replaceAll('%2C', ',').replaceAll('%3B', ';').replaceAll('%40', '@');
  return wikiOrigin + '/File:' + encoded;
}

export function thumbnailImage({ fileTitle, src, page, width = thumbnailWidth, height = thumbnailHeight }) {
  if (typeof fileTitle !== 'string' || !/^File:/i.test(fileTitle)) {
    throw new Error('Invalid thumbnail file title: ' + fileTitle);
  }
  if (!imageSrcUrl(src)) throw new Error('Invalid thumbnail URL: ' + src);
  const filePage = page ?? filePageUrl(fileTitle);
  if (!httpsUrl(filePage)) throw new Error('Invalid thumbnail file page: ' + filePage);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error('Invalid thumbnail dimensions: ' + width + 'x' + height);
  }
  return {
    src,
    page: filePage,
    label: thumbnailLabel(fileTitle),
    credit: thumbnailCredit,
    rights: thumbnailRights,
    width,
    height
  };
}

export function normalizeFileTitle(title) {
  if (typeof title !== 'string' || !title.trim()) throw new Error('Invalid file title');
  const name = title.replace(/^File:/i, '').replaceAll('_', ' ').trim();
  if (!name) throw new Error('Invalid file title');
  return 'File:' + name;
}

function aliasResolver(response) {
  const aliases = new Map();
  for (const item of [...(response?.query?.normalized ?? []), ...(response?.query?.redirects ?? [])]) {
    if (typeof item?.from === 'string' && typeof item?.to === 'string') aliases.set(item.from, item.to);
  }
  return title => {
    let current = title;
    const seen = new Set();
    while (aliases.has(current) && !seen.has(current)) {
      seen.add(current);
      current = aliases.get(current);
    }
    return current;
  };
}

// Returns a Map keyed by the requested title so callers do not need to resolve
// normalized titles and redirects themselves.
export function collectPages(response, titles) {
  const resolve = aliasResolver(response);
  const pages = new Map((response?.query?.pages ?? []).filter(page => page?.title).map(page => [page.title, page]));
  const result = new Map();
  for (const title of titles) {
    const page = pages.get(resolve(title));
    if (page && page.missing !== true) result.set(title, page);
  }
  return result;
}

export function chooseFallbackImage(fileTitles, imageInfo) {
  const candidates = [];
  for (const title of fileTitles) {
    const info = imageInfo.get(title);
    if (!info || !Number.isFinite(info.width) || !Number.isFinite(info.height) || info.height <= 0) continue;
    const ratio = info.width / info.height;
    if (ratio < fallbackMinRatio || ratio > fallbackMaxRatio) continue;
    candidates.push({ title, info });
  }
  candidates.sort((left, right) =>
    (Number.isFinite(left.info.pageid) ? left.info.pageid : Number.MAX_SAFE_INTEGER) -
    (Number.isFinite(right.info.pageid) ? right.info.pageid : Number.MAX_SAFE_INTEGER) ||
    left.title.localeCompare(right.title, 'en'));
  for (const { title, info } of candidates) {
    const src = httpsUrl(info.thumburl) ? info.thumburl : (httpsUrl(info.url) ? info.url : null);
    if (!src) continue;
    const page = httpsUrl(info.descriptionurl) ? info.descriptionurl : filePageUrl(title);
    return { fileTitle: title, src, page };
  }
  return null;
}

export async function wikiRequest(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'Yume2kkiAuthorExplorer/0.1 (public author-credit snapshot thumbnails)' },
    signal: AbortSignal.timeout(45000)
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

// yume.wiki images are protected by Cloudflare: a direct browser navigation from localhost gets a
// challenge, while the Explorer origin is allowed. Sending the Explorer Referer keeps the static
// build independent of the live wiki while the download itself stays reproducible.
export async function downloadThumbnail(url, { fetchImpl = fetch, retries = 2, retryDelay = 1500, log } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetchImpl(url, {
        headers: {
          Referer: imageReferer,
          'User-Agent': browserUserAgent,
          Accept: imageAccept
        },
        signal: AbortSignal.timeout(45000)
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const type = response.headers.get('content-type') ?? '';
      if (type && !/^image\//i.test(type)) throw new Error('Unexpected content type: ' + type);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!bytes.length) throw new Error('Empty image response');
      return bytes;
    } catch (error) {
      if (attempt >= retries) {
        throw new Error('download failed: ' + (error?.message ?? String(error)), { cause: error });
      }
      if (log) log(`Thumbnail download retry ${attempt + 1}/${retries}: ${url}`);
      if (retryDelay > 0) await new Promise(resolve => setTimeout(resolve, retryDelay * (attempt + 1)));
    }
  }
}

export async function convertThumbnail(buffer, { sharpImpl = sharp } = {}) {
  return sharpImpl(buffer)
    .resize(thumbnailWidth, thumbnailHeight, { fit: 'cover', position: 'centre' })
    .webp({ quality: thumbnailQuality })
    .toBuffer();
}

export const thumbnailHash = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
export const thumbnailAssetPath = (hash, prefix = thumbnailAssetPrefix) => prefix + hash + '.webp';

async function mapLimit(values, limit, task) {
  let index = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), values.length) }, async () => {
    while (index < values.length) await task(values[index++]);
  });
  await Promise.all(workers);
}

// Downloads every remote thumbnail, converts it to a 256x192 WebP and stores it under
// src/assets/thumbs by the first 16 hex digits of the WebP SHA-256. Identical WebP bytes (and
// identical source URLs) are only downloaded, converted and written once.
export async function cacheThumbnails(thumbnails, {
  assetsDir = thumbnailAssetDirectory, assetPrefix = thumbnailAssetPrefix,
  fetchImage = downloadThumbnail, convert = convertThumbnail,
  keep = [], prune = true, log, concurrency = 8
} = {}) {
  const entries = thumbnails instanceof Map ? [...thumbnails.entries()] : Object.entries(thumbnails ?? {});
  const directory = assetsDir instanceof URL ? fileURLToPath(assetsDir) : String(assetsDir);
  const prefix = String(assetPrefix).endsWith('/') ? String(assetPrefix) : String(assetPrefix) + '/';
  // Shared asset directories (thumbs/) hold more than one dataset. `keep` names files that belong
  // to another dataset (asset path, file name or bare hash) so pruning never removes them.
  const keepNames = new Set([...(keep ?? [])].map(value => {
    const name = String(value).split('/').pop();
    return name.endsWith('.webp') ? name : name + '.webp';
  }));
  await mkdir(directory, { recursive: true });
  const titlesByRemote = new Map();
  for (const [title, item] of entries) {
    if (!httpsUrl(item?.src)) throw new Error('Invalid remote thumbnail URL for ' + title + ': ' + item?.src);
    const titles = titlesByRemote.get(item.src) ?? [];
    titles.push(title);
    titlesByRemote.set(item.src, titles);
  }
  const remotes = [...titlesByRemote.keys()];
  const results = new Map();
  let completed = 0;
  await mapLimit(remotes, concurrency, async remote => {
    try {
      const bytes = Buffer.from(await convert(await fetchImage(remote)));
      results.set(remote, { hash: thumbnailHash(bytes), bytes });
    } catch (error) {
      results.set(remote, { error: error?.message ?? String(error) });
    }
    completed++;
    if (log && (completed % 100 === 0 || completed === remotes.length)) {
      log(`Thumbnails downloaded and converted: ${completed}/${remotes.length}`);
    }
  });
  const files = new Map();
  for (const result of results.values()) {
    if (result.hash && !files.has(result.hash)) files.set(result.hash, result.bytes);
  }
  for (const [hash, bytes] of files) {
    const filePath = join(directory, hash + '.webp');
    let exists = true;
    try {
      await access(filePath);
    } catch {
      exists = false;
    }
    if (!exists) await writeFile(filePath, bytes);
  }
  let pruned = 0;
  const failuresBeforePrune = [...results.values()].some(result => result.error);
  if (prune && !failuresBeforePrune) {
    const used = new Set([...files.keys()].map(hash => hash + '.webp'));
    for (const name of await readdir(directory)) {
      if (/^[\w-]+\.webp$/.test(name) && !used.has(name) && !keepNames.has(name)) {
        await rm(join(directory, name), { force: true });
        pruned++;
      }
    }
  }
  const cached = new Map();
  const failures = [];
  for (const [title, item] of entries) {
    const result = results.get(item.src);
    if (result?.hash) {
      cached.set(title, {
        fileTitle: item.fileTitle,
        src: thumbnailAssetPath(result.hash, prefix),
        page: item.page,
        width: thumbnailWidth,
        height: thumbnailHeight
      });
    } else {
      failures.push({ title, reason: '下载失败：' + (result?.error ?? '未知错误') });
    }
  }
  return {
    thumbnails: cached,
    failures,
    stats: {
      entries: entries.length,
      downloads: remotes.length,
      files: files.size,
      pruned
    }
  };
}

async function query(request, params, retries) {
  const url = new URL('/api.php', wikiOrigin);
  url.search = new URLSearchParams(params).toString().replaceAll('+', '%20');
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await request(url);
      if (result?.error) throw new Error(result.error.code ?? 'API error');
      return result;
    } catch (error) {
      if (attempt >= retries) {
        throw new Error('Yume Wiki thumbnail API: ' + (error?.message ?? String(error)), { cause: error });
      }
      await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1)));
    }
  }
}

function batches(values, size) {
  const result = [];
  for (let offset = 0; offset < values.length; offset += size) result.push(values.slice(offset, offset + size));
  return result;
}

async function collectPageImages(worlds, request, retries, log) {
  const worldsByPage = new Map();
  for (const world of worlds) {
    if (typeof world?.title !== 'string' || !world.title.trim()) throw new Error('Invalid world title');
    const pageTitle = titlePrefix + world.title;
    if (worldsByPage.has(pageTitle)) throw new Error('Duplicate world title: ' + world.title);
    worldsByPage.set(pageTitle, world.title);
  }
  const images = new Map();
  const fallback = [];
  const gaps = [];
  const pageTitles = [...worldsByPage.keys()];
  for (const batch of batches(pageTitles, pageImageBatchSize)) {
    const response = await query(request, {
      action: 'query', prop: 'pageimages', piprop: 'thumbnail|name|original',
      pithumbsize: String(thumbnailSize), redirects: '1', titles: batch.join('|'),
      format: 'json', formatversion: '2'
    }, retries);
    const pages = collectPages(response, batch);
    for (const pageTitle of batch) {
      const worldTitle = worldsByPage.get(pageTitle);
      const page = pages.get(pageTitle);
      if (!page) {
        gaps.push({ title: worldTitle, reason: '未找到世界页面' });
        continue;
      }
      const src = page.thumbnail?.source;
      if (page.pageimage && httpsUrl(src)) {
        const fileTitle = normalizeFileTitle('File:' + page.pageimage);
        images.set(worldTitle, { fileTitle, src, page: filePageUrl(fileTitle) });
      } else {
        fallback.push({ pageTitle, worldTitle });
      }
    }
    if (log) log(`Thumbnail pageimages checked: ${images.size + fallback.length + gaps.length}`);
  }
  return { images, fallback, gaps };
}

async function collectFallbackImages(fallback, request, retries, log) {
  const images = new Map();
  const gaps = [];
  if (!fallback.length) return { images, gaps };
  const worldsByPage = new Map(fallback.map(item => [item.pageTitle, item.worldTitle]));
  const imagesByPage = new Map();
  for (const batch of batches([...worldsByPage.keys()], fallbackBatchSize)) {
    let continuation = {};
    do {
      const response = await query(request, {
        action: 'query', prop: 'images', imlimit: 'max', redirects: '1', titles: batch.join('|'),
        format: 'json', formatversion: '2', ...continuation
      }, retries);
      const pages = collectPages(response, batch);
      for (const pageTitle of batch) {
        const page = pages.get(pageTitle);
        if (!page) continue;
        const list = imagesByPage.get(pageTitle) ?? [];
        for (const image of page.images ?? []) {
          if (typeof image?.title === 'string' && /^File:/i.test(image.title)) list.push(normalizeFileTitle(image.title));
        }
        imagesByPage.set(pageTitle, list);
      }
      continuation = response.continue ?? null;
    } while (continuation);
  }
  const fileTitles = [...new Set([...imagesByPage.values()].flat())];
  const imageInfo = new Map();
  for (const batch of batches(fileTitles, fallbackBatchSize)) {
    const response = await query(request, {
      action: 'query', prop: 'imageinfo', iiprop: 'url|size', iiurlwidth: String(thumbnailSize),
      redirects: '1', titles: batch.join('|'), format: 'json', formatversion: '2'
    }, retries);
    const pages = collectPages(response, batch);
    for (const [requested, page] of pages) {
      const info = page.imageinfo?.[0];
      if (!info) continue;
      imageInfo.set(requested, {
        pageid: page.pageid, width: info.width, height: info.height,
        url: info.url, thumburl: info.thumburl, descriptionurl: info.descriptionurl
      });
    }
  }
  for (const pageTitle of worldsByPage.keys()) {
    const worldTitle = worldsByPage.get(pageTitle);
    const chosen = chooseFallbackImage(imagesByPage.get(pageTitle) ?? [], imageInfo);
    if (chosen) images.set(worldTitle, chosen);
    else gaps.push({ title: worldTitle, reason: '页面没有宽高比 1.25–1.4 的图片' });
  }
  if (log) log(`Thumbnail fallback checked: ${fallback.length}`);
  return { images, gaps };
}

export async function collectThumbnails(worlds, { request = wikiRequest, retries = 2, log } = {}) {
  const primary = await collectPageImages(worlds, request, retries, log);
  const fallback = await collectFallbackImages(primary.fallback, request, retries, log);
  return {
    thumbnails: new Map([...primary.images, ...fallback.images]),
    gaps: [...primary.gaps, ...fallback.gaps],
    stats: {
      worlds: worlds.length,
      pageImages: primary.images.size,
      fallbacks: fallback.images.size,
      missing: primary.gaps.length + fallback.gaps.length
    }
  };
}

// Resolves 256px thumbnails for File: titles directly through prop=imageinfo. Datasets such as
// Collective Unconscious already record the file page in their source data instead of pageimages.
export async function collectFileThumbnails(files, { request = wikiRequest, retries = 2, log } = {}) {
  const titles = [];
  const seen = new Set();
  for (const file of files) {
    const raw = typeof file === 'string' ? file : (file?.fileTitle ?? file?.title);
    if (typeof raw !== 'string' || !raw.trim()) throw new Error('Invalid file title for thumbnail');
    const title = normalizeFileTitle(raw);
    if (!seen.has(title)) {
      seen.add(title);
      titles.push(title);
    }
  }
  const images = new Map();
  for (const batch of batches(titles, fallbackBatchSize)) {
    const response = await query(request, {
      action: 'query', prop: 'imageinfo', iiprop: 'url|size', iiurlwidth: String(thumbnailWidth),
      redirects: '1', titles: batch.join('|'), format: 'json', formatversion: '2'
    }, retries);
    const pages = collectPages(response, batch);
    for (const title of batch) {
      const info = pages.get(title)?.imageinfo?.[0];
      if (!info) continue;
      const src = httpsUrl(info.thumburl) ? info.thumburl : (httpsUrl(info.url) ? info.url : null);
      if (!src) continue;
      images.set(title, {
        fileTitle: title,
        src,
        page: httpsUrl(info.descriptionurl) ? info.descriptionurl : filePageUrl(title),
        width: info.thumbwidth ?? info.width,
        height: info.thumbheight ?? info.height
      });
    }
    if (log) log(`File thumbnails checked: ${images.size}/${titles.length}`);
  }
  return images;
}

export async function fetchAndCacheThumbnails(worlds, options = {}) {
  const { request, retries, log, assetsDir, assetPrefix, fetchImage, convert, keep, prune, concurrency } = options;
  const collected = await collectThumbnails(worlds, { request, retries, log });
  const cached = await cacheThumbnails(collected.thumbnails, {
    assetsDir, assetPrefix, fetchImage, convert, keep, prune, log, concurrency
  });
  return {
    thumbnails: cached.thumbnails,
    gaps: [...collected.gaps, ...cached.failures],
    stats: {
      ...collected.stats,
      assets: cached.stats.files,
      downloads: cached.stats.downloads,
      pruned: cached.stats.pruned,
      downloadFailures: cached.failures.length
    }
  };
}

// Local image sources referenced by a world snapshot (catalogue and graph worlds). Other datasets
// sharing src/assets/thumbs/ add these to `keep` while refreshing their own thumbnails.
export function worldImageAssetSources(data) {
  return [...(data?.catalog?.worlds ?? []), ...(data?.worlds ?? [])]
    .flatMap(world => world.image?.src ? [world.image.src] : []);
}

export function snapshotDigest({ sources, catalog, facts, authors }) {
  return createHash('sha256').update(JSON.stringify([
    sources, catalog, facts, authors.map(author => author.timeline)
  ])).digest('hex').slice(0, 10);
}

export function refreshSnapshotId(data) {
  const version = data?.snapshot?.version;
  if (typeof version !== 'string' || !version) throw new Error('Missing snapshot version');
  data.snapshot.id = version.replaceAll(' ', '-') + '-' + snapshotDigest({
    sources: data.sources, catalog: data.catalog, facts: data.facts, authors: data.authors
  });
  return data;
}

// Adds catalogue thumbnails (attribution only) and world thumbnails (attribution plus a file-page
// source) without touching unrelated worlds, facts, versions or collection dates.
export function attachThumbnails(data, thumbnails, { gaps = [] } = {}) {
  if (!data?.catalog?.worlds || !Array.isArray(data.worlds) || !data.sources || !data.snapshot) {
    throw new Error('Invalid snapshot for thumbnails');
  }
  const entries = thumbnails instanceof Map ? [...thumbnails.entries()] : Object.entries(thumbnails ?? {});
  const records = new Map();
  for (const [title, thumbnail] of entries) {
    if (!thumbnail?.fileTitle) throw new Error('Missing thumbnail file title for ' + title);
    records.set(title, {
      fileTitle: thumbnail.fileTitle,
      image: thumbnailImage(thumbnail)
    });
  }
  for (const world of data.catalog.worlds) {
    const entry = records.get(world.title);
    if (entry) world.image = { ...entry.image };
  }
  const pending = new Map();
  for (const world of data.worlds) {
    const entry = records.get(world.name);
    if (!entry) continue;
    const id = imageSourceId(entry.fileTitle);
    const source = { title: imageSourceTitle(entry.fileTitle), url: entry.image.page };
    const existing = data.sources[id];
    if (existing) {
      if (existing.title !== source.title || existing.url !== source.url || existing.license) {
        throw new Error('Image source conflict: ' + id);
      }
    } else {
      const previous = pending.get(id);
      if (previous && (previous.title !== source.title || previous.url !== source.url)) {
        throw new Error('Image source conflict: ' + id);
      }
      pending.set(id, source);
    }
    world.image = { ...entry.image, sources: [id] };
  }
  for (const id of [...pending.keys()].sort()) data.sources[id] = pending.get(id);
  if (Array.isArray(data.snapshot.gaps)) {
    data.snapshot.gaps = data.snapshot.gaps.filter(gap => !gap.startsWith(thumbnailGapPrefix));
    const seen = new Set();
    for (const gap of gaps) {
      const line = thumbnailGapPrefix + gap.title + '（' + gap.reason + '）';
      if (!seen.has(line)) {
        seen.add(line);
        data.snapshot.gaps.push(line);
      }
    }
  }
  return refreshSnapshotId(data);
}
