import { dataPage, validateGraph } from './graph-format.js';

export async function decodeWikiGraph(data, validate = validateGraph) {
  if (data?.encoding !== 'gzip+base64') return validate(data);
  const bytes = Uint8Array.from(atob(data.payload), character => character.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const graph = validate(await new Response(stream).json());
  if ((graph.manifest?.id ?? graph.checked) !== data.snapshot) throw Error('Wiki snapshot ID mismatch');
  return graph;
}

export async function loadWikiGraph(apiUrl, fallback, pageTitle = dataPage, validate = validateGraph) {
  const decode = data => decodeWikiGraph(data, validate);
  const url = new URL(apiUrl, window.location.href);
  if (url.origin !== window.location.origin) throw new Error('Wiki API must be same-origin');
  url.search = new URLSearchParams({
    action: 'query', prop: 'revisions', titles: pageTitle,
    rvprop: 'ids|content', rvslots: 'main', format: 'json', formatversion: '2'
  }).toString();
  const key = '2kki-author-explorer:' + url.pathname + ':' + pageTitle;
  try {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-cache', signal: AbortSignal.timeout(5500) });
    if (!response.ok) throw new Error('Wiki data request failed');
    const result = await response.json();
    const page = result.query?.pages?.[0];
    const content = page?.revisions?.[0]?.slots?.main?.content;
    const graph = await decode(JSON.parse(content));
    try { localStorage.setItem(key, content); } catch { /* storage is optional */ }
    return { graph, note: '' };
  } catch {
    try {
      const graph = await decode(JSON.parse(localStorage.getItem(key)));
      return { graph, note: '站内数据暂不可用，正在显示上次成功载入的快照。' };
    } catch {
      return { graph: await decode(fallback), note: '站内数据暂不可用，正在显示随 Gadget 打包的快照。' };
    }
  }
}
