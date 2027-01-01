import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import sharp from 'sharp';
import snapshot from '../data/fangames.json' with { type: 'json' };
import { projectFangames, projectWorks } from '../src/fangame-model.js';
import { buildFangameViews, validateFangames } from '../src/fangame-view.js';
import { aggregateAuthorPairs, connectedNodes } from '../src/community-layout.js';
import { thumbnailCredit, thumbnailLabel, thumbnailRights } from '../scripts/wiki-thumbnails.mjs';

test('the complete catalogue has traceable, unique works and reference pairs', () => {
  const ids = new Set(snapshot.works.map(w => w.id));
  assert.equal(ids.size, snapshot.works.length);
  assert.equal(snapshot.largeAbove, 15);
  const authors = new Set(snapshot.authors.map(a => a.id));
  assert.equal(authors.size, snapshot.authors.length);
  for (const work of snapshot.works) {
    assert.ok(work.source.revision && work.creator && work.protagonist);
    assert.ok(work.authors.every(id => authors.has(id)));
    assert.equal(work.authors.length, new Set(work.authors).size);
    assert.equal(work.status === 'large', work.authors.length > 15);
  }
  const pairs = new Set();
  for (const ref of snapshot.references) {
    assert.ok(ids.has(ref.from) && ids.has(ref.to) && ref.from !== ref.to);
    assert.ok(ref.observations.length && ref.observations.every(o => o.source.revision && o.source.line));
    pairs.add(JSON.stringify([ref.from, ref.to]));
  }
  assert.equal(pairs.size, snapshot.references.length);
});

test('author projection preserves the large-work boundary and collapses both reference sources', () => {
  const works = new Map(snapshot.works.map(work => [work.title, work]));
  const edges = projectFangames(snapshot);
  const factory = works.get('Dream Factory');
  assert.equal(factory.authors.length, 12);
  assert.equal(edges.filter(e => e.type === 'collaboration' && e.evidence.includes(factory.id)).length, 66);
  const origin = works.get('(COLD)');
  const target = works.get('If Nil then');
  const ref = snapshot.references.find(r => r.from === origin.id && r.to === target.id);
  assert.deepEqual(new Set(ref.observations.map(o => o.route)), new Set(['reference', 'appearance']));
  const edge = edges.find(e => e.from === origin.authors[0] && e.to === target.authors[0] && e.type === 'reference');
  assert.equal(edge.evidence.filter(([a, b]) => a === origin.id && b === target.id).length, 1);
  const blocked = new Set(snapshot.works.filter(w => w.status !== 'eligible').map(w => w.id));
  assert.ok(edges.every(e => e.from !== e.to && e.evidence.flat().every(id => !blocked.has(id))));
});

test('15 developers make 105 pairs, 16 make none and cannot produce author references', () => {
  const authors = Array.from({ length: 16 }, (_, id) => ({ id: String(id) }));
  const works = [15, 16, 1].map(id => ({ id, status: 'eligible', authors: authors.slice(0, id).map(a => a.id) }));
  const references = [{ from: 16, to: 1 }, { from: 1, to: 16 }];
  const edges = projectFangames({ authors, works, references, largeAbove: 15 });
  assert.equal(edges.length, 105);
  const projected = projectWorks({ authors, works, references });
  const pair = projected.find(edge => edge.type === 'sameOrigin' && edge.from === 15 && edge.to === 16);
  assert.equal(pair.weight, 15);
  assert.equal(projected.filter(edge => edge.type === 'reference').length, 2);
  const two = { id: 2, authors: ['0', '1'], status: 'eligible' };
  const shared = projectWorks({ works: [two, works[1]], references: [] });
  assert.equal(shared[0].weight, 2);
  assert.deepEqual(shared[0].evidence, ['0', '1']);
  assert.ok(edges.every(edge => edge.type === 'collaboration' && edge.weight === 1));
});

test('shared creators include large and partial rosters while reference directions stay independent', () => {
  const { works, authors } = buildFangameViews(validateFangames(snapshot));
  const byTitle = new Map(works.nodes.map(node => [node.name, node.id]));
  const pair = (a, b) => works.links.find(link => link.type === 'sameOrigin' &&
    [link.from, link.to].includes(byTitle.get(a)) && [link.from, link.to].includes(byTitle.get(b)));
  const factory = pair('Yume 2kki', 'Dream Factory');
  assert.ok(factory.bidirectional && factory.weight >= 2);
  const names = factory.evidence.map(id => works.evidence[id].title);
  assert.ok(names.some(name => name.includes('Samenika')) && names.some(name => name.includes('Kontena')));
  assert.ok(pair('Yume 2kki', 'Uneven Dream').evidence.some(id => works.evidence[id].title.includes('River')));
  assert.ok(pair('Uneven Dream', 'Agony').evidence.some(id => works.evidence[id].title.includes('Rurima')));
  assert.ok(pair('Uneven Dream', 'Nightmare Castle').evidence.some(id => works.evidence[id].title.includes('Milica')));
  assert.ok(pair('Wakana Nikki', 'Returning Nightmares'));
  assert.ok(pair('Yume 2kki', 'Black Rain'));
  for (const title of ['Hallucigenia', 'Electron Handsome Boy', 'Lcd Dem']) {
    assert.ok(pair('Yume 2kki', title));
  }
  assert.ok(pair('Uneven Dream', 'Cerasus'));
  assert.ok(pair('Black Rain', 'Rightmock Mirchway'));
  assert.equal(works.links.filter(link => link.type === 'reference').length, snapshot.references.length);
  const cold = works.links.find(link => link.type === 'reference' && link.from === byTitle.get('(COLD)') &&
    link.to === byTitle.get('If Nil then'));
  assert.equal(cold.weight, 1);
  assert.equal(cold.bidirectional, false);
  const record = works.evidence[cold.evidence[0]];
  assert.ok(record.sources.some(source => source.excerpt?.includes('Smiling')));
  assert.ok(record.sources.some(source => source.excerpt?.includes('Nozomi')));
  assert.equal(authors.links.filter(l => l.type === 'collaboration' &&
    l.evidence.some(id => authors.evidence[id].title === 'Quilt')).length, 6);
  const { pairs } = aggregateAuthorPairs(works.links);
  assert.equal(pairs.reduce((sum, p) => sum + p.weight, 0), works.links.reduce((sum, l) => sum + l.weight, 0));
  assert.ok(pairs.some(pair => pair.links.length > 1));
});

test('invalid or ambiguous snapshots cannot silently expand the graph', () => {
  assert.throws(() => validateFangames({ ...snapshot, references: [...snapshot.references, snapshot.references[0]] }));
  assert.throws(() => validateFangames({ ...snapshot, works: [{ ...snapshot.works[0], authors: ['unknown'] }] }));
  assert.throws(() => validateFangames({ ...snapshot, works: [{ ...snapshot.works[0],
    source: { ...snapshot.works[0].source, url: 'javascript:alert(1)' } }] }));
  const partial = snapshot.works.find(w => w.title === 'Amillusion');
  assert.equal(partial.authors.length, 0);
  assert.equal(snapshot.works.find(w => w.title === 'Cyphersomnia').status, 'review');
});

test('release years come from dates, including year-only and multi-release credits', () => {
  const { works, authors } = buildFangameViews(snapshot);
  const byTitle = name => works.nodes.find(node => node.name === name).timeline;
  for (const [title, year] of [['12am', 2012], ['FOG', 2015], ['Yoake', 2010],
    ['Dream Factory', 2026], ['Threshold', 2020], ['Remedy', 2011]]) {
    assert.equal(byTitle(title).year, year);
  }
  assert.equal(byTitle('Two Elements'), null);
  assert.equal(byTitle('Nijuu Yuumu'), null);
  const creator = authors.nodes.find(node => node.id === '2i9');
  assert.equal(creator.timeline.year, 2007);
  assert.equal(creator.timeline.work.title, 'Yume 2kki');
  assert.equal(creator.timeline.source.revision, creator.timeline.work.source.revision);
  assert.equal(authors.nodes.find(node => node.name === 'Yoshibi').timeline, null);
});

test('hiding isolates follows the filtered links and preserves directory nodes', () => {
  const nodes = ['a', 'b', 'c', 'd'].map(id => ({ id }));
  const links = [{ from: 'a', to: 'b' }, { from: 'c', to: 'b' }];
  assert.deepEqual(connectedNodes(nodes, links), nodes.slice(0, 3));
  assert.deepEqual(connectedNodes(nodes, links.slice(1)), nodes.slice(1, 3));
  assert.deepEqual(connectedNodes(nodes, []), []);
  assert.equal(nodes.length, 4);
});

test('title choices prefer the oldest available image, then stable work ID and unknown dates last', () => {
  const works = ['2021-2-2', '2020-12-20', '2020-12-20', '', '2019-1-1'].map((date, index) => ({
    id: index + 1, date, title: String(index), authors: ['a'], status: 'eligible',
    creator: 'A', source: { title: 'Work', url: 'https://example.com/' }, sources: [],
    image: { src: index < 4 ? 'assets/fangames/example.webp' : '' }
  }));
  const data = { works, authors: [{ id: 'a', name: 'A', aliases: [] }], references: [], largeAbove: 15 };
  assert.equal(buildFangameViews(data).authors.nodes[0].imageWork.id, 2);
  works[1].image.src = '';
  assert.equal(buildFangameViews(data).authors.nodes[0].imageWork.id, 3);
});

test('an unknown-date title image is used only when no dated work has one', () => {
  const works = [
    { id: 1, date: '2020-1-1', title: 'Dated without image', authors: ['a'], status: 'eligible',
      creator: 'A', source: { title: 'Work', url: 'https://example.com/' }, sources: [] },
    { id: 2, date: '', title: 'Unknown date with image', authors: ['a'], status: 'eligible',
      creator: 'A', source: { title: 'Work', url: 'https://example.com/' }, sources: [],
      image: { src: 'assets/fangames/unknown.webp' } }
  ];
  const data = { works, authors: [{ id: 'a', name: 'A', aliases: [] }], references: [], largeAbove: 15 };
  assert.equal(buildFangameViews(data).authors.nodes[0].imageWork.id, 2);
  works[0].image = { src: 'assets/fangames/dated.webp' };
  assert.equal(buildFangameViews(data).authors.nodes[0].imageWork.id, 1);
});

test('fangame title images are cached locally with credit, rights and preserved metadata', async () => {
  const assetPattern = /^assets\/fangames\/([0-9a-f]{16})\.webp$/;
  const referenced = new Set();
  const withImage = [];
  for (const work of snapshot.works) {
    if (!work.image) {
      assert.equal(work.image, undefined, work.title);
      continue;
    }
    withImage.push(work);
    assert.equal(typeof work.image.src, 'string', 'missing title image src: ' + work.title);
    const match = assetPattern.exec(work.image.src);
    assert.ok(match, 'remote or invalid title image src for ' + work.title + ': ' + work.image.src);
    referenced.add(match[1] + '.webp');
    assert.equal(work.image.label, thumbnailLabel(work.image.title), work.title);
    assert.equal(work.image.credit, thumbnailCredit, work.title);
    assert.equal(typeof work.image.rights, 'string', work.title);
    assert.ok(work.image.rights.trim().length > 0, work.title);
    if (work.image.licenseNote) {
      assert.ok(work.image.rights.includes(work.image.licenseNote), work.title);
    } else {
      assert.equal(work.image.rights, thumbnailRights, work.title);
    }
    assert.ok(Number.isSafeInteger(work.image.revision) && work.image.revision > 0, work.title);
    assert.ok(work.image.page && work.image.page.startsWith('https://yume.wiki/File:'), work.title);
    assert.ok(work.image.title.startsWith('File:'), work.title);
    assert.ok(work.image.url && work.image.url.startsWith('https://yume.wiki/images/'), work.title);
    // Most thumbnails are /images/thumb/.../256px-*.png; two already-small originals reuse /images/.
    assert.ok(work.image.thumb && work.image.thumb.startsWith('https://yume.wiki/images/'), work.title);
    assert.ok(Array.isArray(work.image.templates), work.title);
    assert.ok(work.image.metadata && typeof work.image.metadata === 'object', work.title);
  }
  assert.equal(snapshot.works.length, 771);
  assert.equal(withImage.length, 769);
  assert.equal(snapshot.works.filter(work => work.image?.src).length, 769);
  assert.equal(snapshot.works.filter(work => !work.image).length, 2);
  assert.deepEqual(snapshot.works.filter(work => !work.image).map(work => work.title).sort(),
    ['End', 'Late july, midsummer']);

  const demencia = snapshot.works.find(work => work.title === 'Demencia');
  assert.equal(demencia.image.licenseNote, 'https://creativecommons.org/licenses/by-sa/3.0/');
  assert.match(demencia.image.rights, /CC BY-SA 3\.0/);
  assert.ok(demencia.image.rights.includes('https://creativecommons.org/licenses/by-sa/3.0/'));
  assert.doesNotMatch(demencia.image.rights, /BY-NC-SA/);
  assert.equal(demencia.image.revision, 725894);
  assert.deepEqual(demencia.image.templates, ['Infobox file', 'CC-BY-SA']);
  assert.equal(demencia.image.credit, thumbnailCredit);
  assert.deepEqual(snapshot.works.find(work => work.title === 'End').image, undefined);
  assert.deepEqual(snapshot.works.find(work => work.title === 'Late july, midsummer').image, undefined);

  const directory = new URL('../src/assets/fangames/', import.meta.url);
  const files = (await readdir(directory)).filter(name => name.endsWith('.webp'));
  assert.ok(files.length > 700);
  for (const name of referenced) assert.ok(files.includes(name), 'missing fangame asset: ' + name);
  assert.equal(files.length, referenced.size, 'unreferenced WebP files in src/assets/fangames');
  const sample = await readFile(fileURLToPath(new URL([...referenced].sort()[0], directory)));
  const metadata = await sharp(sample).metadata();
  assert.equal(metadata.format, 'webp');
  assert.equal(metadata.width, 256);
  assert.equal(metadata.height, 192);
});

test('fangame authors use their earliest available title image and keep placeholders', () => {
  const { works, authors } = buildFangameViews(validateFangames(snapshot));
  const worksById = new Map(works.nodes.map(node => [node.id, node]));
  const authorsByName = new Map(authors.nodes.map(node => [node.name, node]));
  assert.equal(authors.nodes.filter(node => node.imageWork).length, 782);
  assert.deepEqual(authors.nodes.filter(node => !node.imageWork).map(node => node.name).sort(),
    ['Riddle', 'homulily', 'reusedcels']);
  for (const node of authors.nodes) {
    const expected = node.works.find(work => work.image?.src);
    assert.equal(node.imageWork?.id, expected?.id, node.id);
    assert.equal(node.image, node.imageWork?.image, node.id);
    if (node.imageWork) {
      assert.ok(node.imageWork.authors.includes(node.id), 'borrowed title image: ' + node.id);
      assert.ok(node.image.src.startsWith('assets/fangames/'), node.id);
      const workNode = worksById.get(String(node.imageWork.id));
      assert.equal(workNode.image.src, node.image.src, node.id);
    } else {
      assert.equal(node.image, undefined, node.id);
    }
  }
  // Earliest available: known dates win over unknown dates, same-day ties use the lower work ID.
  assert.equal(authorsByName.get('2i9').imageWork.id, 86140); // Yume 2kki (2007), not Dream Factory (2026)
  const mpiku = authorsByName.get('Mpiku');
  assert.equal(mpiku.imageWork.id, 85440); // Sity; tied with Uotamuosu (85880) on June 19, 2013
  assert.equal(mpiku.works.find(work => work.id === 85880).date, mpiku.imageWork.date);
  const superBroderOne = authorsByName.get('SuperBroderOne');
  assert.equal(superBroderOne.imageWork.id, 84712); // Nightmarescape (2023), before the unknown-date Supers Dreams
  assert.equal(superBroderOne.works.at(-1).id, 85579);
  assert.equal(superBroderOne.works.at(-1).date, '');
  for (const name of ['Riddle', 'reusedcels', 'homulily']) {
    assert.equal(authorsByName.get(name).imageWork, undefined, name);
    assert.equal(authorsByName.get(name).image, undefined, name);
  }
  assert.equal(worksById.get('83367').image, undefined); // End
  assert.equal(worksById.get('84140').image, undefined); // Late july, midsummer
});
