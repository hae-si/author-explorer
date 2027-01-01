import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildGraph } from '../scripts/model.mjs';
import {
  attachCollectiveThumbnails, attachFangameThumbnails, fangameRightsText, parseExtraArgs
} from '../scripts/fetch-extra-thumbnails.mjs';
import {
  collectFileThumbnails, imageSourceId, refreshSnapshotId, snapshotDigest, thumbnailCredit,
  thumbnailHash, thumbnailLabel, thumbnailRights
} from '../scripts/wiki-thumbnails.mjs';
import { validateGraph } from '../src/graph-format.js';
import { validateFangames } from '../src/fangame-view.js';

test('extra thumbnail CLI flags default to both datasets and allow single-dataset runs', () => {
  assert.deepEqual(parseExtraArgs([]), { unconscious: true, fangames: true, help: false });
  assert.deepEqual(parseExtraArgs(['--fangames']), { unconscious: false, fangames: true, help: false });
  assert.deepEqual(parseExtraArgs(['--unconscious']), { unconscious: true, fangames: false, help: false });
  assert.deepEqual(parseExtraArgs(['--cu']), { unconscious: true, fangames: false, help: false });
  assert.throws(() => parseExtraArgs(['--unknown']), /Unknown argument/);
});

test('fangame rights keep the generic wording unless the file page records a licence', () => {
  assert.equal(fangameRightsText({}), thumbnailRights);
  assert.equal(fangameRightsText({ licenseNote: '  ' }), thumbnailRights);
  const demencia = fangameRightsText({ licenseNote: 'https://creativecommons.org/licenses/by-sa/3.0/' });
  assert.match(demencia, /CC BY-SA 3\.0/);
  assert.ok(demencia.includes('https://creativecommons.org/licenses/by-sa/3.0/'));
  assert.match(demencia, /文件页/);
  assert.doesNotMatch(demencia, /BY-NC-SA/);
  assert.match(fangameRightsText({ licenseNote: 'https://creativecommons.org/licenses/by/4.0/' }),
    /https:\/\/creativecommons\.org\/licenses\/by\/4\.0\//);
});

test('collectFileThumbnails resolves File thumbnails through imageinfo and reports missing files', async () => {
  const calls = [];
  const request = async url => {
    const params = url.searchParams;
    const titles = params.get('titles').split('|');
    calls.push({ params: Object.fromEntries(params), titles });
    return {
      query: {
        pages: titles.map(title => {
          if (title === 'File:A.png') return { pageid: 1, title, imageinfo: [{
            thumburl: 'https://yume.wiki/images/thumb/a/File_A.png/256px-File_A.png',
            url: 'https://yume.wiki/images/a/File_A.png',
            descriptionurl: 'https://yume.wiki/File:File_A.png',
            width: 640, height: 480, thumbwidth: 256, thumbheight: 192
          }] };
          if (title === 'File:B.png') return { pageid: 2, title, imageinfo: [{
            url: 'https://yume.wiki/images/b/File_B.png',
            descriptionurl: 'https://yume.wiki/File:File_B.png', width: 200, height: 150
          }] };
          return { title, missing: true };
        })
      }
    };
  };
  const result = await collectFileThumbnails(['File:A.png', 'File:B.png', 'File:Missing.png', 'File:A.png'],
    { request, retries: 0 });
  assert.deepEqual(calls[0].titles, ['File:A.png', 'File:B.png', 'File:Missing.png']);
  assert.equal(calls[0].params.prop, 'imageinfo');
  assert.equal(calls[0].params.iiprop, 'url|size');
  assert.equal(calls[0].params.iiurlwidth, '256');
  assert.equal(calls[0].params.redirects, '1');
  assert.deepEqual(result.get('File:A.png'), {
    fileTitle: 'File:A.png',
    src: 'https://yume.wiki/images/thumb/a/File_A.png/256px-File_A.png',
    page: 'https://yume.wiki/File:File_A.png',
    width: 256,
    height: 192
  });
  assert.equal(result.get('File:B.png').src, 'https://yume.wiki/images/b/File_B.png');
  assert.equal(result.get('File:B.png').page, 'https://yume.wiki/File:File_B.png');
  assert.equal(result.has('File:Missing.png'), false);

  const batches = [];
  const many = Array.from({ length: 51 }, (_, index) => 'File:W' + index + '.png');
  const batchRequest = async url => {
    const params = url.searchParams;
    const titles = params.get('titles').split('|');
    batches.push(titles);
    return { query: { pages: titles.map(title => ({
      title, imageinfo: [{ thumburl: 'https://yume.wiki/images/' + encodeURIComponent(title) + '/256px.png',
        url: 'https://yume.wiki/images/' + encodeURIComponent(title) + '.png',
        descriptionurl: 'https://yume.wiki/' + encodeURIComponent(title) }]
    })) } };
  };
  const all = await collectFileThumbnails(many, { request: batchRequest, retries: 0 });
  assert.equal(all.size, 51);
  assert.deepEqual(batches.map(batch => batch.length), [50, 1]);
});

function collectiveFixture() {
  return {
    snapshot: {
      id: '0.1-test-0000000000', version: '0.1 test', checked: '2027-01-01',
      releaseSource: 'release', coverage: 'test', gaps: ['既有缺口']
    },
    sources: {
      release: { title: 'Yume Wiki · 最新版本', url: 'https://yume.wiki/index.php?oldid=1' },
      'cu-world-a': { title: 'Yume Wiki · World A', url: 'https://yume.wiki/A' },
      'cu-world-b': { title: 'Yume Wiki · World B', url: 'https://yume.wiki/B' }
    },
    catalog: {
      checked: '2027-01-01',
      sources: [{ title: 'Yume Wiki · 世界目录', url: 'https://yume.wiki/Category:Collective_Unconscious_Locations' }],
      authors: [{ id: 'wiki-a', name: 'A', roles: ['主创'], url: 'https://yume.wiki/Category:A' }],
      worlds: [
        { title: 'World A', url: 'https://yume.wiki/A', names: [], added: '0.1.0', removed: '', gaps: [],
          primary: ['wiki-a'], contributors: [],
          imageSource: { title: 'File:World A.png', url: 'https://yume.wiki/File:World_A.png', revision: 1 } },
        { title: 'World B', url: 'https://yume.wiki/B', names: [], added: '0.1.0', removed: '', gaps: [],
          primary: ['wiki-a'], contributors: [],
          imageSource: { title: 'File:World B.png', url: 'https://yume.wiki/File:World_B.png', revision: 2 } },
        { title: 'Debug Room', url: 'https://yume.wiki/Debug_Room', names: [], added: '0.1.0', removed: '', gaps: [],
          primary: [], contributors: [],
          imageSource: { title: 'File:Debug Room.png', url: 'https://yume.wiki/File:Debug_Room.png', revision: 3 } }
      ]
    },
    authors: [{
      id: 'wiki-a', name: 'A', aliases: [], sources: ['cu-world-a'], firstWorlds: ['cu-world-a'],
      firstWorldEvidence: [],
      timeline: { year: 2025, kind: 'first-world',
        source: { title: 'Yume Wiki · 集体无意识版本记录', url: 'https://yume.wiki/index.php?oldid=2' } }
    }],
    worlds: [
      { id: 'cu-world-a', name: 'World A', added: '0.1.0', addedYear: 2025, authors: ['wiki-a'],
        sources: ['cu-world-a'] },
      { id: 'cu-world-b', name: 'World B', added: '0.1.0', addedYear: 2025, authors: ['wiki-a'],
        sources: ['cu-world-b'] }
    ],
    tracks: [], passages: [], facts: [], coverageWorldIds: ['cu-world-a', 'cu-world-b'], independentCredits: true
  };
}

test('attachCollectiveThumbnails resolves imageSource files, shares thumbs and protects other assets', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'author-explorer-cu-'));
  try {
    const snapshot = collectiveFixture();
    const bytes = Buffer.from('cu-webp');
    const hash = thumbnailHash(bytes);
    const seen = [];
    await writeFile(join(directory, 'deadbeefdeadbeef.webp'), 'other dataset');
    await writeFile(join(directory, 'stale0000000000.webp'), 'stale');
    const result = await attachCollectiveThumbnails(snapshot, {
      assetsDir: directory,
      keep: ['assets/thumbs/deadbeefdeadbeef.webp'],
      collect: async files => {
        seen.push(...files);
        return new Map([['File:World A.png', {
          fileTitle: 'File:World A.png',
          src: 'https://yume.wiki/images/thumb/w/World_A.png/256px-World_A.png',
          page: 'https://yume.wiki/File:World_A.png'
        }]]);
      },
      fetchImage: async () => bytes,
      convert: async buffer => buffer,
      prune: true
    });
    assert.deepEqual(seen.sort(), ['File:Debug Room.png', 'File:World A.png', 'File:World B.png']);
    assert.deepEqual(result.gaps, [
      { title: 'World B', reason: '文件页没有可用的 256px 缩略图' },
      { title: 'Debug Room', reason: '文件页没有可用的 256px 缩略图' }
    ]);
    assert.deepEqual(result.stats, {
      worlds: 3, resolved: 1, assets: 1, downloads: 1, pruned: 1, missing: 2
    });

    const worldA = snapshot.catalog.worlds[0];
    assert.deepEqual(worldA.image, {
      src: 'assets/thumbs/' + hash + '.webp',
      page: 'https://yume.wiki/File:World_A.png',
      label: 'Yume Wiki 缩略图 · World A.png',
      credit: thumbnailCredit,
      rights: thumbnailRights,
      width: 256,
      height: 192
    });
    assert.equal(snapshot.catalog.worlds[1].image, undefined);
    assert.equal(snapshot.catalog.worlds[2].image, undefined);
    assert.equal('sources' in worldA.image, false);

    const sourceId = imageSourceId('File:World A.png');
    assert.deepEqual(snapshot.worlds[0].image, {
      ...worldA.image, sources: [sourceId]
    });
    assert.equal(snapshot.worlds[1].image, undefined);
    assert.deepEqual(snapshot.sources[sourceId], {
      title: 'Yume Wiki · File:World A.png', url: 'https://yume.wiki/File:World_A.png'
    });
    assert.equal('license' in snapshot.sources[sourceId], false);
    assert.equal(Object.keys(snapshot.sources).filter(key => key.startsWith('image-')).length, 1);
    assert.deepEqual(snapshot.snapshot.gaps, [
      '既有缺口',
      '缩略图缺失：World B（文件页没有可用的 256px 缩略图）',
      '缩略图缺失：Debug Room（文件页没有可用的 256px 缩略图）'
    ]);
    assert.equal(snapshot.snapshot.id, '0.1-test-' + snapshotDigest({
      sources: snapshot.sources, catalog: snapshot.catalog, facts: snapshot.facts, authors: snapshot.authors
    }));
    assert.equal(refreshSnapshotId(structuredClone(snapshot)).snapshot.id, snapshot.snapshot.id);

    const graph = validateGraph({ ...buildGraph(snapshot), catalog: snapshot.catalog });
    const node = graph.nodes.find(row => row.id === 'wiki-a');
    assert.equal(node.firstWorld.name, 'World A');
    assert.equal(node.firstWorld.image.page, 'https://yume.wiki/File:World_A.png');
    assert.equal(node.firstWorld.image.src, worldA.image.src);

    assert.deepEqual((await readdir(directory)).sort(), [
      hash + '.webp', 'deadbeefdeadbeef.webp'
    ].sort());
    assert.equal(existsSync(join(directory, 'stale0000000000.webp')), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

function fangameFixture() {
  const source = title => ({ title, url: 'https://yume.wiki/' + title, revision: 10 });
  return {
    checked: '2027-01-01', source: 'https://yume.wiki/Category:Fangames', largeAbove: 15,
    authors: [{ id: 'fangame:a', name: 'A', aliases: [] }],
    works: [
      { id: 1, title: 'Alpha', source: source('Alpha'), date: '2020-1-1', protagonist: 'P', creator: 'A',
        authors: ['fangame:a'], status: 'eligible', sources: [],
        image: { title: 'File:Alpha.png', pageid: 11,
          url: 'https://yume.wiki/images/a/Alpha.png',
          thumb: 'https://yume.wiki/images/thumb/a/Alpha.png/256px-Alpha.png',
          page: 'https://yume.wiki/File:Alpha.png', metadata: { width: 640 }, revision: 101,
          templates: ['Infobox file'] } },
      { id: 2, title: 'Beta', source: source('Beta'), date: '2021-1-1', protagonist: 'P', creator: 'A',
        authors: ['fangame:a'], status: 'eligible', sources: [],
        image: { title: 'File:Beta.png', pageid: 12,
          url: 'https://yume.wiki/images/b/Beta.png',
          page: 'https://yume.wiki/File:Beta.png', metadata: {}, revision: 102,
          templates: ['Infobox file', 'CC-BY-SA'],
          licenseNote: 'https://creativecommons.org/licenses/by-sa/3.0/' } },
      { id: 3, title: 'End', source: source('End'), date: '2022-1-1', protagonist: 'P', creator: 'A',
        authors: ['fangame:a'], status: 'eligible', sources: [] }
    ],
    references: [], unresolved: []
  };
}

test('attachFangameThumbnails caches title images, preserves metadata and records file-page licences', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'author-explorer-fan-'));
  try {
    const fan = fangameFixture();
    const alphaBytes = Buffer.from('alpha-webp');
    const betaBytes = Buffer.from('beta-webp');
    const alphaHash = thumbnailHash(alphaBytes);
    const betaHash = thumbnailHash(betaBytes);
    const fetched = [];
    const fetchImage = async url => {
      fetched.push(url);
      if (url.includes('Beta')) return betaBytes;
      if (url.includes('Alpha')) return alphaBytes;
      throw new Error('unexpected URL ' + url);
    };
    await writeFile(join(directory, 'stale0000000000.webp'), 'stale');
    const result = await attachFangameThumbnails(fan, {
      assetsDir: directory, fetchImage, convert: async buffer => buffer, prune: true
    });
    assert.deepEqual(fetched.sort(), [
      'https://yume.wiki/images/b/Beta.png',
      'https://yume.wiki/images/thumb/a/Alpha.png/256px-Alpha.png'
    ].sort());
    assert.deepEqual(result.stats, {
      works: 3, withImage: 2, cached: 2, withoutImage: 1,
      attached: 2, assets: 2, downloads: 2, pruned: 1, missing: 0
    });
    assert.deepEqual(result.failures, []);
    const alpha = fan.works[0].image;
    assert.equal(alpha.src, 'assets/fangames/' + alphaHash + '.webp');
    assert.equal(alpha.label, thumbnailLabel('File:Alpha.png'));
    assert.equal(alpha.credit, thumbnailCredit);
    assert.equal(alpha.rights, thumbnailRights);
    assert.equal(alpha.title, 'File:Alpha.png');
    assert.equal(alpha.pageid, 11);
    assert.equal(alpha.revision, 101);
    assert.deepEqual(alpha.templates, ['Infobox file']);
    assert.deepEqual(alpha.metadata, { width: 640 });
    assert.equal(alpha.thumb, 'https://yume.wiki/images/thumb/a/Alpha.png/256px-Alpha.png');
    const beta = fan.works[1].image;
    assert.equal(beta.src, 'assets/fangames/' + betaHash + '.webp');
    assert.equal(beta.label, thumbnailLabel('File:Beta.png'));
    assert.equal(beta.credit, thumbnailCredit);
    assert.match(beta.rights, /CC BY-SA 3\.0/);
    assert.ok(beta.rights.includes('https://creativecommons.org/licenses/by-sa/3.0/'));
    assert.doesNotMatch(beta.rights, /BY-NC-SA/);
    assert.equal(beta.licenseNote, 'https://creativecommons.org/licenses/by-sa/3.0/');
    assert.equal(beta.revision, 102);
    assert.deepEqual(beta.templates, ['Infobox file', 'CC-BY-SA']);
    assert.equal(fan.works[2].image, undefined);
    assert.deepEqual((await readdir(directory)).sort(), [alphaHash + '.webp', betaHash + '.webp'].sort());
    validateFangames(fan);

    const stable = structuredClone(fan);
    const second = await attachFangameThumbnails(fan, {
      assetsDir: directory, fetchImage, convert: async buffer => buffer, prune: true
    });
    assert.equal(second.stats.pruned, 0);
    assert.deepEqual(fan, stable);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('attachFangameThumbnails clears stale derived fields and reports download failures', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'author-explorer-fan-fail-'));
  try {
    const fan = fangameFixture();
    const bytes = Buffer.from('alpha-webp');
    await writeFile(join(directory, 'stale0000000000.webp'), 'stale');
    const result = await attachFangameThumbnails(fan, {
      assetsDir: directory,
      fetchImage: async url => {
        if (url.includes('Beta')) throw new Error('HTTP 403');
        return bytes;
      },
      convert: async buffer => buffer
    });
    assert.deepEqual(result.failures, [{ title: 'Beta', reason: '下载失败：HTTP 403' }]);
    assert.equal(result.stats.attached, 1);
    assert.equal(result.stats.missing, 1);
    assert.equal(result.stats.withImage, 2);
    assert.equal(result.stats.cached, 1);
    assert.equal(result.stats.withoutImage, 1);
    assert.equal(fan.works[0].image.src, 'assets/fangames/' + thumbnailHash(bytes) + '.webp');
    const beta = fan.works[1].image;
    assert.equal(beta.src, undefined);
    assert.equal(beta.credit, undefined);
    assert.equal(beta.rights, undefined);
    assert.equal(beta.label, undefined);
    assert.equal(beta.title, 'File:Beta.png');
    assert.equal(beta.revision, 102);
    assert.equal(beta.licenseNote, 'https://creativecommons.org/licenses/by-sa/3.0/');
    validateFangames(fan);
    assert.equal(existsSync(join(directory, 'stale0000000000.webp')), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
