import chronicle from '../data/chronicle.json' with { type: 'json' };

function versionKey(value) {
  return value.toLowerCase().replace(/\b(?:patch|p)\s*(\d+)/g, 'p$1').replace(/\s+/g, '');
}

export function buildChronicle(data) {
  const nodes = new Set(data.nodes.map(node => node.id));
  const links = new Map(data.links.map(link => [link.id, { ...link, evidence: [...link.evidence] }]));
  const proxyPairs = new Map([...links.values()].filter(link => link.type === 'proxy')
    .map(link => [JSON.stringify([link.from, link.to]), link]));
  const evidence = { ...data.evidence };
  const yearsByEvidence = new Map();
  const releaseYears = new Map();
  for (const release of chronicle.releases) {
    const key = versionKey(release.v);
    if (!releaseYears.has(key)) releaseYears.set(key, new Set());
    releaseYears.get(key).add(release.date.slice(0, 4));
  }
  for (const link of proxyPairs.values()) {
    for (const id of link.evidence) {
      const observations = evidence[id].observations;
      const years = observations.map(item => releaseYears.get(versionKey(item.version)));
      if (years.every(year => year?.size === 1)) yearsByEvidence.set(id, new Set(years.flatMap(year => [...year])));
    }
  }

  const events = chronicle.events.filter(event => nodes.has(event.source) && nodes.has(event.target));
  for (const [index, event] of events.entries()) {
    const pair = JSON.stringify([event.source, event.target]);
    const year = event.date.slice(0, 4);
    const type = event.interaction ? 'interaction' : event.kind === 'proxy' && !event.timelineOnly ? 'proxy' : null;
    if (!type) continue;
    const original = type === 'proxy' ? proxyPairs.get(pair) : null;
    const alreadyCounted = original?.evidence.filter(id => data.evidence[id]?.observations
      .some(item => versionKey(item.version) === versionKey(event.version))) ?? [];
    if (alreadyCounted.length) {
      for (const id of alreadyCounted) yearsByEvidence.set(id, new Set([year]));
      continue;
    }
    const id = original?.id ?? type + ':' + pair;
    const link = links.get(id) ?? { id, type, from: event.source, to: event.target, evidence: [], weight: 0 };
    const factId = 'chronicle-event:' + index;
    evidence[factId] = { event };
    yearsByEvidence.set(factId, new Set([year]));
    link.evidence.push(factId);
    link.weight = link.evidence.length;
    links.set(id, link);
  }

  // Merge the display categories after matching historical implementation records.
  const interactions = new Map([...links.values()].filter(link => link.type === 'interaction')
    .map(link => [JSON.stringify([link.from, link.to]), link]));
  for (const link of links.values()) {
    if (link.type !== 'proxy') continue;
    const pair = JSON.stringify([link.from, link.to]);
    const merged = interactions.get(pair) ?? { ...link, type: 'interaction', id: 'interaction:' + pair, evidence: [] };
    merged.evidence = [...new Set([...merged.evidence, ...link.evidence])];
    merged.weight = merged.evidence.length;
    links.delete(link.id);
    links.set(merged.id, merged);
    interactions.set(pair, merged);
  }
  return { links: [...links.values()], evidence, yearsByEvidence, events, releases: chronicle.releases };
}

export function filterChronicleLinks(chronicle, types, year) {
  return chronicle.links.filter(link => types.has(link.type)).flatMap(link => {
    if (year === 'all') return [link];
    const evidence = link.evidence.filter(id => {
      const years = chronicle.yearsByEvidence.get(id);
      return year === 'known' ? Boolean(years?.size) : years?.has(year);
    });
    return evidence.length ? [{ ...link, evidence, weight: evidence.length }] : [];
  });
}
