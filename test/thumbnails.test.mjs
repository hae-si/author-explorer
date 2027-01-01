import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import sharp from 'sharp';
import { buildGraph } from '../scripts/model.mjs';
import { encodeWikiGraph } from '../scripts/wiki-wire.mjs';
import {
  attachThumbnails, cacheThumbnails, chooseFallbackImage, collectPages, collectThumbnails,
  convertThumbnail, downloadThumbnail, filePageUrl, imageSourceId, imageSourceTitle,
  refreshSnapshotId, snapshotDigest, thumbnailAssetPath, thumbnailCredit, thumbnailHash,
  thumbnailImage, thumbnailLabel, thumbnailRights
} from '../scripts/wiki-thumbnails.mjs';
import { schemaVersion, validateGraph } from '../src/graph-format.js';

const localSrc = 'assets/thumbs/0123456789abcdef.webp';
const validImage = {
  src: localSrc,
  page: 'https://yume.wiki/File:W.png',
  label: 'Yume Wiki 缩略图 · W.png',
  credit: thumbnailCredit,
  rights: thumbnailRights,
  width: 256,
  height: 192
};
const remoteImage = {
  src: 'https://yume.wiki/images/thumb/a/aa/W.png/320px-W.png',
  page: 'https://yume.wiki/File:W.png',
  label: 'Yume Wiki 缩略图 · W.png',
  credit: thumbnailCredit,
  rights: thumbnailRights
};

function fakeApi({ pages = {}, images = {}, files = {}, aliases = {} } = {}) {
  const calls = [];
  const request = async url => {
    const params = url.searchParams;
    const prop = params.get('prop');
    const titles = (params.get('titles') ?? '').split('|');
    calls.push({ prop, titles, params: Object.fromEntries(params) });
    const normalized = [];
    const results = [];
    for (const requested of titles) {
      const target = aliases[requested] ?? requested;
      if (target !== requested) normalized.push({ from: requested, to: target });
      if (prop === 'pageimages') {
        const page = pages[target];
        results.push(page ? { pageid: page.pageid, ns: 3002, title: target, ...page } : { title: target, missing: true });
      } else if (prop === 'images') {
        results.push({ pageid: 1, ns: 3002, title: target, images: images[target] ?? [] });
      } else if (prop === 'imageinfo') {
        const info = files[target];
        results.push(info ? { pageid: info.pageid, title: target, imageinfo: [info] } : { title: target, missing: true });
      } else {
        throw new Error('Unexpected prop: ' + prop);
      }
    }
    return { query: { pages: results, ...(normalized.length ? { normalized } : {}) } };
  };
  return { calls, request };
}

test('file page URLs, image records and image sources follow MediaWiki conventions', () => {
  assert.equal(filePageUrl('File:00-00AM.png'), 'https://yume.wiki/File:00-00AM.png');
  assert.equal(filePageUrl("File:Cornfolk's Grounds.png"), 'https://yume.wiki/File:Cornfolk%27s_Grounds.png');
  assert.equal(filePageUrl('File:Private Rooms (Blue).png'), 'https://yume.wiki/File:Private_Rooms_(Blue).png');
  assert.equal(filePageUrl('File:CrimsonChairAreapng,.jpeg'), 'https://yume.wiki/File:CrimsonChairAreapng,.jpeg');
  assert.equal(filePageUrl('File:Welcome to the Domino Maze!.png'),
    'https://yume.wiki/File:Welcome_to_the_Domino_Maze!.png');
  assert.equal(filePageUrl('File:ゆめ2っき - EasyRPG Player 17.05.2021 10 02 04.png'),
    'https://yume.wiki/File:%E3%82%86%E3%82%812%E3%81%A3%E3%81%8D_-_EasyRPG_Player_17.05.2021_10_02_04.png');
  assert.throws(() => filePageUrl('00-00AM.png'), /Invalid thumbnail file title/);

  const local = thumbnailImage({ fileTitle: 'File:00-00AM.png', src: localSrc });
  assert.deepEqual(local, {
    src: localSrc,
    page: 'https://yume.wiki/File:00-00AM.png',
    label: 'Yume Wiki 缩略图 · 00-00AM.png',
    credit: thumbnailCredit,
    rights: thumbnailRights,
    width: 256,
    height: 192
  });
  assert.equal(local.label, thumbnailLabel('File:00-00AM.png'));
  assert.ok(/[\u4e00-\u9fff]/.test(local.credit) && /[\u4e00-\u9fff]/.test(local.rights));
  const remote = thumbnailImage({ fileTitle: 'File:00-00AM.png', src: remoteImage.src });
  assert.equal(remote.src, remoteImage.src);
  assert.deepEqual(thumbnailImage({ fileTitle: 'File:00-00AM.png', src: localSrc, width: 256, height: 192 }), local);
  assert.equal(imageSourceId('File:00-00AM.png'),
    'image-' + Buffer.from('file:00-00am.png').toString('base64url'));
  assert.equal(imageSourceTitle('File:00-00AM.png'), 'Yume Wiki · File:00-00AM.png');
  assert.throws(() => thumbnailImage({ fileTitle: 'File:W.png', src: 'http://yume.wiki/W.png' }),
    /Invalid thumbnail URL/);
  assert.throws(() => thumbnailImage({ fileTitle: 'File:W.png', src: 'assets/other/W.webp' }),
    /Invalid thumbnail URL/);
  assert.throws(() => thumbnailImage({ fileTitle: 'File:W.png', src: localSrc,
    page: 'http://yume.wiki/File:W.png' }), /Invalid thumbnail file page/);
  assert.throws(() => thumbnailImage({ fileTitle: 'File:W.png', src: localSrc, width: 0 }),
    /Invalid thumbnail dimensions/);
});

test('page responses resolve normalized titles, redirects and missing pages', () => {
  const response = {
    query: {
      normalized: [{ from: 'Yume 2kki:Old Name', to: 'Yume 2kki:New Name' }],
      redirects: [{ from: 'Yume 2kki:New Name', to: 'Yume 2kki:Final Name' }],
      pages: [
        { pageid: 1, title: 'Yume 2kki:Final Name', pageimage: 'Final.png' },
        { pageid: 2, title: 'Yume 2kki:Plain', pageimage: 'Plain.png' },
        { title: 'Yume 2kki:Gone', missing: true }
      ]
    }
  };
  const pages = collectPages(response, ['Yume 2kki:Old Name', 'Yume 2kki:Plain', 'Yume 2kki:Gone', 'Yume 2kki:Absent']);
  assert.equal(pages.get('Yume 2kki:Old Name').pageimage, 'Final.png');
  assert.equal(pages.get('Yume 2kki:Plain').pageimage, 'Plain.png');
  assert.equal(pages.has('Yume 2kki:Gone'), false);
  assert.equal(pages.has('Yume 2kki:Absent'), false);
});

test('fallback picks the lowest page id image whose aspect ratio is 1.25–1.4', () => {
  const info = new Map([
    ['File:DiceFC.png', { pageid: 10, width: 13, height: 16, url: 'https://yume.wiki/images/f/f4/DiceFC.png',
      thumburl: 'https://yume.wiki/images/f/f4/DiceFC.png' }],
    ['File:FCCnewer.png', { pageid: 78499, width: 1920, height: 1440,
      url: 'https://yume.wiki/images/2/26/FCCnewer.png',
      thumburl: 'https://yume.wiki/images/thumb/2/26/FCCnewer.png/320px-FCCnewer.png',
      descriptionurl: 'https://yume.wiki/File:FCCnewer.png' }],
    ['File:Fc caverns.png', { pageid: 31070, width: 960, height: 720,
      url: 'https://yume.wiki/images/9/9a/Fc_caverns.png',
      thumburl: 'https://yume.wiki/images/thumb/9/9a/Fc_caverns.png/320px-Fc_caverns.png',
      descriptionurl: 'https://yume.wiki/File:Fc_caverns.png' }],
    ['File:Wide.png', { pageid: 1, width: 1920, height: 800, url: 'https://yume.wiki/images/Wide.png',
      thumburl: 'https://yume.wiki/images/Wide.png' }],
    ['File:Tall.png', { pageid: 2, width: 600, height: 800, url: 'https://yume.wiki/images/Tall.png',
      thumburl: 'https://yume.wiki/images/Tall.png' }],
    ['File:NoInfo.png', undefined],
    ['File:Insecure.png', { pageid: 3, width: 960, height: 720, url: 'http://yume.wiki/images/Insecure.png',
      thumburl: 'http://yume.wiki/images/Insecure.png' }]
  ]);
  const chosen = chooseFallbackImage(
    ['File:DiceFC.png', 'File:Wide.png', 'File:Tall.png', 'File:NoInfo.png', 'File:Insecure.png',
      'File:FCCnewer.png', 'File:Fc caverns.png'],
    info
  );
  assert.deepEqual(chosen, {
    fileTitle: 'File:Fc caverns.png',
    src: 'https://yume.wiki/images/thumb/9/9a/Fc_caverns.png/320px-Fc_caverns.png',
    page: 'https://yume.wiki/File:Fc_caverns.png'
  });
  const withoutThumb = chooseFallbackImage(['File:Original.png'], new Map([
    ['File:Original.png', { pageid: 1, width: 800, height: 600, url: 'https://yume.wiki/images/Original.png' }]
  ]));
  assert.deepEqual(withoutThumb, {
    fileTitle: 'File:Original.png',
    src: 'https://yume.wiki/images/Original.png',
    page: 'https://yume.wiki/File:Original.png'
  });
  assert.equal(chooseFallbackImage(['File:Wide.png', 'File:DiceFC.png'], info), null);
  assert.equal(chooseFallbackImage([], info), null);
});

test('collectThumbnails uses pageimages first, falls back to images/imageinfo and reports gaps', async () => {
  const worlds = [
    { title: '00:00 AM', url: 'https://yume.wiki/2kki/00:00_AM' },
    { title: 'Redirected World', url: 'https://yume.wiki/2kki/Redirected_World' },
    { title: 'FC Caverns', url: 'https://yume.wiki/2kki/FC_Caverns' },
    { title: 'Wooded Lakeside', url: 'https://yume.wiki/2kki/Wooded_Lakeside' },
    { title: 'No Image', url: 'https://yume.wiki/2kki/No_Image' },
    { title: 'Missing Page', url: 'https://yume.wiki/2kki/Missing_Page' }
  ];
  const { calls, request } = fakeApi({
    pages: {
      'Yume 2kki:00:00 AM': { pageid: 10, pageimage: '00-00AM.png', thumbnail: {
        source: 'https://yume.wiki/images/thumb/9/97/00-00AM.png/320px-00-00AM.png', width: 320, height: 240 } },
      'Yume 2kki:FC Caverns': { pageid: 11 },
      'Yume 2kki:Wooded Lakeside': { pageid: 12 },
      'Yume 2kki:No Image': { pageid: 13 }
    },
    aliases: { 'Yume 2kki:Redirected World': 'Yume 2kki:00:00 AM' },
    images: {
      'Yume 2kki:FC Caverns': [
        { ns: 6, title: 'File:DiceFC.png' },
        { ns: 6, title: 'File:FCCnewer.png' },
        { ns: 6, title: 'File:Fc caverns.png' },
        { ns: 6, title: 'File:Zodiac fortress fc section.png' }
      ],
      'Yume 2kki:Wooded Lakeside': [
        { ns: 6, title: 'File:WoodedLakesideBOutsideStructure.png' },
        { ns: 6, title: 'File:Wooded Lakeside train.png' }
      ],
      'Yume 2kki:No Image': [{ ns: 6, title: 'File:Wide.png' }]
    },
    files: {
      'File:DiceFC.png': { pageid: 10, width: 13, height: 16, url: 'https://yume.wiki/images/f/f4/DiceFC.png' },
      'File:FCCnewer.png': { pageid: 78499, width: 1920, height: 1440,
        url: 'https://yume.wiki/images/2/26/FCCnewer.png',
        thumburl: 'https://yume.wiki/images/thumb/2/26/FCCnewer.png/320px-FCCnewer.png',
        descriptionurl: 'https://yume.wiki/File:FCCnewer.png' },
      'File:Fc caverns.png': { pageid: 31070, width: 960, height: 720,
        url: 'https://yume.wiki/images/9/9a/Fc_caverns.png',
        thumburl: 'https://yume.wiki/images/thumb/9/9a/Fc_caverns.png/320px-Fc_caverns.png',
        descriptionurl: 'https://yume.wiki/File:Fc_caverns.png' },
      'File:Zodiac fortress fc section.png': { pageid: 37688, width: 960, height: 720,
        url: 'https://yume.wiki/images/5/55/Zodiac_fortress_fc_section.png',
        thumburl: 'https://yume.wiki/images/thumb/5/55/Zodiac_fortress_fc_section.png/320px-Zodiac_fortress_fc_section.png',
        descriptionurl: 'https://yume.wiki/File:Zodiac_fortress_fc_section.png' },
      'File:WoodedLakesideBOutsideStructure.png': { pageid: 44917, width: 960, height: 720,
        url: 'https://yume.wiki/images/4/42/WoodedLakesideBOutsideStructure.png',
        thumburl: 'https://yume.wiki/images/thumb/4/42/WoodedLakesideBOutsideStructure.png/320px-WoodedLakesideBOutsideStructure.png',
        descriptionurl: 'https://yume.wiki/File:WoodedLakesideBOutsideStructure.png' },
      'File:Wooded Lakeside train.png': { pageid: 43738, width: 768, height: 576,
        url: 'https://yume.wiki/images/b/b9/Wooded_Lakeside_train.png',
        thumburl: 'https://yume.wiki/images/thumb/b/b9/Wooded_Lakeside_train.png/320px-Wooded_Lakeside_train.png',
        descriptionurl: 'https://yume.wiki/File:Wooded_Lakeside_train.png' },
      'File:Wide.png': { pageid: 1, width: 1920, height: 800, url: 'https://yume.wiki/images/Wide.png' }
    }
  });
  const result = await collectThumbnails(worlds, { request, retries: 0 });
  assert.deepEqual(result.stats, { worlds: 6, pageImages: 2, fallbacks: 2, missing: 2 });
  assert.deepEqual(result.gaps, [
    { title: 'Missing Page', reason: '未找到世界页面' },
    { title: 'No Image', reason: '页面没有宽高比 1.25–1.4 的图片' }
  ]);
  assert.deepEqual(result.thumbnails.get('00:00 AM'), {
    fileTitle: 'File:00-00AM.png',
    src: 'https://yume.wiki/images/thumb/9/97/00-00AM.png/320px-00-00AM.png',
    page: 'https://yume.wiki/File:00-00AM.png'
  });
  assert.deepEqual(result.thumbnails.get('Redirected World'), result.thumbnails.get('00:00 AM'));
  assert.deepEqual(result.thumbnails.get('FC Caverns'), {
    fileTitle: 'File:Fc caverns.png',
    src: 'https://yume.wiki/images/thumb/9/9a/Fc_caverns.png/320px-Fc_caverns.png',
    page: 'https://yume.wiki/File:Fc_caverns.png'
  });
  assert.deepEqual(result.thumbnails.get('Wooded Lakeside'), {
    fileTitle: 'File:Wooded Lakeside train.png',
    src: 'https://yume.wiki/images/thumb/b/b9/Wooded_Lakeside_train.png/320px-Wooded_Lakeside_train.png',
    page: 'https://yume.wiki/File:Wooded_Lakeside_train.png'
  });
  assert.equal(result.thumbnails.has('No Image'), false);
  assert.equal(result.thumbnails.has('Missing Page'), false);

  assert.deepEqual(calls.map(call => call.prop), ['pageimages', 'images', 'imageinfo']);
  const pageImageParams = calls[0].params;
  assert.equal(pageImageParams.piprop, 'thumbnail|name|original');
  assert.equal(pageImageParams.pithumbsize, '320');
  assert.equal(pageImageParams.redirects, '1');
  assert.deepEqual(calls[1].titles, ['Yume 2kki:FC Caverns', 'Yume 2kki:Wooded Lakeside', 'Yume 2kki:No Image']);
  assert.ok(calls[2].titles.includes('File:Fc caverns.png'));
  assert.ok(calls[2].titles.includes('File:Wooded Lakeside train.png'));
  assert.equal(calls[2].params.iiurlwidth, '320');
});

test('collectThumbnails batches pageimages requests by 50 titles', async () => {
  const pages = {};
  const worlds = [];
  for (let index = 0; index < 51; index++) {
    const title = 'World ' + index;
    worlds.push({ title, url: '' });
    pages['Yume 2kki:' + title] = {
      pageid: index + 1, pageimage: 'W' + index + '.png',
      thumbnail: { source: 'https://yume.wiki/images/thumb/x/W' + index + '.png/320px-W' + index + '.png',
        width: 320, height: 240 }
    };
  }
  const { calls, request } = fakeApi({ pages });
  const result = await collectThumbnails(worlds, { request, retries: 0 });
  assert.equal(result.thumbnails.size, 51);
  assert.deepEqual(calls.map(call => call.titles.length), [50, 1]);
  assert.deepEqual(result.gaps, []);
});

test('downloadThumbnail sends Explorer and browser headers, retries transient failures and then stops', async () => {
  const calls = [];
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const fetchImpl = async (url, options) => {
    calls.push({ url, headers: options.headers });
    if (calls.length === 1) return new Response('busy', { status: 403, headers: { 'content-type': 'text/html' } });
    return new Response(image, { status: 200, headers: { 'content-type': 'image/png' } });
  };
  const bytes = await downloadThumbnail('https://yume.wiki/images/a.png', {
    fetchImpl, retries: 2, retryDelay: 0
  });
  assert.deepEqual(bytes, image);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers.Referer, 'https://explorer.yume.wiki/');
  assert.match(calls[0].headers.Accept, /image\/webp/);
  assert.match(calls[0].headers['User-Agent'], /Mozilla\/5\.0/);
  assert.equal(calls[0].url, 'https://yume.wiki/images/a.png');

  let attempts = 0;
  await assert.rejects(downloadThumbnail('https://yume.wiki/images/b.png', {
    fetchImpl: async () => { attempts++; return new Response('nope', { status: 403 }); },
    retries: 2, retryDelay: 0
  }), /download failed: HTTP 403/);
  assert.equal(attempts, 3);
});

test('convertThumbnail produces a cover-cropped 256x192 WebP hashed by its bytes', async () => {
  const source = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#336699' } })
    .png().toBuffer();
  const webp = await convertThumbnail(source);
  const metadata = await sharp(webp).metadata();
  assert.equal(metadata.format, 'webp');
  assert.equal(metadata.width, 256);
  assert.equal(metadata.height, 192);
  assert.equal(thumbnailHash(webp), createHash('sha256').update(webp).digest('hex').slice(0, 16));
  assert.match(thumbnailHash(webp), /^[0-9a-f]{16}$/);
  assert.equal(thumbnailAssetPath('0123456789abcdef'), 'assets/thumbs/0123456789abcdef.webp');
});

test('cacheThumbnails writes deduplicated WebP assets, prunes stale files and reports failures', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'author-explorer-thumbs-'));
  try {
    const red = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#cc3333' } })
      .png().toBuffer();
    const blue = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#3333cc' } })
      .png().toBuffer();
    const remote = {
      a: 'https://yume.wiki/images/a.png',
      a2: 'https://yume.wiki/images/a-copy.png',
      b: 'https://yume.wiki/images/b.png',
      bad: 'https://yume.wiki/images/bad.png'
    };
    const fetched = [];
    const fetchImage = async url => {
      fetched.push(url);
      if (url === remote.bad) throw new Error('download failed: HTTP 403');
      return url === remote.b ? blue : red;
    };
    const entries = new Map([
      ['A', { fileTitle: 'File:A.png', src: remote.a, page: 'https://yume.wiki/File:A.png' }],
      ['A2', { fileTitle: 'File:A2.png', src: remote.a2, page: 'https://yume.wiki/File:A2.png' }],
      ['B', { fileTitle: 'File:B.png', src: remote.b, page: 'https://yume.wiki/File:B.png' }],
      ['B2', { fileTitle: 'File:B2.png', src: remote.b, page: 'https://yume.wiki/File:B2.png' }]
    ]);
    await writeFile(join(directory, 'deadbeefdeadbeef.webp'), 'stale');
    const result = await cacheThumbnails(entries, { assetsDir: directory, fetchImage, prune: true });
    assert.equal(result.failures.length, 0);
    assert.deepEqual([...fetched].sort(), [remote.a, remote.a2, remote.b].sort());
    assert.equal(result.stats.downloads, 3);
    assert.equal(result.stats.files, 2);
    assert.equal(result.stats.pruned, 1);

    const expectedRed = await convertThumbnail(red);
    const expectedBlue = await convertThumbnail(blue);
    const redHash = thumbnailHash(expectedRed);
    const blueHash = thumbnailHash(expectedBlue);
    const redAsset = thumbnailAssetPath(redHash);
    const blueAsset = thumbnailAssetPath(blueHash);
    assert.equal(result.thumbnails.get('A').src, redAsset);
    assert.equal(result.thumbnails.get('A2').src, redAsset);
    assert.equal(result.thumbnails.get('B').src, blueAsset);
    assert.equal(result.thumbnails.get('B2').src, blueAsset);
    assert.equal(result.thumbnails.get('A').page, 'https://yume.wiki/File:A.png');
    assert.equal(result.thumbnails.get('A').width, 256);
    assert.equal(result.thumbnails.get('A').height, 192);
    assert.deepEqual(await readdir(directory).then(names => names.sort()), [
      redHash + '.webp', blueHash + '.webp'
    ].sort());
    assert.deepEqual(await readFile(join(directory, redHash + '.webp')), expectedRed);
    assert.deepEqual(await readFile(join(directory, blueHash + '.webp')), expectedBlue);

    await writeFile(join(directory, 'stale0000000000.webp'), 'stale');
    const failed = await cacheThumbnails(new Map([
      ['Good', entries.get('A')],
      ['Broken', { fileTitle: 'File:Broken.png', src: remote.bad, page: 'https://yume.wiki/File:Broken.png' }]
    ]), { assetsDir: directory, fetchImage, prune: true });
    assert.deepEqual(failed.failures, [{ title: 'Broken', reason: '下载失败：download failed: HTTP 403' }]);
    assert.equal(failed.thumbnails.has('Good'), true);
    assert.equal(failed.thumbnails.has('Broken'), false);
    assert.equal(failed.stats.pruned, 0);
    assert.equal(existsSync(join(directory, 'stale0000000000.webp')), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('cacheThumbnails supports a custom asset prefix and protects other datasets from pruning', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'author-explorer-prefix-'));
  try {
    const bytes = Buffer.from('shared-webp-bytes');
    const hash = thumbnailHash(bytes);
    await writeFile(join(directory, 'cafebabecafebabe.webp'), 'other dataset');
    await writeFile(join(directory, 'stale0000000000.webp'), 'stale');
    const result = await cacheThumbnails(new Map([
      ['A', { fileTitle: 'File:A.png', src: 'https://yume.wiki/images/a.png', page: 'https://yume.wiki/File:A.png' }]
    ]), {
      assetsDir: directory, assetPrefix: 'assets/fangames', keep: ['cafebabecafebabe'],
      fetchImage: async () => bytes, convert: async buffer => buffer, prune: true
    });
    assert.equal(result.thumbnails.get('A').src, 'assets/fangames/' + hash + '.webp');
    assert.equal(result.stats.pruned, 1);
    assert.deepEqual((await readdir(directory)).sort(), [
      'cafebabecafebabe.webp', hash + '.webp'
    ].sort());
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

function snapshotFixture() {
  return {
    snapshot: {
      id: '1.0-test-0000000000', version: '1.0 test', checked: '2026-12-15',
      gaps: ['贡献署名按世界计数。']
    },
    sources: {
      release: { title: 'Yume Wiki · 最新版本', url: 'https://yume.wiki/index.php?oldid=1' },
      'world-00': { title: 'Yume Wiki · 00:00 AM', url: 'https://yume.wiki/2kki/00:00_AM' },
      'world-fc': { title: 'Yume Wiki · FC Caverns', url: 'https://yume.wiki/2kki/FC_Caverns' }
    },
    catalog: {
      checked: '2026-12-15',
      sources: [{ title: 'Yume Wiki · 世界目录',
        url: 'https://yume.wiki/Category:Yume_2kki_Locations' }],
      authors: [{ id: 'wiki-a', name: 'A', roles: ['主创'], url: 'https://yume.wiki/Category:A' }],
      worlds: [
        { title: '00:00 AM', url: 'https://yume.wiki/2kki/00:00_AM', names: [], added: '0.129g',
          removed: '', gaps: [], primary: ['wiki-a'], contributors: [] },
        { title: 'FC Caverns', url: 'https://yume.wiki/2kki/FC_Caverns', names: [], added: '0.129g',
          removed: '', gaps: [], primary: ['wiki-a'], contributors: [] },
        { title: 'Catalog Only', url: 'https://yume.wiki/2kki/Catalog_Only', names: [], added: '',
          removed: '', gaps: [], primary: [], contributors: [] },
        { title: 'Missing World', url: 'https://yume.wiki/2kki/Missing_World', names: [], added: '',
          removed: '', gaps: [], primary: [], contributors: [] }
      ]
    },
    authors: [{
      id: 'wiki-a', name: 'A', aliases: [], sources: ['world-00'], firstWorlds: ['world-00'],
      firstWorldEvidence: [],
      timeline: { year: 2020, kind: 'joined',
        source: { title: 'Yume Wiki · 作者列表（Date joined）', url: 'https://yume.wiki/index.php?oldid=2' } }
    }],
    worlds: [
      { id: 'world-00', name: '00:00 AM', added: '0.129g', addedYear: 2026, authors: ['wiki-a'],
        sources: ['world-00'] },
      { id: 'world-fc', name: 'FC Caverns', added: '0.129g', addedYear: 2026, authors: ['wiki-a'],
        sources: ['world-fc'] }
    ],
    tracks: [], passages: [], facts: [], coverageWorldIds: ['world-00', 'world-fc'], independentCredits: true
  };
}

const thumbnailFixture = () => new Map([
  ['00:00 AM', {
    fileTitle: 'File:00-00AM.png',
    src: 'assets/thumbs/1111111111111111.webp',
    page: 'https://yume.wiki/File:00-00AM.png',
    width: 256, height: 192
  }],
  ['FC Caverns', {
    fileTitle: 'File:Fc caverns.png',
    src: 'assets/thumbs/2222222222222222.webp',
    page: 'https://yume.wiki/File:Fc_caverns.png',
    width: 256, height: 192
  }],
  ['Catalog Only', {
    fileTitle: 'File:Catalog Only.png',
    src: 'assets/thumbs/3333333333333333.webp',
    page: 'https://yume.wiki/File:Catalog_Only.png',
    width: 256, height: 192
  }]
]);

test('attachThumbnails adds local pictures, file-page sources and a fresh snapshot id', () => {
  const data = snapshotFixture();
  const before = data.snapshot.id;
  attachThumbnails(data, thumbnailFixture(), {
    gaps: [{ title: 'Missing World', reason: '未找到世界页面' }]
  });

  const catalogImage = thumbnailImage({
    fileTitle: 'File:00-00AM.png',
    src: 'assets/thumbs/1111111111111111.webp',
    page: 'https://yume.wiki/File:00-00AM.png'
  });
  assert.deepEqual(data.catalog.worlds[0].image, catalogImage);
  assert.equal('sources' in data.catalog.worlds[0].image, false);
  assert.deepEqual(data.catalog.worlds[2].image, thumbnailImage({
    fileTitle: 'File:Catalog Only.png',
    src: 'assets/thumbs/3333333333333333.webp'
  }));
  assert.equal(data.catalog.worlds[3].image, undefined);
  assert.deepEqual(data.catalog.worlds[1].image, thumbnailImage(thumbnailFixture().get('FC Caverns')));

  const id00 = imageSourceId('File:00-00AM.png');
  const idFc = imageSourceId('File:Fc caverns.png');
  assert.deepEqual(data.worlds[0].image, { ...catalogImage, sources: [id00] });
  assert.deepEqual(data.worlds[1].image, {
    ...thumbnailImage(thumbnailFixture().get('FC Caverns')), sources: [idFc]
  });
  assert.deepEqual(data.sources[id00], {
    title: 'Yume Wiki · File:00-00AM.png', url: 'https://yume.wiki/File:00-00AM.png'
  });
  assert.deepEqual(data.sources[idFc], {
    title: 'Yume Wiki · File:Fc caverns.png', url: 'https://yume.wiki/File:Fc_caverns.png'
  });
  assert.equal('license' in data.sources[id00], false);
  assert.equal('license' in data.sources[idFc], false);
  assert.equal(Object.keys(data.sources).filter(id => id.startsWith('image-')).length, 2);
  assert.equal(Object.keys(data.sources).filter(id => id.includes('Catalog') || id.includes('catalog')).length, 0);
  assert.deepEqual(data.snapshot.gaps, [
    '贡献署名按世界计数。',
    '缩略图缺失：Missing World（未找到世界页面）'
  ]);
  assert.notEqual(data.snapshot.id, before);
  assert.equal(data.snapshot.id, '1.0-test-' + snapshotDigest({
    sources: data.sources, catalog: data.catalog, facts: data.facts, authors: data.authors
  }));

  const stable = structuredClone(data);
  attachThumbnails(data, thumbnailFixture(), {
    gaps: [{ title: 'Missing World', reason: '未找到世界页面' }]
  });
  assert.deepEqual(data, stable);
});

test('attachThumbnails shares one source for a reused picture, replaces gaps and rejects conflicts', () => {
  const data = snapshotFixture();
  const shared = new Map([
    ['00:00 AM', { fileTitle: 'File:Shared.png',
      src: 'assets/thumbs/4444444444444444.webp',
      page: 'https://yume.wiki/File:Shared.png', width: 256, height: 192 }],
    ['FC Caverns', { fileTitle: 'File:Shared.png',
      src: 'assets/thumbs/4444444444444444.webp',
      page: 'https://yume.wiki/File:Shared.png', width: 256, height: 192 }]
  ]);
  attachThumbnails(data, shared, {});
  const id = imageSourceId('File:Shared.png');
  assert.deepEqual(data.worlds[0].image.sources, [id]);
  assert.deepEqual(data.worlds[1].image.sources, [id]);
  assert.equal(Object.keys(data.sources).filter(key => key.startsWith('image-')).length, 1);
  assert.deepEqual(data.snapshot.gaps, ['贡献署名按世界计数。']);

  const conflict = snapshotFixture();
  conflict.sources[imageSourceId('File:00-00AM.png')] = {
    title: 'Yume Wiki · File:00-00AM.png', url: 'https://yume.wiki/File:Other.png'
  };
  assert.throws(() => attachThumbnails(conflict, thumbnailFixture(), {}), /Image source conflict/);
  const licensed = snapshotFixture();
  licensed.sources[imageSourceId('File:00-00AM.png')] = {
    title: 'Yume Wiki · File:00-00AM.png', url: 'https://yume.wiki/File:00-00AM.png',
    license: 'https://creativecommons.org/licenses/by-nc-sa/4.0/'
  };
  assert.throws(() => attachThumbnails(licensed, thumbnailFixture(), {}), /Image source conflict/);
  assert.throws(() => attachThumbnails({}, thumbnailFixture(), {}), /Invalid snapshot/);
});

function graphFixture({ worlds, nodes = [] }) {
  return {
    manifest: {
      schemaVersion, id: 'test', version: '1.0', authors: nodes.length, links: 0, worlds: 0, worldNames: [],
      gaps: [],
      releaseSource: { title: 'Yume Wiki · 最新版本', url: 'https://yume.wiki/index.php?oldid=1' },
      counts: Object.fromEntries(['music', 'contribution', 'proxy'].map(type =>
        [type, { verified: 0, pending: 0, conflict: 0, excluded: 0 }]))
    },
    nodes, links: [], evidence: {}, pending: [],
    catalog: {
      checked: '2026-12-15',
      sources: [{ title: 'Yume Wiki · 世界目录', url: 'https://yume.wiki/Category:Yume_2kki_Locations' }],
      authors: [],
      worlds
    }
  };
}

const bareWorld = { title: 'W', url: 'https://yume.wiki/2kki/W', names: [], gaps: [], added: '',
  removed: '', primary: [], contributors: [] };

test('catalogue pictures allow local WebP assets and https, with https page and full attribution', () => {
  const valid = [
    { ...bareWorld },
    { ...bareWorld, title: 'W2', url: 'https://yume.wiki/2kki/W2', image: { ...validImage } },
    { ...bareWorld, title: 'W3', url: 'https://yume.wiki/2kki/W3',
      image: { ...validImage, src: 'assets/W.png' } },
    { ...bareWorld, title: 'W4', url: 'https://yume.wiki/2kki/W4',
      image: { ...validImage, src: remoteImage.src } }
  ];
  assert.doesNotThrow(() => validateGraph(graphFixture({ worlds: valid })));
  const broken = [
    { ...validImage, src: 'http://yume.wiki/images/thumb/a/aa/W.png/320px-W.png' },
    { ...validImage, src: 'assets/thumbs/not-a-hash.jpg' },
    { ...validImage, src: 'assets/other/W.webp' },
    { ...validImage, src: 'javascript:alert(1)' },
    { ...validImage, page: 'http://yume.wiki/File:W.png' },
    { ...validImage, page: '' },
    { ...validImage, label: '' },
    { ...validImage, credit: '   ' },
    { ...validImage, rights: undefined },
    null
  ];
  for (const image of broken) {
    assert.throws(() => validateGraph(graphFixture({
      worlds: [{ ...bareWorld, image }]
    })), /Invalid catalogue thumbnail attribution/);
  }
});

test('first-world pictures allow local assets and still require https page, attribution and sources', () => {
  const node = image => ({
    id: 'a', name: 'A', aliases: [],
    sources: [{ title: 'Yume Wiki · 作者目录', url: 'https://yume.wiki/Category:Yume_2kki_Authors' }],
    firstWorld: {
      jointDebuts: ['W'],
      sources: [{ title: 'Yume Wiki · W', url: 'https://yume.wiki/2kki/W' }],
      image
    }
  });
  const worldSource = [{ title: 'Yume Wiki · File:W.png', url: 'https://yume.wiki/File:W.png' }];
  assert.doesNotThrow(() => validateGraph(graphFixture({
    worlds: [], nodes: [node({ ...validImage, sources: worldSource })]
  })));
  assert.doesNotThrow(() => validateGraph(graphFixture({
    worlds: [], nodes: [node({ ...validImage, src: 'assets/W.png', sources: worldSource })]
  })));
  assert.doesNotThrow(() => validateGraph(graphFixture({
    worlds: [], nodes: [node({ ...validImage, src: remoteImage.src, sources: worldSource })]
  })));
  for (const image of [
    { ...validImage, sources: [] },
    { ...validImage, credit: '', sources: worldSource },
    { ...validImage, label: '', sources: worldSource },
    { ...validImage, page: 'http://yume.wiki/File:W.png', sources: worldSource },
    { ...validImage, src: 'assets/thumbs/not-a-hash.jpg', sources: worldSource }
  ]) {
    assert.throws(() => validateGraph(graphFixture({ worlds: [], nodes: [node(image)] })),
      /Invalid thumbnail attribution/);
  }
});

test('buildGraph forwards a local world picture to every author who debuted there', () => {
  const data = JSON.parse(readFileSync(new URL('../data/pilot.json', import.meta.url), 'utf8'));
  const world = data.worlds.find(row => row.id === 'amoeba-woods');
  const image = { ...validImage, label: 'Yume Wiki 缩略图 · Amoeba Woods.png',
    page: 'https://yume.wiki/File:Amoeba_Woods.png', sources: ['image-test'] };
  data.sources['image-test'] = { title: 'Yume Wiki · File:Amoeba Woods.png',
    url: 'https://yume.wiki/File:Amoeba_Woods.png' };
  world.image = image;
  const graph = buildGraph(data);
  const node = graph.nodes.find(row => row.id === 'nabisae');
  assert.ok(node.firstWorld.jointDebuts.includes('Amoeba Woods'));
  assert.deepEqual(node.firstWorld.image, {
    ...image,
    sources: [{ title: 'Yume Wiki · File:Amoeba Woods.png', url: 'https://yume.wiki/File:Amoeba_Woods.png' }]
  });
  assert.doesNotThrow(() => validateGraph(graph));
});

test('current snapshot covers every catalogue world with cached WebP assets and stays under the wiki budget', async () => {
  const current = JSON.parse(readFileSync(new URL('../data/current.json', import.meta.url), 'utf8'));
  const unconscious = JSON.parse(readFileSync(new URL('../data/unconscious.json', import.meta.url), 'utf8'));
  const notEmpty = value => typeof value === 'string' && value.trim().length > 0;
  const assetPattern = /^assets\/thumbs\/([0-9a-f]{16})\.webp$/;
  const assertImage = (image, name) => {
    assert.ok(image, 'missing thumbnail: ' + name);
    const match = assetPattern.exec(image.src);
    assert.ok(match, 'remote or invalid src for ' + name + ': ' + image.src);
    assert.match(image.page, /^https:\/\/yume\.wiki\/File:/, name);
    assert.ok(notEmpty(image.label) && notEmpty(image.credit) && notEmpty(image.rights), name);
    assert.equal(image.width, 256, name);
    assert.equal(image.height, 192, name);
    return match[1];
  };
  const referencedHashes = new Set();
  assert.equal(current.catalog.worlds.length, 1643);
  for (const world of current.catalog.worlds) {
    referencedHashes.add(assertImage(world.image, 'catalogue ' + world.title));
    assert.equal('sources' in world.image, false, world.title);
  }
  const sourceIds = new Set(Object.keys(current.sources));
  const cover = current.worlds.length;
  for (const world of current.worlds) {
    const hash = assertImage(world.image, 'world ' + world.name);
    referencedHashes.add(hash);
    assert.ok(Array.isArray(world.image.sources) && world.image.sources.length === 1, world.name);
    const sourceId = world.image.sources[0];
    assert.match(sourceId, /^image-/);
    assert.ok(sourceIds.has(sourceId), world.name);
    const source = current.sources[sourceId];
    assert.match(source.url, /^https:\/\/yume\.wiki\/File:/);
    assert.equal(source.url, world.image.page);
    assert.match(source.title, /^Yume Wiki · File:/);
    assert.equal('license' in source, false);
  }
  assert.equal(cover, 1640);
  const imageSources = Object.keys(current.sources).filter(id => id.startsWith('image-'));
  assert.ok(imageSources.length <= cover);
  assert.equal(new Set(imageSources.map(id => current.sources[id].url)).size, imageSources.length);

  // src/assets/thumbs/ is shared by Yume 2kki and Collective Unconscious. Collect both datasets'
  // references and require the directory to match their union exactly (nothing missing, nothing
  // left behind by an older run or another dataset).
  for (const world of unconscious.catalog.worlds) {
    const image = world.image;
    assert.ok(image, 'missing Collective Unconscious catalogue thumbnail: ' + world.title);
    const match = assetPattern.exec(image.src);
    assert.ok(match, 'Collective Unconscious remote or invalid src for ' + world.title);
    referencedHashes.add(match[1]);
    assert.equal(image.page, world.imageSource.url, world.title);
    assert.ok(notEmpty(image.label) && notEmpty(image.credit) && notEmpty(image.rights), world.title);
    assert.equal(image.width, 256, world.title);
    assert.equal(image.height, 192, world.title);
  }
  for (const world of unconscious.worlds) {
    const image = world.image;
    assert.ok(image, 'missing Collective Unconscious world thumbnail: ' + world.name);
    const match = assetPattern.exec(image.src);
    assert.ok(match, 'Collective Unconscious remote or invalid src for ' + world.name);
    referencedHashes.add(match[1]);
    assert.ok(Array.isArray(image.sources) && image.sources.length === 1, world.name);
  }
  const assetsDirectory = new URL('../src/assets/thumbs/', import.meta.url);
  const files = (await readdir(assetsDirectory)).filter(name => name.endsWith('.webp'));
  const referencedFiles = new Set([...referencedHashes].map(hash => hash + '.webp'));
  assert.ok(referencedFiles.size > 1500);
  for (const name of referencedFiles) assert.ok(files.includes(name), 'missing asset file: ' + name);
  assert.equal(files.length, referencedFiles.size, 'unreferenced WebP files in src/assets/thumbs');
  const sample = await readFile(fileURLToPath(new URL([...referencedFiles][0], assetsDirectory)));
  const metadata = await sharp(sample).metadata();
  assert.equal(metadata.format, 'webp');
  assert.equal(metadata.width, 256);
  assert.equal(metadata.height, 192);

  const fcCaverns = current.catalog.worlds.find(world => world.title === 'FC Caverns');
  assert.equal(fcCaverns.image.page, 'https://yume.wiki/File:Fc_caverns.png');
  const wooded = current.catalog.worlds.find(world => world.title === 'Wooded Lakeside');
  assert.equal(wooded.image.page, 'https://yume.wiki/File:Wooded_Lakeside_train.png');
  assert.equal(fcCaverns.image.label, 'Yume Wiki 缩略图 · Fc caverns.png');
  assert.equal(wooded.image.label, 'Yume Wiki 缩略图 · Wooded Lakeside train.png');
  assert.deepEqual(current.snapshot.gaps.filter(gap => gap.startsWith('缩略图缺失：')), []);

  const graph = validateGraph({ ...buildGraph(current), catalog: current.catalog });
  const withPictures = graph.nodes.filter(node => node.firstWorld?.image);
  assert.ok(withPictures.length > 100);
  assert.ok(withPictures.every(node => assetPattern.test(node.firstWorld.image.src)));
  const catalogByPage = new Map(current.catalog.worlds.filter(world => world.image)
    .map(world => [world.image.page, world.image]));
  for (const node of withPictures) {
    const image = node.firstWorld.image;
    const source = catalogByPage.get(image.page);
    assert.ok(source, 'first-world picture is not the first world catalogue picture: ' + node.id);
    assert.equal(image.src, source.src, node.id);
    assert.equal(image.label, source.label, node.id);
    assert.equal(image.credit, source.credit, node.id);
    assert.equal(image.rights, source.rights, node.id);
  }
  // A node may only show the picture of its own first world, never another world's picture,
  // and nodes without a first world carry no picture at all.
  const pageWorld = new Map(current.worlds.map(world => [world.image.page, world.name]));
  assert.equal(pageWorld.size, current.worlds.length);
  for (const node of graph.nodes.filter(node => node.firstWorld)) {
    assert.ok(node.firstWorld.image, node.id);
    assert.equal(pageWorld.get(node.firstWorld.image.page), node.firstWorld.name, node.id);
  }
  const withoutFirstWorld = graph.nodes.filter(node => !node.firstWorld);
  assert.ok(withoutFirstWorld.length > 0);
  assert.ok(withoutFirstWorld.every(node => node.firstWorld === undefined && node.image === undefined));
  assert.equal(refreshSnapshotId(structuredClone(current)).snapshot.id, current.snapshot.id);
  assert.equal(current.snapshot.id, '0.129h-patch-8-' + snapshotDigest({
    sources: current.sources, catalog: current.catalog, facts: current.facts, authors: current.authors
  }));
  const json = JSON.stringify(graph);
  assert.ok(gzipSync(json).length <= 1_000_000);
  const encoded = encodeWikiGraph(graph);
  if (encoded.encoding === 'gzip+base64') assert.ok(encoded.payload.length <= 1_000_000);
});
