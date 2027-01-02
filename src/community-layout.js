import { forceCollide, forceLink } from 'd3-force-3d';

const strongPairWeight = 0.5;
const communityGap = 105;
const goldenAngle = Math.PI * (3 - Math.sqrt(5));
export const layoutVelocityDecay = 0.4;

export function connectedNodes(nodes, links) {
  const connected = new Set();
  for (const link of links) {
    connected.add(link.from);
    connected.add(link.to);
  }
  return nodes.filter(node => connected.has(node.id));
}

export function aggregateAuthorPairs(links) {
  const pairs = new Map();
  const pairByLink = new Map();
  let maxWeight = 0;
  for (const link of links) {
    const [source, target] = [link.from, link.to].sort();
    const key = JSON.stringify([source, target]);
    if (!pairs.has(key)) pairs.set(key, { source, target, links: [], weight: 0 });
    const pair = pairs.get(key);
    pair.links.push(link);
    pair.weight += link.weight;
    maxWeight = Math.max(maxWeight, pair.weight);
    pairByLink.set(link.id, pair);
  }
  for (const pair of pairs.values()) pair.normalized = Math.log1p(pair.weight) / Math.log1p(maxWeight);
  return { pairs: [...pairs.values()], pairByLink };
}

export function relationshipCurvature(link, pair) {
  const middle = (pair.links.length - 1) / 2;
  const spacing = middle ? Math.min(0.28, 0.7 / middle) : 0;
  const curvature = (pair.links.indexOf(link) - middle) * spacing;
  return link.from === pair.source ? curvature : -curvature;
}

function detectCommunities(ids, adjacency) {
  const degrees = new Map(ids.map(id => [
    id, [...adjacency.get(id).values()].reduce((sum, weight) => sum + weight, 0)
  ]));
  const membership = new Map(ids.map(id => [id, id]));
  const totals = new Map(degrees);
  const totalDegree = [...degrees.values()].reduce((sum, degree) => sum + degree, 0);

  // Greedy weighted modularity moves, starting with one community per author.
  for (let pass = 0; pass < 30; pass++) {
    let moved = false;
    for (const id of ids) {
      const degree = degrees.get(id);
      if (!degree) continue;
      const current = membership.get(id);
      totals.set(current, totals.get(current) - degree);
      const neighborWeights = new Map();
      for (const [neighbor, weight] of adjacency.get(id)) {
        const community = membership.get(neighbor);
        neighborWeights.set(community, (neighborWeights.get(community) ?? 0) + weight);
      }
      const score = community =>
        (neighborWeights.get(community) ?? 0) - degree * totals.get(community) / totalDegree;
      let best = current;
      let bestScore = score(current);
      for (const community of [...neighborWeights.keys()].sort()) {
        const candidateScore = score(community);
        if (candidateScore > bestScore + 1e-9) {
          best = community;
          bestScore = candidateScore;
        }
      }
      membership.set(id, best);
      totals.set(best, totals.get(best) + degree);
      moved ||= best !== current;
    }
    if (!moved) break;
  }

  const groups = new Map();
  for (const id of ids) {
    const community = membership.get(id);
    if (!groups.has(community)) groups.set(community, []);
    groups.get(community).push(id);
  }
  return [...groups.values()].sort((a, b) => b.length - a.length);
}

function packCommunities(groups) {
  const circles = groups.map(members => ({ members, radius: 48 * Math.sqrt(members.length) + 14 }));
  const placed = [];
  for (const circle of circles) {
    let index = 0;
    do {
      const radius = 40 * Math.sqrt(index);
      circle.x = radius * Math.cos(index * goldenAngle);
      circle.y = radius * Math.sin(index * goldenAngle);
      index++;
    } while (placed.some(other => Math.hypot(circle.x - other.x, circle.y - other.y) <
      circle.radius + other.radius + communityGap));
    placed.push(circle);
  }
  if (placed.length) {
    const centerX = (Math.min(...placed.map(c => c.x - c.radius)) + Math.max(...placed.map(c => c.x + c.radius))) / 2;
    const centerY = (Math.min(...placed.map(c => c.y - c.radius)) + Math.max(...placed.map(c => c.y + c.radius))) / 2;
    for (const circle of placed) {
      circle.x -= centerX;
      circle.y -= centerY;
    }
  }
  return placed;
}

export function createCommunityLayout(nodes, links, { nodeWidth, nodeHeight }) {
  const ids = nodes.map(node => node.id).sort();
  const { pairs, pairByLink } = aggregateAuthorPairs(links);
  const adjacency = new Map(ids.map(id => [id, new Map()]));
  for (const { source, target, normalized } of pairs) {
    adjacency.get(source).set(target, normalized);
    adjacency.get(target).set(source, normalized);
  }
  const degree = id => adjacency.get(id)?.size ?? 0;
  const communities = packCommunities(detectCommunities(ids, adjacency));
  const authors = new Map();
  for (const community of communities) {
    const ranked = [...community.members].sort((a, b) => degree(b) - degree(a));
    const priorityCount = Math.ceil(Math.sqrt(ranked.length));
    for (const [index, id] of ranked.entries()) {
      const radius = 43 * Math.sqrt(index);
      authors.set(id, {
        community, rank: index, priority: index < priorityCount,
        x: community.x + radius * Math.cos(index * goldenAngle),
        y: community.y + radius * Math.sin(index * goldenAngle)
      });
    }
  }

  const scales = new Map(nodes.map(node => [node.id, node.sizeScale ?? 1]));
  const scale = id => scales.get(id) ?? 1;
  const nodeRadius = Math.hypot(nodeWidth, nodeHeight) / 2;
  const hubSpace = id => Math.min(15, 3 * Math.log2(1 + degree(id)));
  const collisionRadius = node => nodeRadius * scale(node.id) + 5 + hubSpace(node.id);
  const charge = node => -260 - 16 * Math.min(30, degree(node.id));
  const springs = pairs.map(({ source, target, normalized }) => {
    const from = authors.get(source).community;
    const to = authors.get(target).community;
    const sameCommunity = from === to;
    const gap = sameCommunity ? 0 : Math.max(0, 0.8 * Math.hypot(to.x - from.x, to.y - from.y) - 130);
    return {
      source, target,
      distance: collisionRadius({ id: source }) + collisionRadius({ id: target }) + 12 + 100 * (1 - normalized) + gap,
      strength: (0.12 + 0.54 * normalized) * (sameCommunity ? 1 : 0.18)
    };
  });

  function createSpringForce() {
    const linkForce = forceLink().id(node => node.id)
      .distance(link => link.distance).strength(link => link.strength);
    const force = alpha => linkForce(alpha);
    force.initialize = (activeNodes, ...args) => {
      const activeIds = new Set(activeNodes.map(node => node.id));
      // d3 mutates the endpoints, so initialize from fresh copies on each scene change.
      linkForce.links([]);
      linkForce.initialize(activeNodes, ...args);
      linkForce.links(springs.filter(link => activeIds.has(link.source) && activeIds.has(link.target))
        .map(link => ({ ...link })));
    };
    return force;
  }

  function createPlacementForce({ isYear, yearLayout }) {
    let activeNodes = [];
    const maxWidth = nodeWidth * Math.max(1, ...scales.values());
    const force = alpha => {
      const byYear = isYear();
      for (const node of activeNodes) {
        const community = authors.get(node.id)?.community;
        if (community) node.vx += (community.x - node.x) * alpha * (byYear ? 0.025 : 0.24);
        if (byYear) {
          node.y = yearLayout.limit(node, node.y);
          node.vy += (yearLayout.target(node) - node.y) * alpha * 0.45;
          node.vy = yearLayout.limit(node, node.y + node.vy) - node.y;
        } else if (community) {
          node.vy += (community.y - node.y) * alpha * 0.24;
        }
      }
      if (byYear) separateYearNeighbors();
    };
    function separateYearNeighbors() {
      // A year's band can block vertical collision movement. Give nearby nodes room along X.
      const retention = 1 - layoutVelocityDecay;
      const projected = activeNodes.map(node => ({
        node, x: node.fx ?? node.x + node.vx * retention, y: node.fy ?? node.y + node.vy * retention,
        halfWidth: (nodeWidth * scale(node.id) + hubSpace(node.id)) / 2,
        halfHeight: nodeHeight * scale(node.id) / 2
      }));
      const padding = 8;
      for (let pass = 0; pass < 4; pass++) {
        projected.sort((a, b) => a.x - b.x);
        const sortedX = projected.map(entry => entry.x);
        let adjusted = false;
        for (let i = 0; i < projected.length; i++) {
          const left = projected[i];
          for (let j = i + 1; j < projected.length; j++) {
            const right = projected[j];
            if (sortedX[j] - left.x >= maxWidth + padding + 15) break;
            const gap = right.x - left.x;
            const overlap = left.halfWidth + right.halfWidth + padding - gap;
            if (overlap <= 0 || Math.abs(left.y - right.y) >= left.halfHeight + right.halfHeight + padding) continue;
            const leftFixed = left.node.fx != null;
            const rightFixed = right.node.fx != null;
            if (leftFixed && rightFixed) continue;
            if (!leftFixed) left.x -= rightFixed ? overlap : overlap / 2;
            if (!rightFixed) right.x += leftFixed ? overlap : overlap / 2;
            adjusted = true;
          }
        }
        if (!adjusted) break;
      }
      for (const { node, x } of projected) {
        if (node.fx == null) node.vx = (x - node.x) / retention;
      }
    }
    force.initialize = nodes => { activeNodes = nodes; };
    return force;
  }

  return {
    authors, communities, pairByLink, springs, charge, collisionRadius, createSpringForce, createPlacementForce,
    createCollisionForce: () => forceCollide(collisionRadius).strength(1).iterations(4)
  };
}

export function overviewEdgeStyles(links, pairByLink, { showAll = false, focused = false } = {}) {
  const visible = new Set();
  const strongestByAuthor = new Map();
  for (const link of links) {
    const pair = pairByLink.get(link.id);
    if (pair.normalized >= strongPairWeight) visible.add(pair);
    for (const author of [pair.source, pair.target]) {
      const strongest = strongestByAuthor.get(author);
      if (!strongest || pair.weight > strongest.weight) strongestByAuthor.set(author, pair);
    }
  }
  for (const pair of strongestByAuthor.values()) visible.add(pair);
  const styles = new Map();
  for (const link of links) {
    const emphasized = focused || visible.has(pairByLink.get(link.id));
    if (emphasized || showAll) styles.set(link.id, emphasized ? 'strong' : 'weak');
  }
  return styles;
}
