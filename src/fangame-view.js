import { projectFangames, projectWorks } from './fangame-model.js';

const safeSource = source => source?.title && /^https:\/\/[^\s]+$/.test(source.url);
const unique = items => new Set(items).size === items.length;
export function validateFangames(data) {
  if (!data?.checked || data.largeAbove !== 15 || !Array.isArray(data.works) || !data.works.length ||
      !Array.isArray(data.authors) || !data.authors.length ||
      !Array.isArray(data.references) || !Array.isArray(data.unresolved)) throw Error('Invalid fangame snapshot');
  const authors = new Set();
  for (const author of data.authors) {
    if (typeof author.id !== 'string' || !author.id || typeof author.name !== 'string' || !author.name ||
        authors.has(author.id) || !Array.isArray(author.aliases) ||
        !author.aliases.every(name => typeof name === 'string') ||
        [author.source, author.identitySource].some(source => source && !safeSource(source))) {
      throw Error('Invalid fangame author');
    }
    authors.add(author.id);
  }
  const works = new Set();
  for (const work of data.works) {
    if (!Number.isSafeInteger(work.id) || !work.title || works.has(work.id) ||
        (!safeSource(work.dateSource) && work.dateSource) || !safeSource(work.source) || !work.source.revision || !Array.isArray(work.sources) ||
        !work.sources.every(safeSource) || !Array.isArray(work.authors) || typeof work.creator !== 'string' ||
        !['eligible', 'large', 'review'].includes(work.status) || !unique(work.authors) ||
        !work.authors.every(id => authors.has(id)) || (work.status === 'eligible' && !work.authors.length) ||
        (work.status === 'large') !== (work.authors.length > data.largeAbove) ||
        (work.image && !safeSource({ title: work.image.title, url: work.image.page })) ||
        (work.image?.licenseNote && !/^https:\/\/creativecommons\.org\/licenses\//.test(work.image.licenseNote)) ||
        (work.image?.src && (!/^assets\/fangames\/[\w-]+\.webp$/.test(work.image.src) ||
          !work.image.credit || !work.image.rights || !work.image.revision))) throw Error('Invalid fangame credit');
    works.add(work.id);
  }
  const pairs = new Set();
  for (const ref of data.references) {
    const key = JSON.stringify([ref.from, ref.to]);
    if (ref.from === ref.to || !works.has(ref.from) || !works.has(ref.to) || pairs.has(key) ||
        !Array.isArray(ref.observations) || !ref.observations.length || !ref.observations.every(o => o.subject && safeSource(o.source) &&
          o.source.revision && o.source.line && ['appearance', 'reference'].includes(o.route))) {
      throw Error('Invalid fangame reference');
    }
    pairs.add(key);
  }
  return data;
}

function releaseDate(work) {
  const value = work.date?.split(/[;(]/)[0].trim().replace(/(\d)(?:st|nd|rd|th)\b/gi, '$1');
  if (!value) return Infinity;
  const numeric = /^(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?$/.exec(value);
  if (numeric) {
    const [, year, month = '1', day = '1'] = numeric;
    return Date.UTC(Number(year), Number(month) - 1, Number(day));
  }
  if (!/^(?:[A-Za-z]+\s+\d{1,2},?\s+|\d{1,2}\/\d{1,2}\/)\d{4}$/.test(value)) return Infinity;
  const timestamp = Date.parse(value + ' UTC');
  return Number.isFinite(timestamp) ? timestamp : Infinity;
}

function releaseTimeline(work) {
  const year = new Date(releaseDate(work)).getUTCFullYear();
  return Number.isInteger(year) ? { year, source: work.dateSource ?? work.source, work } : null;
}

const creditSources = work => [work.source, ...work.sources];
const creditText = work => [work.title, work.creator].join(' · ');
export function buildFangameViews(snapshot) {
  const works = new Map(snapshot.works.map(work => [work.id, work]));
  const authors = new Map(snapshot.authors.map(author => [author.id, { ...author, works: [] }]));
  for (const work of works.values()) {
    for (const id of work.authors) authors.get(id).works.push(work);
  }
  for (const author of authors.values()) {
    author.works.sort((a, b) => releaseDate(a) - releaseDate(b) || a.id - b.id);
    author.timeline = releaseTimeline(author.works[0]);
    author.imageWork = author.works.find(work => work.image?.src);
    author.image = author.imageWork?.image;
  }
  const references = new Map(snapshot.references.map(ref => [JSON.stringify([ref.from, ref.to]), ref]));
  function describe(edge, item) {
    if (edge.type === 'sameOrigin') {
      const author = authors.get(item);
      const left = works.get(edge.from);
      const right = works.get(edge.to);
      return { title: [author.name, ...author.aliases].join(' / '), lines: [creditText(left), creditText(right)],
        sources: [...creditSources(left), ...creditSources(right), author.source, author.identitySource].filter(Boolean) };
    }
    if (edge.type === 'collaboration') {
      const work = works.get(item);
      return { title: work.title, lines: [work.creator, work.authors.map(id => authors.get(id).name).join('、')],
        sources: [...creditSources(work), ...[edge.from, edge.to].map(id => authors.get(id).identitySource).filter(Boolean)] };
    }
    const [from, to] = item.map(id => works.get(id));
    const observations = references.get(JSON.stringify(item)).observations;
    return { title: from.title + ' → ' + to.title, lines: [creditText(from), creditText(to)],
      sources: [...observations.map(({ source, subject, scene, route }) => ({
        ...source, locator: (route === 'appearance' ? 'Other Game Appearances and References' : 'References') +
          ' · ' + source.line, excerpt: [subject, scene].filter(Boolean).join(' · ')
      })), ...creditSources(from), ...creditSources(to)] };
  }
  function view(name, nodes, edges) {
    const evidence = {};
    const links = edges.map(edge => ({
      ...edge, from: String(edge.from), to: String(edge.to), bidirectional: edge.type !== 'reference',
      evidence: edge.evidence.map((item, index) => {
        const id = edge.id + ':' + index;
        evidence[id] = describe(edge, item);
        return id;
      })
    }));
    return { manifest: { id: 'fangames-' + name + '-' + snapshot.checked, checked: snapshot.checked },
      nodes, links, evidence, fangames: { works, authors } };
  }
  return {
    works: view('works', [...works.values()].map(work => ({
      id: String(work.id), name: work.title, aliases: [], timeline: releaseTimeline(work), image: work.image, imageWork: work
    })), projectWorks(snapshot)),
    authors: view('authors', [...authors.values()], projectFangames(snapshot))
  };
}
