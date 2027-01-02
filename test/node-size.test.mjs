import test from 'node:test';
import assert from 'node:assert/strict';
import { nodeMetrics, nodeScales } from '../src/node-size.js';
import { createCommunityLayout } from '../src/community-layout.js';

test('PageRank counts directed links, including both directions of a shared edge', () => {
  const nodes = ['a', 'b', 'c', 'd'].map(id => ({ id }));
  const links = [{ from: 'a', to: 'b', weight: 99 }, { from: 'b', to: 'c', bidirectional: true }];
  const metrics = nodeMetrics(nodes, links);
  assert.deepEqual([...metrics.values()].map(m => m.edges), [1, 2, 1, 0]);
  const ranks = [...metrics.values()].map(m => m.pagerank);
  assert.ok(Math.abs(ranks.reduce((a, b) => a + b) - 1) < 1e-8);
  assert.ok(ranks[1] > ranks[2] && ranks[2] > ranks[0]);
  assert.equal(ranks[0], ranks[3]);
  assert.deepEqual(metrics, nodeMetrics(nodes, [{ ...links[0], weight: 1 }, links[1]]));
  assert.ok([...nodeScales(metrics, 'uniform').values()].every(value => value === 1));
});

test('work counts use current primary credits and include all credited games', () => {
  const nodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const worlds = [{ inSnapshot: 'present', primary: ['a', 'a', 'b'], contributors: ['c'] },
    { inSnapshot: 'absent', primary: ['c'] }, { inSnapshot: 'unknown', primary: ['b'] }];
  const metrics = nodeMetrics(nodes, [], worlds);
  assert.deepEqual([...metrics.values()].map(m => m.works), [1, 1, 0]);
  assert.equal(nodeMetrics([{ id: 'a', works: [{ status: 'large' }, { status: 'eligible' }] }], []).get('a').works, 2);
  const scales = nodeScales(metrics, 'works');
  assert.equal(scales.get('a'), 3.2);
  assert.equal(scales.get('c'), 0.8);
  assert.equal(scales.get('a'), scales.get('b'));
  const layout = createCommunityLayout(nodes.map(node => ({ ...node, sizeScale: scales.get(node.id) })),
    [], { nodeWidth: 47, nodeHeight: 34 });
  assert.ok(layout.collisionRadius(nodes[0]) > layout.collisionRadius(nodes[2]));
});
