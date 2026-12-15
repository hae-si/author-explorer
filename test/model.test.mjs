import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGraph } from '../scripts/model.mjs';
import { wikiAuthorKey } from '../scripts/wiki-author-identity.mjs';
import { appendReviewedProxyFacts } from '../scripts/wiki-proxy.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('../data/pilot.json', import.meta.url), 'utf8'));
const getEdge = (graph, key) => graph.links.find(edge => edge.id === key);
const fact = (data, id) => data.facts.find(row => row.id === id);

test('pilot resolves three directional relationship types and separates pending attribution', () => {
  const graph = buildGraph(fixture());
  assert.equal(graph.manifest.worlds, 30);
  assert.deepEqual(Object.fromEntries(Object.entries(graph.manifest.counts)
    .map(([type, counts]) => [type, counts.verified])), { music: 10, contribution: 13, proxy: 6 });
  assert.equal(graph.pending.length, 1);
  assert.equal(graph.pending[0].id, 'contrib-cipher-entry');
  for (const id of ['contribution:nabisae:20', 'music:nabisae:y24u', 'proxy:octave:towihanu']) {
    assert.equal(getEdge(graph, id).weight, 1);
  }
  assert.equal(getEdge(graph, 'music:towihanu:octave').weight, 1);
  assert.equal(getEdge(graph, 'proxy:nabisae:delta-judgment').weight, 3);
  assert.equal(getEdge(graph, 'proxy:horatsuki:spiritbackup').weight, 2);
  assert.equal(getEdge(graph, 'music:acceleratingwind:dollxtc').weight, 1);
  const connection = getEdge(graph, 'contribution:acceleratingwind:nabisae');
  assert.equal(graph.evidence[connection.evidence[0]].destination, 'Tarnished Chocolate World');
  for (const edge of graph.links) {
    assert.equal(edge.weight, edge.evidence.length);
    for (const id of edge.evidence) assert.ok(graph.evidence[id].sources.length > 0);
  }
  const credit = getEdge(graph, 'contribution:nabisae:vanegi').evidence[0];
  assert.equal(graph.evidence[credit].subtype, 'unspecified');
  assert.equal(graph.nodes.find(node => node.id === 'nabisae').firstWorld.jointDebuts.length, 3);
  assert.equal(graph.nodes.find(node => node.id === 'y24u').firstWorld, undefined);
});

test('correction to a connection replaces the world-level credit and deduplicates observations', () => {
  const data = fixture();
  const connection = fact(data, 'contrib-cipher-entry');
  connection.status = 'verified';
  data.facts.push({ ...connection, id: 'additional-source', version: '0.121d',
    observations: ['The portal graphic was changed.'] });
  const graph = buildGraph(data);
  const link = getEdge(graph, 'contribution:nabisae:vanegi');
  assert.equal(link.weight, 1);
  assert.equal(graph.evidence[link.evidence[0]].subtype, 'connection');
  assert.equal(graph.evidence[link.evidence[0]].observations.length, 2);
  assert.equal(getEdge(graph, 'contribution:vanegi:nabisae'), undefined);
});

test('joint attribution projects separately without inflating totals; self-links stay hidden', () => {
  const data = fixture();
  data.worlds.find(world => world.id === 'amoeba-woods').authors.push('octave', 'y24u');
  const graph = buildGraph(data);
  assert.equal(getEdge(graph, 'music:nabisae:y24u').weight, 1);
  assert.equal(getEdge(graph, 'music:octave:y24u').weight, 1);
  assert.equal(getEdge(graph, 'music:y24u:y24u'), undefined);
  assert.equal(graph.manifest.counts.music.verified, buildGraph(fixture()).manifest.counts.music.verified);
});

test('current Wiki credit remains a contribution even when a proxy record exists', () => {
  const data = fixture();
  data.independentCredits = true;
  const proxy = fact(data, 'proxy-astral');
  data.facts.push({
    ...proxy, id: 'astral-wiki-credit', type: 'contribution', subtype: 'unspecified'
  });
  const graph = buildGraph(data);
  assert.equal(getEdge(graph, 'contribution:octave:towihanu').weight, 1);
  assert.equal(getEdge(graph, 'proxy:octave:towihanu').weight, 1);
});

test('verified Wiki redirects share one searchable author without cross-author self credits', () => {
  const data = JSON.parse(readFileSync(new URL('../data/current.json', import.meta.url), 'utf8'));
  const graph = buildGraph(data);
  for (const [canonical, alias] of [
    ['delta_judgment', 'Delta judgment'],
    ['Trombone_Renegade', 'Trombone Renegade']
  ]) {
    assert.equal(wikiAuthorKey(alias), wikiAuthorKey(canonical));
    const nodes = graph.nodes.filter(node => wikiAuthorKey(node.name) === wikiAuthorKey(canonical));
    assert.equal(nodes.length, 1);
    assert.equal(nodes[0].name, canonical);
    assert.ok(nodes[0].aliases.includes(alias));
    assert.equal(data.catalog.authors.filter(author => wikiAuthorKey(author.name) === wikiAuthorKey(canonical)).length, 1);
  }
  assert.notEqual(wikiAuthorKey('Literal_Name'), wikiAuthorKey('Literal Name'));
  const trombone = graph.nodes.find(node => node.name === 'Trombone_Renegade');
  assert.ok(!graph.links.some(link => link.type === 'music' && link.from === trombone.id && link.to === trombone.id));
  const hometown = data.worlds.find(world => world.name === 'Green Apple Sea');
  const tracks = new Map(data.tracks.map(track => [track.id, track]));
  assert.ok(!data.facts.some(row => row.world === hometown.id && row.type === 'music' &&
    tracks.get(row.track).authors.every(author => author === trombone.id)));
});

test('reviewed proxy records retain per-world evidence and survive snapshot refresh', () => {
  const data = JSON.parse(readFileSync(new URL('../data/current.json', import.meta.url), 'utf8'));
  const review = JSON.parse(readFileSync(new URL('../data/reviewed-proxies.json', import.meta.url), 'utf8'));
  const original = data.facts.filter(row => row.id.startsWith('reviewed-proxy:'));
  assert.ok(original.length >= 7);
  const graph = buildGraph(data);
  const ids = new Map(graph.nodes.map(node => [node.name, node.id]));
  const openbreeze = getEdge(graph, `proxy:${ids.get('Nakatsu')}:${ids.get('Openbreeze')}`);
  assert.deepEqual(new Set(openbreeze.evidence.map(id => graph.evidence[id].world.name)),
    new Set(['Abandoned Joes', 'Black Dust Desert', 'Abstract Corrosions', 'Wishing Stones']));

  const facts = data.facts.filter(row => !row.id.startsWith('reviewed-proxy:'));
  const inputs = {
    version: data.snapshot.version, sources: { ...data.sources }, authors: data.authors, worlds: data.worlds,
    activeIds: new Set(data.coverageWorldIds), facts
  };
  appendReviewedProxyFacts(inputs, review);
  appendReviewedProxyFacts(inputs, review);
  assert.deepEqual(facts.filter(row => row.id.startsWith('reviewed-proxy:')), original);
  const historicalFacts = [];
  appendReviewedProxyFacts({ ...inputs, version: '0.121d', facts: historicalFacts }, review);
  assert.deepEqual(historicalFacts, []);
  const inactiveFacts = [];
  appendReviewedProxyFacts({ ...inputs, activeIds: new Set(), facts: inactiveFacts }, review);
  assert.deepEqual(inactiveFacts, []);
});

test('build is deterministic and rejects invalid references', () => {
  const data = fixture();
  assert.deepEqual(buildGraph(data), buildGraph(structuredClone(data)));
  data.facts[0].track = 'unknown';
  assert.throws(() => buildGraph(data), /Unknown track/);
});
