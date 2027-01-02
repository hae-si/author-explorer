export function nodeMetrics(nodes, links, worlds = []) {
  const metrics = new Map(nodes.map(({ id, works }) => [id, {
    edges: 0, works: works?.length ?? 0, pagerank: 1 / nodes.length, targets: []
  }]));
  for (const { from, to, bidirectional } of links) {
    const source = metrics.get(from);
    const target = metrics.get(to);
    source.edges++;
    target.edges++;
    source.targets.push(target);
    if (bidirectional) target.targets.push(source);
  }
  for (const world of worlds) {
    if (world.inSnapshot !== 'present') continue;
    for (const id of new Set(world.primary)) {
      if (metrics.has(id)) metrics.get(id).works++;
    }
  }

  const damping = 0.85;
  const entries = [...metrics.values()];
  for (let step = 0; step < 100; step++) {
    let dangling = 0;
    for (const entry of entries) {
      entry.next = 0;
      if (!entry.targets.length) dangling += entry.pagerank;
    }
    const base = (1 - damping + damping * dangling) / nodes.length;
    for (const entry of entries) {
      const share = damping * entry.pagerank / entry.targets.length;
      for (const target of entry.targets) target.next += share;
    }
    let difference = 0;
    for (const entry of entries) {
      difference += Math.abs(entry.next + base - entry.pagerank);
      entry.pagerank = entry.next + base;
    }
    if (difference < 1e-9) break;
  }
  for (const entry of entries) {
    delete entry.targets;
    delete entry.next;
  }
  return metrics;
}

export function nodeScales(metrics, mode) {
  const values = [...metrics.values()].map(entry => entry[mode] ?? 0);
  const min = Math.min(...values);
  const max = Math.max(...values);
  // Compress the long tail while keeping small nodes easy to select.
  const minScale = 0.8;
  const maxScale = 3.2;
  const scale = value => min === max ? 1
    : minScale + (maxScale - minScale) * Math.sqrt((value - min) / (max - min));
  return new Map([...metrics].map(([id, entry]) => [id, scale(entry[mode] ?? 0)]));
}
