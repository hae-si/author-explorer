import assert from 'node:assert/strict';
import test from 'node:test';
import { forceManyBody, forceSimulation } from 'd3-force-3d';
import { aggregateAuthorPairs, createCommunityLayout, overviewEdgeStyles, relationshipCurvature } from '../src/community-layout.js';
import { createYearLayout } from '../src/year-layout.js';

const nodeSize = { nodeWidth: 47, nodeHeight: 34 };
const authors = ids => Array.from(ids, id => ({ id }));

function relation(id, from, to, weight, type = 'music') {
  return { id, from, to, type, weight, evidence: Array.from({ length: weight }, (_, i) => id + '-' + i) };
}

test('aggregates typed and reverse edges in one undirected spring with logarithmic weight', () => {
  const links = [
    relation('music-out', 'a', 'b', 5), relation('music-in', 'b', 'a', 3),
    relation('contribution', 'b', 'a', 2, 'contribution'), relation('proxy', 'a', 'b', 1, 'proxy'),
    relation('interaction', 'a', 'b', 2, 'interaction'),
    relation('other', 'c', 'd', 2)
  ];
  const original = structuredClone(links);
  const { pairs, pairByLink } = aggregateAuthorPairs(links);
  assert.equal(pairs.length, 2);
  assert.deepEqual(pairs.map(({ source, target, weight }) => [source, target, weight]), [['a', 'b', 13], ['c', 'd', 2]]);
  assert.equal(pairByLink.get('music-in'), pairByLink.get('proxy'));
  assert.equal(pairs[0].normalized, 1);
  assert.equal(pairs[1].normalized, Math.log1p(2) / Math.log1p(13));

  const nodes = authors('abcd').map((node, index) => ({ ...node, x: (index % 2) * 300, y: Math.floor(index / 2) * 500 }));
  const layout = createCommunityLayout(nodes, links, nodeSize);
  assert.equal(layout.springs.length, 2);
  assert.ok(layout.springs[0].strength > layout.springs[1].strength);
  assert.ok(layout.springs[0].distance < layout.springs[1].distance);
  const simulation = forceSimulation(nodes).stop().force('pairs', layout.createSpringForce()).tick();
  assert.ok(nodes[0].vx > nodes[2].vx && nodes[2].vx > 0);
  const isolated = { id: 'directory-author', x: 0, y: 0 };
  simulation.nodes([isolated]).tick();
  assert.equal(isolated.vx, 0);
  const replacement = nodes.map(node => ({ ...node, vx: 0, vy: 0 }));
  simulation.nodes(replacement).tick();
  assert.ok(replacement[0].vx > 0);
  assert.deepEqual(links, original);
});

test('all four relationship types fit in distinct curve lanes in both directions', () => {
  const links = ['music', 'contribution', 'proxy', 'interaction'].flatMap(type => [
    relation(type + '-out', 'a', 'b', 1, type), relation(type + '-in', 'b', 'a', 1, type)
  ]);
  const { pairs: [pair] } = aggregateAuthorPairs(links);
  const lanes = links.map(link => relationshipCurvature(link, pair) * (link.from === 'a' ? 1 : -1));
  assert.equal(new Set(lanes).size, 8);
  assert.ok(lanes.every(curve => Math.abs(curve) <= 0.7 + Number.EPSILON));
});

test('weighted modularity groups dense author sets, separates their positions and handles isolates', () => {
  const nodes = authors('abcdefg');
  const links = [
    relation('ab', 'a', 'b', 21), relation('ac', 'a', 'c', 20), relation('bc', 'b', 'c', 19),
    relation('de', 'd', 'e', 21), relation('df', 'd', 'f', 20), relation('ef', 'e', 'f', 19),
    relation('bridge', 'c', 'd', 1)
  ];
  const layout = createCommunityLayout(nodes, links, nodeSize);
  const groups = layout.communities;
  assert.deepEqual(groups.map(c => c.members), [['a', 'b', 'c'], ['d', 'e', 'f'], ['g']]);
  assert.deepEqual(groups, createCommunityLayout([...nodes].reverse(), [...links].reverse(), nodeSize).communities);
  assert.equal(createCommunityLayout([], [], nodeSize).communities.length, 0);
  for (const [index, group] of groups.entries()) {
    for (const other of groups.slice(index + 1)) {
      assert.ok(Math.hypot(group.x - other.x, group.y - other.y) - group.radius - other.radius >= 105 - 1e-9);
    }
  }

  for (const node of nodes) {
    const { x, y } = layout.authors.get(node.id);
    Object.assign(node, { x, y });
  }
  forceSimulation(nodes).stop()
    .force('charge', forceManyBody().strength(layout.charge).distanceMax(500))
    .force('spring', layout.createSpringForce())
    .force('collide', layout.createCollisionForce())
    .force('placement', layout.createPlacementForce({ isYear: () => false })).tick(200);
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  assert.ok(distance(nodes[0], nodes[1]) < distance(nodes[2], nodes[3]));
  assert.ok(distance(nodes[3], nodes[4]) < distance(nodes[2], nodes[3]));
});

test('degree-aware charge and forceCollide make room for a hub and its coincident neighbors', () => {
  const nodes = authors('abcdef').map(node => ({ ...node, x: 0, y: 0 }));
  const links = nodes.slice(1).map(node => relation(node.id, 'a', node.id, 1));
  const layout = createCommunityLayout(nodes, links, nodeSize);
  assert.ok(layout.charge(nodes[0]) < layout.charge(nodes[1]));
  assert.ok(layout.collisionRadius(nodes[0]) > layout.collisionRadius(nodes[1]));
  forceSimulation(nodes).stop().force('collide', layout.createCollisionForce()).tick(100);
  for (const [index, node] of nodes.entries()) {
    for (const other of nodes.slice(index + 1)) {
      assert.ok(Math.abs(node.x - other.x) >= nodeSize.nodeWidth || Math.abs(node.y - other.y) >= nodeSize.nodeHeight);
    }
  }
});

test('year placement keeps known and unknown authors within their timeline bands', () => {
  const nodes = [
    { id: 'a', timeline: { year: 2009 } }, { id: 'b', timeline: { year: 2021 } }, { id: 'c' },
    { id: 'd', timeline: { year: 2021 } }, { id: 'e', timeline: { year: 2021 } }
  ];
  const yearLayout = createYearLayout(nodes);
  for (const node of nodes) Object.assign(node, { x: 0, y: yearLayout.target(node) });
  nodes[1].fx = 0;
  const layout = createCommunityLayout(nodes, [
    relation('ab', 'a', 'b', 10), relation('bc', 'b', 'c', 4),
    relation('bd', 'b', 'd', 30), relation('be', 'b', 'e', 20)
  ], nodeSize);
  const simulation = forceSimulation(nodes).stop()
    .force('spring', layout.createSpringForce())
    .force('collide', layout.createCollisionForce())
    .force('placement', layout.createPlacementForce({ isYear: () => true, yearLayout }));
  for (let tick = 0; tick < 200; tick++) {
    simulation.tick();
    for (const node of nodes) assert.equal(node.y, yearLayout.limit(node, node.y));
  }
  assert.equal(nodes[1].x, 0);
  for (const [index, node] of nodes.entries()) {
    for (const other of nodes.slice(index + 1)) {
      assert.ok(Math.abs(node.x - other.x) >= nodeSize.nodeWidth || Math.abs(node.y - other.y) >= nodeSize.nodeHeight);
    }
  }
});

test('overview keeps strong pairs and each author’s strongest eligible pair, restoring weak edges in full and focused views', () => {
  const links = [
    relation('ab', 'a', 'b', 37), relation('ba', 'b', 'a', 3, 'contribution'),
    relation('bc', 'b', 'c', 10), relation('ac', 'a', 'c', 1, 'proxy'), relation('cd', 'c', 'd', 1)
  ];
  const { pairByLink } = aggregateAuthorPairs(links);
  assert.deepEqual([...overviewEdgeStyles(links, pairByLink).keys()], ['ab', 'ba', 'bc', 'cd']);
  assert.equal(overviewEdgeStyles(links, pairByLink, { showAll: true }).get('ac'), 'weak');
  const focused = links.filter(link => link.from === 'c' || link.to === 'c');
  assert.deepEqual([...overviewEdgeStyles(focused, pairByLink, { focused: true })],
    [['bc', 'strong'], ['ac', 'strong'], ['cd', 'strong']]);
  const proxies = links.filter(link => link.type === 'proxy');
  assert.deepEqual([...overviewEdgeStyles(proxies, pairByLink)], [['ac', 'strong']]);
});
