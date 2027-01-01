// Each observation contributes to its work pair once, regardless of the number of sources.
function addEdge(edges, type, from, to, evidence) {
  if (from === to) return;
  const id = JSON.stringify([type, from, to]);
  const edge = edges.get(id) ?? { id, from, to, type, evidence: [], weight: 0 };
  edge.evidence.push(evidence);
  edge.weight = edge.evidence.length;
  edges.set(id, edge);
}

export function projectWorks(snapshot) {
  const byCreator = new Map();
  const edges = new Map();
  for (const work of snapshot.works) {
    for (const id of new Set(work.authors)) {
      const shared = byCreator.get(id) ?? [];
      for (const other of shared) {
        const [from, to] = [other, work.id].sort((a, b) => a - b);
        addEdge(edges, 'sameOrigin', from, to, id);
      }
      shared.push(work.id);
      byCreator.set(id, shared);
    }
  }
  for (const { from, to } of snapshot.references) {
    addEdge(edges, 'reference', from, to, [from, to]);
  }
  return [...edges.values()];
}

export function projectFangames(snapshot) {
  const works = new Map(snapshot.works.map(work => [work.id, work]));
  const authors = new Set(snapshot.authors.map(author => author.id));
  const edges = new Map();
  const eligible = work => work.status === 'eligible' && work.authors.length <= snapshot.largeAbove;
  for (const work of works.values()) {
    if (!eligible(work)) continue;
    const members = [...new Set(work.authors)].sort();
    if (members.some(id => !authors.has(id))) throw Error('Unknown developer: ' + work.title);
    for (const [index, from] of members.entries()) {
      for (const to of members.slice(index + 1)) addEdge(edges, 'collaboration', from, to, work.id);
    }
  }
  for (const reference of snapshot.references) {
    const from = works.get(reference.from);
    const to = works.get(reference.to);
    if (!from || !to) throw Error('Unknown referenced work');
    if (!eligible(from) || !eligible(to) || from.authors.length !== 1 || to.authors.length !== 1) continue;
    addEdge(edges, 'reference', from.authors[0], to.authors[0], [from.id, to.id]);
  }
  return [...edges.values()];
}
