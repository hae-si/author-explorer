import assert from 'node:assert/strict';
import test from 'node:test';
import snapshot from '../data/unconscious.json' with { type: 'json' };
import fan from '../data/fangames.json' with { type: 'json' };
import { buildGraph } from '../scripts/model.mjs';
import { refreshSnapshotId, snapshotDigest } from '../scripts/wiki-thumbnails.mjs';
import { compareVersions, worldVersionStatus } from '../src/catalog.js';
import { validateGraph } from '../src/graph-format.js';

const graph = validateGraph({ ...buildGraph(snapshot), catalog: snapshot.catalog });
const worlds = new Map(snapshot.catalog.worlds.map(world => [world.title, world]));

test('Collective Unconscious uses its release history and current world scope', () => {
  assert.equal(compareVersions('0.4.11', '0.4.6'), 1);
  assert.equal(worldVersionStatus(worlds.get('Body Bog'), '0.2.0'), 'absent');
  assert.equal(worldVersionStatus(worlds.get('Body Bog'), graph.manifest.version), 'present');
  assert.equal(worldVersionStatus(worlds.get('Hallowed Pools'), graph.manifest.version), 'absent');
  assert.ok(snapshot.sources.release.revision && snapshot.sources.history.revision);
  const current = [...worlds.values()].filter(w => worldVersionStatus(w, graph.manifest.version) === 'present');
  assert.deepEqual(current.filter(w => !w.primary.length).map(w => w.title), ['Debug Room']);
  assert.equal(graph.manifest.worlds, current.length - 1);
  assert.ok(graph.nodes.every(node => !node.timeline || node.timeline.source.revision));
  const roster = fan.works.find(w => w.title === 'Collective Unconscious');
  assert.ok([...worlds.values()].every(w => w.primary.every(id => roster.authors.includes(id))));
  assert.ok(graph.nodes.find(a => a.name === 'BWF5').aliases.includes('Maylily'));
});

test('each contribution and song is attributed once to the right pair with a source revision', () => {
  const records = new Set();
  const tracks = new Map(snapshot.tracks.map(track => [track.id, track]));
  const facts = new Map(snapshot.facts.map(fact => [fact.id, fact]));
  assert.deepEqual(new Set(graph.links.map(link => link.type)), new Set(['music', 'contribution']));
  for (const link of graph.links) {
    for (const id of link.evidence) {
      const record = graph.evidence[id];
      const world = worlds.get(record.world.name);
      assert.equal(worldVersionStatus(world, graph.manifest.version), 'present');
      assert.ok(record.sources.some(s => s.revision === world.revision && s.url === world.url));
      const key = JSON.stringify([link.type, link.from, link.to, world.title, record.track]);
      assert.ok(!records.has(key));
      records.add(key);
      if (link.type === 'contribution') {
        assert.ok(world.contributors.includes(link.from) && world.primary.includes(link.to));
      } else {
        const song = tracks.get(facts.get(id.replace(/^music:/, 'bgm:')).track);
        assert.ok(world.primary.includes(link.from) && song.authors.includes(link.to));
      }
    }
  }
  for (const world of worlds.values()) {
    if (worldVersionStatus(world, graph.manifest.version) !== 'present') continue;
    for (const from of world.contributors) {
      for (const to of world.primary) {
        if (from !== to) assert.ok(records.has(JSON.stringify(['contribution', from, to, world.title, null])));
      }
    }
  }
});

test('Collective Unconscious catalogue and graph worlds carry cached file-page thumbnails', () => {
  const assetPattern = /^assets\/thumbs\/([0-9a-f]{16})\.webp$/;
  const nonEmpty = value => typeof value === 'string' && value.trim().length > 0;
  const imageOf = (image, label) => {
    assert.ok(image, 'missing thumbnail: ' + label);
    const match = assetPattern.exec(image.src);
    assert.ok(match, 'remote or invalid src for ' + label + ': ' + image.src);
    assert.match(image.page, /^https:\/\/yume\.wiki\/File:/, label);
    assert.ok(nonEmpty(image.label) && nonEmpty(image.credit) && nonEmpty(image.rights), label);
    assert.equal(image.width, 256, label);
    assert.equal(image.height, 192, label);
    return match[1];
  };

  const referenced = new Set();
  assert.equal(snapshot.catalog.worlds.length, 405);
  for (const world of snapshot.catalog.worlds) {
    const image = world.image;
    referenced.add(imageOf(image, 'catalogue ' + world.title));
    assert.equal(image.page, world.imageSource.url, world.title);
    assert.match(image.label, /^Yume Wiki 缩略图 · /, world.title);
    assert.equal('sources' in image, false, world.title);
  }

  assert.equal(snapshot.worlds.length, 404);
  const sourceIds = new Set(Object.keys(snapshot.sources));
  const catalogByTitle = new Map(snapshot.catalog.worlds.map(world => [world.title, world]));
  const imageSources = Object.keys(snapshot.sources).filter(id => id.startsWith('image-'));
  assert.equal(imageSources.length, 404);
  assert.equal(new Set(imageSources.map(id => snapshot.sources[id].url)).size, imageSources.length);
  for (const world of snapshot.worlds) {
    const image = world.image;
    referenced.add(imageOf(image, 'world ' + world.name));
    assert.ok(Array.isArray(image.sources) && image.sources.length === 1, world.name);
    assert.match(image.sources[0], /^image-/, world.name);
    assert.ok(sourceIds.has(image.sources[0]), world.name);
    const source = snapshot.sources[image.sources[0]];
    assert.equal(source.title, 'Yume Wiki · ' + catalogByTitle.get(world.name).imageSource.title, world.name);
    assert.equal(source.url, image.page, world.name);
    assert.equal('license' in source, false, world.name);
  }
  assert.deepEqual(snapshot.snapshot.gaps.filter(gap => gap.startsWith('缩略图缺失：')), []);
  assert.equal(refreshSnapshotId(structuredClone(snapshot)).snapshot.id, snapshot.snapshot.id);
  assert.equal(snapshot.snapshot.id, '0.4.11-' + snapshotDigest({
    sources: snapshot.sources, catalog: snapshot.catalog, facts: snapshot.facts, authors: snapshot.authors
  }));

  // All 85 authors with a first world show that world's picture; the picture is never borrowed
  // from another world, and authors without a first world keep their placeholder.
  const withFirst = graph.nodes.filter(node => node.firstWorld);
  assert.equal(withFirst.length, 85);
  assert.ok(withFirst.every(node => node.firstWorld.image));
  const pageWorld = new Map(snapshot.worlds.map(world => [world.image.page, world.name]));
  for (const node of withFirst) {
    assert.equal(pageWorld.get(node.firstWorld.image.page), node.firstWorld.name, node.id);
    const author = snapshot.authors.find(row => row.id === node.id);
    assert.ok(author.firstWorlds.includes(node.firstWorld.id), node.id);
  }
  const withoutFirst = graph.nodes.filter(node => !node.firstWorld);
  assert.ok(withoutFirst.length > 0);
  assert.ok(withoutFirst.every(node => node.firstWorld === undefined && node.image === undefined));
});
