import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { worldVersionStatus } from '../src/catalog.js';

test('catalogue distinguishes added versions, removals and temporary gaps', () => {
  const world = { added: '0.120f patch 5', removed: '0.126', gaps: ['0.124a-0.124i'] };
  assert.equal(worldVersionStatus(world, '0.120f patch 4'), 'absent');
  assert.equal(worldVersionStatus(world, '0.120f patch 5'), 'present');
  assert.equal(worldVersionStatus(world, '0.124g'), 'absent');
  assert.equal(worldVersionStatus(world, '0.124i'), 'present');
  assert.equal(worldVersionStatus(world, '0.126'), 'absent');
  assert.equal(worldVersionStatus({ ...world, added: '' }, '0.124i'), 'unknown');
});

test('catalogue covers the full cross-checked upstream listing, with consistent author references', () => {
  const catalog = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url), 'utf8'));
  assert.ok(catalog.worlds.length >= catalog.explorerWorlds);
  assert.ok(catalog.explorerWorlds > 1500);
  assert.ok(catalog.authors.length > 150);
  const authors = new Set(catalog.authors.map(author => author.id));
  const urls = new Set(catalog.worlds.map(world => world.url));
  assert.equal(authors.size, catalog.authors.length);
  assert.equal(urls.size, catalog.worlds.length);
  assert.ok(catalog.worlds.every(world => [...world.primary, ...world.contributors].every(id => authors.has(id))));
  assert.ok(catalog.worlds.some(world => worldVersionStatus(world, '0.124i') === 'absent'));
});
