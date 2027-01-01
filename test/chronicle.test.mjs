import assert from 'node:assert/strict';
import test from 'node:test';
import { buildChronicle, filterChronicleLinks } from '../src/chronicle.js';
import { createCommunityLayout } from '../src/community-layout.js';

test('type and year filters rebuild author-pair weights from matching evidence only', () => {
  const links = [
    { id: 'proxy', type: 'proxy', from: 'a', to: 'b', evidence: ['old', 'new'], weight: 2 },
    { id: 'interaction', type: 'interaction', from: 'b', to: 'a', evidence: ['meeting'], weight: 1 },
    { id: 'music', type: 'music', from: 'a', to: 'b', evidence: ['undated'], weight: 1 }
  ];
  const chronicle = { links, yearsByEvidence: new Map([
    ['old', new Set(['2020'])], ['new', new Set(['2024'])], ['meeting', new Set(['2024'])]
  ]) };
  const types = new Set(['proxy', 'interaction', 'music']);
  const forYear = filterChronicleLinks(chronicle, types, '2024');
  assert.deepEqual(forYear.map(link => link.evidence), [['new'], ['meeting']]);
  const nodes = [{ id: 'a' }, { id: 'b' }];
  const size = { nodeWidth: 47, nodeHeight: 34 };
  const layout = createCommunityLayout(nodes, forYear, size);
  assert.equal(layout.springs.length, 1);
  assert.equal(layout.pairByLink.get('proxy').weight, 2);
  types.delete('interaction');
  const filtered = createCommunityLayout(nodes, filterChronicleLinks(chronicle, types, '2024'), size);
  assert.equal(filtered.pairByLink.get('proxy').weight, 1);
  assert.equal(filtered.pairByLink.has('interaction'), false);
  assert.deepEqual(filterChronicleLinks(chronicle, types, 'known').map(link => link.id), ['proxy']);
  assert.equal(links[0].weight, 2);
});

test('proxy evidence merges only by ordered pair and retains source records and dates', () => {
  const evidence = { first: { type: 'proxy', observations: [{ version: '0.129b' }] },
    second: { type: 'proxy', observations: [{ version: '0.129b' }] }, meeting: {}, reply: {} };
  const links = [
    { id: 'one', type: 'proxy', from: 'a', to: 'b', evidence: ['first', 'second'], weight: 2 },
    { id: 'two', type: 'interaction', from: 'a', to: 'b', evidence: ['meeting'], weight: 1 },
    { id: 'three', type: 'interaction', from: 'b', to: 'a', evidence: ['reply'], weight: 1 }
  ];
  const result = buildChronicle({ links, evidence, nodes: [{ id: 'a' }, { id: 'b' }] });
  assert.equal(result.links.length, 2);
  assert.ok(result.links.every(link => link.type === 'interaction'));
  assert.deepEqual(result.links.find(link => link.from === 'a').evidence, ['meeting', 'first', 'second']);
  assert.equal(result.links.find(link => link.from === 'a').weight, 3);
  assert.deepEqual(filterChronicleLinks(result, new Set(['interaction']), '2026')[0].evidence, ['first', 'second']);
  assert.equal(result.evidence.first, evidence.first);
  assert.deepEqual(links[0].evidence, ['first', 'second']);
});

test('a dated G3 edit stays in the timeline and leaves existing world contribution undated', () => {
  const from = 'wiki-b25laXJva2FtYXJh';
  const to = 'wiki-NzEw';
  const fact = { world: { name: 'Yellow Geometries' } };
  const link = { id: 'existing', type: 'contribution', from, to, evidence: ['world'], weight: 1 };
  const chronicle = buildChronicle({
    nodes: [{ id: from }, { id: to }], links: [link], evidence: { world: fact }
  });
  const contribution = new Set(['contribution']);
  assert.deepEqual(filterChronicleLinks(chronicle, contribution, 'all'), [link]);
  assert.deepEqual(filterChronicleLinks(chronicle, contribution, '2026'), []);
  assert.deepEqual(filterChronicleLinks(chronicle, contribution, 'known'), []);
  assert.ok(chronicle.events.some(event => event.date === '2026-05-24' && event.title.includes('MAP0364')));
  assert.equal(filterChronicleLinks(chronicle, new Set(['interaction']), '2026').length, 0);
  assert.equal(chronicle.evidence.world, fact);
});
