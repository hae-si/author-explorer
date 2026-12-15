import { compareVersions } from '../src/catalog.js';
import { wikiAuthorKey } from './wiki-author-identity.mjs';

export const proxyCoverageNote = '代理实装按已逐世界核验的记录收录，并保留实装版本。作者页及制作维基另有待逐项核实的代理线索。';

export function appendReviewedProxyFacts({ version, sources, authors, worlds, activeIds, facts }, review) {
  const authorIds = new Map([...authors].map(author => [wikiAuthorKey(author.name), author.id]));
  const worldsByName = new Map([...worlds].map(world => [world.name, world]));
  const existing = new Set(facts.filter(fact => fact.type === 'proxy' && fact.status === 'verified')
    .map(fact => JSON.stringify([fact.actor, fact.recipient, fact.world])));
  for (const row of review.implementations) {
    const actor = authorIds.get(wikiAuthorKey(row.proxy));
    const recipient = authorIds.get(wikiAuthorKey(row.author));
    const releaseOrder = compareVersions(row.version, version);
    if (releaseOrder === null) throw new Error('Invalid reviewed proxy version: ' + row.version);
    if (releaseOrder > 0 || !actor || !recipient || actor === recipient) continue;
    for (const { name, observation } of row.worlds) {
      const world = worldsByName.get(name);
      if (!world || !activeIds.has(world.id) || !world.authors.includes(recipient)) continue;
      const key = JSON.stringify([actor, recipient, world.id]);
      if (existing.has(key)) continue;
      for (const ref of row.sources) {
        if (!review.sources[ref]) throw new Error('Missing reviewed proxy source: ' + ref);
        sources[ref] = review.sources[ref];
      }
      facts.push({
        id: ['reviewed-proxy', actor, recipient, world.id].join(':'), type: 'proxy', status: 'verified',
        actor, recipient, world: world.id, version: row.version,
        sources: [...world.sources, ...row.sources], observations: [observation]
      });
      existing.add(key);
    }
  }
}
