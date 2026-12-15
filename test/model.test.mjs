import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGraph } from '../scripts/model.mjs';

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

test('build is deterministic and rejects invalid references', () => {
  const data = fixture();
  assert.deepEqual(buildGraph(data), buildGraph(structuredClone(data)));
  data.facts[0].track = 'unknown';
  assert.throws(() => buildGraph(data), /Unknown track/);
});
