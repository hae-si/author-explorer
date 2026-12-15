import assert from 'node:assert/strict';
import test from 'node:test';
import { auditSources } from '../scripts/check-sources.mjs';

test('source revisions are reported for review without promoting data', async () => {
  const sources = {
    changed: { title: 'Changed', url: 'https://yume.wiki/index.php?oldid=10', revision: 10 },
    unchanged: { title: 'Unchanged', url: 'https://yume.wiki/index.php?oldid=20', revision: 20 },
    missing: { title: 'Missing', url: 'https://yume.wiki/index.php?oldid=30', revision: 30 },
    log: { title: 'Log', url: 'https://wikiwiki.jp/yumenikki-g3/changelog/22' }
  };
  const before = structuredClone(sources);
  const checked = await auditSources(sources, async url => Response.json({ query: { pages:
    url.searchParams.has('revids')
      ? [{ pageid: 1, revisions: [{ revid: 10 }] }, { pageid: 2, revisions: [{ revid: 20 }] }]
      : [{ pageid: 1, revisions: [{ revid: 11 }] }, { pageid: 2, revisions: [{ revid: 20 }] }]
  } }));
  assert.deepEqual(sources, before);
  assert.equal(checked.untracked, 1);
  assert.deepEqual(checked.records.map(row => [row.id, row.status, row.currentRevision]),
    [['changed', 'review', 11], ['unchanged', 'unchanged', 20], ['missing', 'unavailable', null]]);
});
