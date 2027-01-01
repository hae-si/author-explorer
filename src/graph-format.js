export const schemaVersion = 1;
export const dataPage = '梦2记作者关系图/数据.json';
export const collectivePage = '梦2记作者关系图/集体无意识.json';
export const fangamePage = '梦2记作者关系图/派生.json';
export const licensePage = '梦2记作者关系图/许可';

const types = ['music', 'contribution', 'proxy'];
const secureUrl = value => typeof value === 'string' && /^https:\/\/[^\s]+$/i.test(value);
const nonEmptyText = value => typeof value === 'string' && value.trim().length > 0;
const assetUrl = value => typeof value === 'string' &&
  (/^assets\/[\w-]+\.(?:png|webp|jpe?g)$/i.test(value) || /^assets\/thumbs\/[\w-]+\.webp$/i.test(value));
const imageSrc = value => secureUrl(value) || assetUrl(value);
const thumbnailValid = (image, { sources = false } = {}) => Boolean(image) && typeof image === 'object' &&
  imageSrc(image.src) && secureUrl(image.page) && nonEmptyText(image.label) &&
  nonEmptyText(image.credit) && nonEmptyText(image.rights) &&
  (!sources || sourcesValid(image.sources));
const stringList = values => Array.isArray(values) && values.every(value => typeof value === 'string');
const sourcesValid = sources => Array.isArray(sources) && sources.length > 0 && sources.every(source =>
  source?.title && secureUrl(source.url) && (!source.license || secureUrl(source.license)));

export function validateGraph(graph) {
  const { manifest, nodes, links, evidence, pending } = graph ?? {};
  if (manifest?.schemaVersion !== schemaVersion || !manifest.id || !manifest.version ||
      !Array.isArray(nodes) || !Array.isArray(links) || !evidence || Array.isArray(evidence) ||
      !Array.isArray(pending) || nodes.length !== manifest.authors || links.length !== manifest.links ||
      !stringList(manifest.worldNames) || manifest.worldNames.length !== manifest.worlds ||
      !stringList(manifest.gaps) || !sourcesValid([manifest.releaseSource]) ||
      !types.every(type => ['verified', 'pending', 'conflict', 'excluded'].every(status =>
        Number.isInteger(manifest.counts?.[type]?.[status]) && manifest.counts[type][status] >= 0))) {
    throw new Error('Invalid graph manifest or interface version');
  }

  const authors = new Set();
  for (const node of nodes) {
    if (!node?.id || !node.name || authors.has(node.id) || !stringList(node.aliases) || !sourcesValid(node.sources)) {
      throw new Error('Invalid author node');
    }
    authors.add(node.id);
    if (node.timeline && (!Number.isInteger(node.timeline.year) ||
        node.timeline.year < 2007 || node.timeline.year > 9999 ||
        !['joined', 'first-world'].includes(node.timeline.kind) || !sourcesValid([node.timeline.source]))) {
      throw new Error('Invalid author timeline');
    }
    if (node.firstWorld) {
      const { image, jointDebuts, sources } = node.firstWorld;
      if (!stringList(jointDebuts) || !sourcesValid(sources)) throw new Error('Invalid first-world credit');
      if (image && !thumbnailValid(image, { sources: true })) {
        throw new Error('Invalid thumbnail attribution');
      }
    }
  }

  const evidenceIds = new Set();
  for (const [id, record] of Object.entries(evidence)) {
    if (id !== record?.id || !types.includes(record.type) || !record.world?.id || !record.world?.name ||
        !sourcesValid(record.sources) || !Array.isArray(record.observations) ||
        !record.observations.every(item => typeof item?.text === 'string' && typeof item.version === 'string')) {
      throw new Error('Invalid published evidence');
    }
    evidenceIds.add(id);
  }
  const edgeIds = new Set();
  for (const link of links) {
    if (!link?.id || edgeIds.has(link.id) || !authors.has(link.from) || !authors.has(link.to) ||
        link.from === link.to || !types.includes(link.type) || !Array.isArray(link.evidence) ||
        !link.evidence.length || link.weight !== link.evidence.length ||
        new Set(link.evidence).size !== link.weight ||
        link.evidence.some(id => !evidenceIds.has(id) || evidence[id].type !== link.type)) {
      throw new Error('Invalid weighted edge or evidence reference');
    }
    edgeIds.add(link.id);
  }
  for (const item of pending) {
    if (!item?.world?.name || !types.includes(item.type) || !sourcesValid(item.sources) ||
        !stringList(item.observations) || !['pending', 'conflict', 'excluded'].includes(item.status)) {
      throw new Error('Invalid review record');
    }
  }
  if (graph.catalog) validateCatalog(graph.catalog);
  return graph;
}

function validateCatalog(catalog) {
  if (!Array.isArray(catalog.authors) || !Array.isArray(catalog.worlds) || !catalog.checked || !sourcesValid(catalog.sources)) {
    throw new Error('Invalid world and author catalogue');
  }
  const ids = new Set();
  const urls = new Set();
  for (const author of catalog.authors) {
    if (!author?.id || !author.name || ids.has(author.id) || !stringList(author.roles) ||
        (author.url && !secureUrl(author.url))) throw new Error('Invalid catalogue author');
    ids.add(author.id);
  }
  for (const world of catalog.worlds) {
    if (!world?.title || !secureUrl(world.url) || urls.has(world.url) ||
        !stringList(world.names) || !stringList(world.gaps) ||
        typeof world.added !== 'string' || typeof world.removed !== 'string' ||
        !stringList(world.primary) || !stringList(world.contributors) ||
        [...world.primary, ...world.contributors].some(id => !ids.has(id))) {
      throw new Error('Invalid catalogue world or author reference');
    }
    if (world.image !== undefined && !thumbnailValid(world.image)) {
      throw new Error('Invalid catalogue thumbnail attribution');
    }
    urls.add(world.url);
  }
}
