import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const endpoint = 'https://yume.wiki/api.php';
const batchSize = 40;

export async function auditSources(sources, fetcher = fetch) {
  const tracked = Object.entries(sources).filter(([, source]) =>
    Number.isSafeInteger(source.revision) && source.revision > 0 &&
    new URL(source.url).hostname === 'yume.wiki');
  const revisions = new Map();
  const latest = new Map();

  async function query(params) {
    const url = new URL(endpoint);
    url.search = new URLSearchParams({ action: 'query', prop: 'revisions', rvprop: 'ids',
      format: 'json', formatversion: '2', maxlag: '5', ...params }).toString();
    const result = await fetcher(url, {
      signal: AbortSignal.timeout(15000),
      headers: { 'User-Agent': 'Yume2kkiAuthorExplorer/0.1 (source revision audit for the Chinese Wiki)' }
    });
    if (!result.ok) throw new Error('Yume Wiki source audit HTTP ' + result.status);
    const response = await result.json();
    if (response.error || !Array.isArray(response.query?.pages)) {
      throw new Error('Yume Wiki source audit: ' + (response.error?.code ?? 'invalid response'));
    }
    return response.query.pages;
  }

  const ids = [...new Set(tracked.map(([, source]) => source.revision))];
  for (let offset = 0; offset < ids.length; offset += batchSize) {
    for (const page of await query({ revids: ids.slice(offset, offset + batchSize).join('|') })) {
      for (const revision of page.revisions ?? []) revisions.set(revision.revid, page.pageid);
    }
  }
  const pages = [...new Set(revisions.values())];
  for (let offset = 0; offset < pages.length; offset += batchSize) {
    for (const page of await query({ pageids: pages.slice(offset, offset + batchSize).join('|') })) {
      if (page.revisions?.[0]) latest.set(page.pageid, page.revisions[0].revid);
    }
  }

  const records = tracked.map(([id, source]) => {
    const current = latest.get(revisions.get(source.revision)) ?? null;
    return {
      id, title: source.title, verifiedUrl: source.url, verifiedRevision: source.revision,
      currentRevision: current, currentUrl: current === null ? null : 'https://yume.wiki/index.php?oldid=' + current,
      status: current === null ? 'unavailable' : current === source.revision ? 'unchanged' : 'review'
    };
  });
  return { compared: records.length, untracked: Object.keys(sources).length - records.length, records };
}

async function main() {
  const input = JSON.parse(await readFile(new URL('../data/pilot.json', import.meta.url), 'utf8'));
  const audit = await auditSources(input.sources);
  const output = new URL('../dist/', import.meta.url);
  await mkdir(output, { recursive: true });
  await writeFile(new URL('source-review.json', output), JSON.stringify(audit, null, 2) + '\n');
  console.log('Sources compared: ' + audit.compared + '; candidates: ' +
    audit.records.filter(record => record.status === 'review').length +
    '; inaccessible revisions: ' + audit.records.filter(record => record.status === 'unavailable').length);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
