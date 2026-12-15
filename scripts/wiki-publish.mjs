import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { dataPage, validateGraph } from '../src/graph-format.js';
import { decodeWikiGraph, encodeWikiGraph } from './wiki-wire.mjs';

export const targetApi = 'https://yume2kkizh.miraheze.org/w/api.php';

export function wikiClient({ fetcher = fetch, api = targetApi } = {}) {
  const cookies = new Map();
  return async (params, method = 'GET') => {
    const url = new URL(api);
    const body = new URLSearchParams({ format: 'json', formatversion: '2', ...params });
    if (method === 'GET') url.search = body.toString();
    const headers = { 'User-Agent': 'Yume2kkiAuthorExplorer/0.1 (Chinese Wiki gadget snapshot publisher)' };
    if (cookies.size) headers.Cookie = [...cookies.values()].join('; ');
    const response = await fetcher(url, {
      method, headers, body: method === 'POST' ? body : undefined,
      redirect: 'error', signal: AbortSignal.timeout(15000)
    });
    for (const header of response.headers.getSetCookie()) {
      const value = header.split(';', 1)[0];
      cookies.set(value.split('=', 1)[0], value);
    }
    if (!response.ok) throw new Error('Wiki API HTTP ' + response.status);
    const result = await response.json();
    if (result.error) throw new Error('Wiki API: ' + result.error.code);
    return result;
  };
}

async function readRevision(request, revision) {
  const result = await request({
    action: 'query', prop: 'revisions', rvprop: 'ids|contentmodel|content', rvslots: 'main',
    ...(revision ? { revids: revision } : { titles: dataPage })
  });
  const page = result.query?.pages?.[0];
  const record = page?.revisions?.[0];
  const slot = record?.slots?.main;
  if (page?.title !== dataPage || !record || slot?.contentmodel !== 'json' ||
      typeof slot.content !== 'string' || (revision && record.revid !== Number(revision))) {
    throw new Error(`Expected a JSON revision of ${dataPage}; have an interface administrator create the data page first`);
  }
  return { id: record.revid, graph: decodeWikiGraph(JSON.parse(slot.content)) };
}

export async function publishSnapshot({ request, graph, apply = false, rollback, credentials = {} }) {
  const current = await readRevision(request);
  const desired = rollback ? (await readRevision(request, rollback)).graph : validateGraph(graph);
  const summary = { current: current.graph.manifest.id, desired: desired.manifest.id, baseRevision: current.id };
  if (JSON.stringify(current.graph) === JSON.stringify(desired)) return { ...summary, outcome: 'unchanged' };
  if (!apply) return { ...summary, outcome: 'dry-run' };

  const { username, password } = credentials;
  if (!username || !password) throw new Error('Wiki bot credentials are required for a write');
  const loginToken = (await request({ action: 'query', meta: 'tokens', type: 'login' })).query.tokens.logintoken;
  const login = await request({ action: 'login', lgname: username, lgpassword: password, lgtoken: loginToken }, 'POST');
  if (login.login?.result !== 'Success') throw new Error('Wiki bot login failed');
  const csrf = (await request({ action: 'query', meta: 'tokens', assert: 'user' })).query.tokens.csrftoken;

  const result = await request({
    action: 'edit', title: dataPage, text: JSON.stringify(encodeWikiGraph(desired)) + '\n',
    contentmodel: 'json', contentformat: 'application/json', nocreate: '1', assert: 'user', maxlag: '5',
    baserevid: String(current.id), token: csrf, watchlist: 'nochange',
    summary: rollback ? `作者关系图数据回滚至修订 ${rollback}` : `发布作者关系图快照 ${desired.manifest.id}`
  }, 'POST');
  if (result.edit?.result !== 'Success' || !result.edit.newrevid) throw new Error('Wiki did not confirm the edit');
  const written = await readRevision(request, result.edit.newrevid);
  if (JSON.stringify(written.graph) !== JSON.stringify(desired)) throw new Error('Published revision failed verification');
  return { ...summary, revision: written.id, outcome: rollback ? 'rolled-back' : 'published' };
}

async function main(args) {
  const apply = args.includes('--apply');
  const rest = args.filter(arg => arg !== '--apply');
  if (rest.length && (rest.length !== 2 || rest[0] !== '--rollback' || !/^[1-9]\d*$/.test(rest[1]))) {
    throw new Error('Usage: npm run wiki:publish -- [--apply] [--rollback REVISION]');
  }
  const rollback = rest[1];
  const graph = rollback ? undefined : JSON.parse(await readFile(new URL('../dist/graph.json', import.meta.url), 'utf8'));
  const result = await publishSnapshot({
    request: wikiClient(), graph, apply, rollback,
    credentials: { username: process.env.AUTHOR_EXPLORER_BOT_USER, password: process.env.AUTHOR_EXPLORER_BOT_PASSWORD }
  });
  console.log(JSON.stringify(result));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
