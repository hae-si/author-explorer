import { schemaVersion } from '../src/graph-format.js';

const statusNames = ['verified', 'pending', 'conflict', 'excluded'];
const relationshipTypes = ['music', 'contribution', 'proxy'];

function index(rows, label) {
  const result = new Map();
  for (const row of rows) {
    if (!row.id || result.has(row.id)) throw new Error(`Duplicate or missing ${label} ID: ${row.id}`);
    result.set(row.id, row);
  }
  return result;
}

function lookup(records, id, label) {
  const row = records.get(id);
  if (!row) throw new Error(`Unknown ${label}: ${id}`);
  return row;
}

function resolvedSources(ids, sources) {
  if (!ids?.length) throw new Error('Missing evidence sources');
  return [...new Set(ids)].sort().map(id => lookup(sources, id, 'source'));
}

function canonicalId(fact) {
  if (fact.type === 'music') return ['music', fact.world, fact.track].join(':');
  if (fact.type === 'proxy') return ['proxy', fact.actor, fact.recipient, fact.world].join(':');
  const subject = fact.subtype === 'connection' ? fact.destination : (fact.subject ?? '');
  return ['contribution', fact.actor, fact.world, fact.subtype, subject].join(':');
}

export function buildGraph(data) {
  const sources = new Map(Object.entries(data.sources));
  for (const source of sources.values()) {
    if (new URL(source.url).protocol !== 'https:' || !source.title) throw new Error('Invalid source');
  }
  const authors = index(data.authors, 'author');
  const worlds = index(data.worlds, 'world');
  const tracks = index(data.tracks, 'track');
  const passages = index(data.passages, 'passage');
  index(data.facts, 'fact');
  const refs = ids => resolvedSources(ids, sources);
  const author = id => lookup(authors, id, 'author');
  const world = id => lookup(worlds, id, 'world');
  const track = id => lookup(tracks, id, 'track');
  for (const row of [...worlds.values(), ...tracks.values()]) {
    refs(row.sources);
    if (!row.authors?.length) throw new Error(`Missing main credits: ${row.id}`);
    row.authors.forEach(author);
  }
  for (const passage of passages.values()) {
    world(passage.from);
    world(passage.to);
    refs(passage.sources);
  }

  const nodes = [...authors.values()].sort(byId).map(row => {
    const candidates = row.firstWorlds.map(world).sort(byId);
    for (const candidate of candidates) {
      if (!candidate.authors.includes(row.id)) throw new Error(`First-world credit mismatch: ${row.id}`);
    }
    if (new Set(candidates.map(candidate => candidate.added)).size > 1) {
      throw new Error(`First-world candidates must belong to the same release: ${row.id}`);
    }
    const first = candidates[0];
    return {
      id: row.id, name: row.name, aliases: row.aliases, roleNote: row.roleNote, timeline: row.timeline,
      sources: refs(row.sources),
      firstWorld: first ? {
        id: first.id, name: first.name, added: first.added,
        jointDebuts: candidates.map(candidate => candidate.name),
        sources: refs([...first.sources, ...row.firstWorldEvidence]),
        image: first.image ? { ...first.image, sources: refs(first.image.sources) } : undefined
      } : undefined
    };
  });

  const grouped = new Map();
  const pending = [];
  const unclassified = [];
  const counts = Object.fromEntries(relationshipTypes.map(type =>
    [type, Object.fromEntries(statusNames.map(status => [status, 0]))]));
  for (const fact of [...data.facts].sort(byId)) {
    if (!relationshipTypes.includes(fact.type) || !statusNames.includes(fact.status) || !fact.version) {
      throw new Error(`Invalid fact: ${fact.id}`);
    }
    const host = world(fact.world);
    const evidence = {
      id: canonicalId(fact), type: fact.type, subtype: fact.subtype, version: fact.version,
      world: { id: host.id, name: host.name }, sources: refs(fact.sources), observations: fact.observations
    };
    let senders;
    let recipients;
    if (fact.type === 'music') {
      const song = track(fact.track);
      evidence.track = song.name;
      evidence.trackAuthors = song.authors.map(id => author(id).name);
      senders = host.authors;
      recipients = song.authors;
    } else {
      senders = [author(fact.actor).id];
      recipients = fact.type === 'proxy' ? [author(fact.recipient).id] : (fact.recipients ?? host.authors);
      recipients.forEach(id => {
        if (!host.authors.includes(id)) throw new Error(`Target credit outside world: ${fact.id}`);
      });
    }
    if (fact.type === 'contribution') {
      if (!fact.subtype) throw new Error(`Missing contribution subtype: ${fact.id}`);
      if (fact.subtype === 'connection') {
        const destination = world(fact.destination);
        evidence.destination = destination.name;
        if (fact.passage) {
          const passage = lookup(passages, fact.passage, 'passage');
          if (passage.from !== host.id || passage.to !== destination.id) {
            throw new Error(`Passage endpoints disagree: ${fact.id}`);
          }
        }
      }
    }
    if (fact.status === 'verified') {
      const row = { evidence, senders, recipients };
      if (fact.type === 'contribution' && fact.subtype === 'unspecified') unclassified.push(row);
      else addFact(grouped, row);
    } else {
      counts[fact.type][fact.status] += 1;
      pending.push({ ...evidence, id: fact.id, status: fact.status });
    }
  }

  const classifiedCredits = new Set();
  const creditKey = (actor, world, recipient) => JSON.stringify([actor, world, recipient]);
  for (const entry of grouped.values()) {
    for (const [actor, recipient] of entry.pairs.values()) {
      if (entry.type === 'contribution' || (entry.type === 'proxy' && !data.independentCredits)) {
        classifiedCredits.add(creditKey(actor, entry.world.id, recipient));
      }
      if (entry.type === 'music' && !data.independentCredits) {
        classifiedCredits.add(creditKey(recipient, entry.world.id, actor));
      }
    }
  }
  for (const row of unclassified) {
    const actor = row.senders[0];
    const recipients = row.recipients.filter(id => !classifiedCredits.has(creditKey(actor, row.evidence.world.id, id)));
    if (recipients.length) addFact(grouped, { ...row, recipients });
  }

  const edges = new Map();
  const evidence = {};
  for (const [id, entry] of [...grouped].sort(([left], [right]) => compare(left, right))) {
    const { pairs, ...record } = entry;
    evidence[id] = record;
    counts[entry.type].verified += 1;
    for (const [from, to] of pairs.values()) {
      if (from === to) continue;
      const key = `${entry.type}:${from}:${to}`;
      if (!edges.has(key)) edges.set(key, { id: key, type: entry.type, from, to, evidence: [] });
      edges.get(key).evidence.push(id);
    }
  }
  const links = [...edges.values()].sort(byId).map(edge => ({ ...edge, weight: edge.evidence.length }));
  const coverageWorlds = data.coverageWorldIds
    ? data.coverageWorldIds.map(world)
    : [...worlds.values()];
  return {
    manifest: { ...data.snapshot, schemaVersion, releaseSource: refs([data.snapshot.releaseSource])[0], counts,
      worlds: coverageWorlds.length, worldNames: coverageWorlds.sort(byId).map(row => row.name),
      authors: authors.size, links: links.length },
    nodes, links, evidence, pending
  };
}

function addFact(grouped, { evidence, senders, recipients }) {
  const observations = evidence.observations.map(text => ({ text, version: evidence.version }));
  const existing = grouped.get(evidence.id);
  if (existing) {
    existing.sources = [...new Map([...existing.sources, ...evidence.sources].map(source => [source.url, source])).values()];
    existing.observations = [...new Map([...existing.observations, ...observations].map(item => [JSON.stringify(item), item])).values()];
  } else {
    grouped.set(evidence.id, { ...evidence, observations, pairs: new Map() });
  }
  const pairs = grouped.get(evidence.id).pairs;
  for (const sender of senders) {
    for (const recipient of recipients) {
      pairs.set(JSON.stringify([sender, recipient]), [sender, recipient]);
    }
  }
}

function compare(left, right) {
  return left < right ? -1 : Number(left > right);
}

function byId(left, right) {
  return compare(left.id, right.id);
}
