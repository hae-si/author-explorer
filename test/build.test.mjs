import assert from 'node:assert/strict';
import test from 'node:test';
import { escapeAttribute, mountWikitext, wikiAssetBase } from '../scripts/build.mjs';
import { compressSnapshot } from '../scripts/wiki-wire.mjs';
import { decodeWikiGraph } from '../src/wiki-data.js';
import { validateFangames } from '../src/fangame-view.js';
import fan from '../data/fangames.json' with { type: 'json' };

test('supplementary data pages round-trip and reject mismatched batches', async () => {
  const payload = compressSnapshot(fan, fan.checked);
  assert.ok(Buffer.byteLength(JSON.stringify(payload)) < 1_000_000);
  const decoded = await decodeWikiGraph(payload, validateFangames);
  assert.deepEqual(decoded, fan);
  await assert.rejects(decodeWikiGraph({ ...payload, snapshot: 'wrong' }, validateFangames), /ID mismatch/);
});

test('mount.wikitext keeps its default markup when no wiki asset base is configured', () => {
  const plain = mountWikitext();
  assert.equal(plain,
    '<div id="author-explorer">正在加载梦日记派生作者关系图。若画布未出现，可查看[[梦2记作者关系图/数据.json|当前快照]]与[['
    + '梦2记作者关系图/许可|署名和许可]]。</div>\n[[Category:作者关系图挂载]]\n');
  assert.equal(plain.includes('data-asset-base'), false);
  assert.equal(mountWikitext('   '), plain);
  assert.equal(wikiAssetBase({}), '');
  assert.equal(wikiAssetBase({ AUTHOR_EXPLORER_WIKI_ASSET_BASE: '   ' }), '');
  assert.equal(wikiAssetBase({ AUTHOR_EXPLORER_WIKI_ASSET_BASE: '  https://example.org/author-explorer/  ' }),
    'https://example.org/author-explorer/');
});

test('mount.wikitext exposes an escaped data-asset-base when configured', () => {
  const markup = mountWikitext('https://example.org/author-explorer/');
  assert.match(markup,
    /^<div id="author-explorer" data-asset-base="https:\/\/example\.org\/author-explorer\/">正在加载/);
  assert.match(markup, /\[\[Category:作者关系图挂载\]\]\n$/);
  const escaped = mountWikitext('https://example.org/a&b/"x"<y>');
  assert.match(escaped, /data-asset-base="https:\/\/example\.org\/a&amp;b\/&quot;x&quot;&lt;y&gt;"/);
  assert.equal(escapeAttribute('&<>"'), '&amp;&lt;&gt;&quot;');
});
