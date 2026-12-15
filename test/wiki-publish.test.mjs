import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGraph } from '../scripts/model.mjs';
import { dataPage, validateGraph } from '../src/graph-format.js';
import { publishSnapshot, wikiClient } from '../scripts/wiki-publish.mjs';

const currentGraph = buildGraph(JSON.parse(readFileSync(new URL('../data/pilot.json', import.meta.url), 'utf8')));
const backupGraph = structuredClone(currentGraph);
backupGraph.manifest.id = 'test-previous';
const credentials = { username: 'review@bot', password: 'mock-secret' };

function fixture() {
  let head = 11;
  const history = new Map([[10, backupGraph], [11, currentGraph]]);
  const calls = [];
  const client = wikiClient({ fetcher: async (url, options) => {
    const params = options.body ?? url.searchParams;
    const action = params.get('action');
    calls.push({ action, params, headers: options.headers });
    const revision = Number(params.get('revids')) || head;
    const headers = {};
    let value;
    if (action === 'login') {
      assert.equal(params.get('lgname'), credentials.username);
      assert.equal(params.get('lgpassword'), credentials.password);
      assert.equal(params.get('lgtoken'), 'LOGIN');
      assert.match(options.headers.Cookie, /session=logged-out/);
      headers['Set-Cookie'] = 'session=logged-in; Path=/; HttpOnly';
      value = { login: { result: 'Success' } };
    } else if (action === 'edit') {
      assert.equal(params.get('title'), dataPage);
      assert.match(options.headers.Cookie, /session=logged-in/);
      assert.equal(params.get('token'), 'CSRF');
      assert.equal(params.get('assert'), 'user');
      assert.equal(params.get('nocreate'), '1');
      if (Number(params.get('baserevid')) !== head) value = { error: { code: 'editconflict' } };
      else {
        head++;
        history.set(head, JSON.parse(params.get('text')));
        value = { edit: { result: 'Success', newrevid: head } };
      }
    } else if (params.get('meta') === 'tokens') {
      if (params.get('type') === 'login') {
        headers['Set-Cookie'] = 'session=logged-out; Path=/; HttpOnly';
        value = { query: { tokens: { logintoken: 'LOGIN' } } };
      } else value = { query: { tokens: { csrftoken: 'CSRF' } } };
    } else value = { query: { pages: [{ title: dataPage, revisions: [{
      revid: revision,
      slots: { main: { contentmodel: 'json', content: JSON.stringify(history.get(revision)) } }
    }] }] } };
    return Response.json(value, { headers });
  } });
  return { calls, client, history, advance: () => { history.set(++head, currentGraph); } };
}

test('dry run and unchanged checks use public reads only', async () => {
  const { calls, client } = fixture();
  assert.equal((await publishSnapshot({ request: client, graph: backupGraph })).outcome, 'dry-run');
  assert.equal((await publishSnapshot({ request: client, graph: currentGraph, apply: true })).outcome, 'unchanged');
  assert.deepEqual(calls.map(call => call.action), ['query', 'query']);
});

test('publishes with revision guard and verifies the new content, then rolls back', async () => {
  const { calls, client, history } = fixture();
  const changed = structuredClone(currentGraph);
  changed.manifest.id = 'test-next';
  const published = await publishSnapshot({ request: client, graph: changed, apply: true, credentials });
  assert.equal(published.revision, 12);
  assert.equal(published.baseRevision, 11);
  const rollback = await publishSnapshot({ request: client, rollback: 11, apply: true, credentials });
  assert.equal(rollback.outcome, 'rolled-back');
  assert.equal(rollback.revision, 13);
  assert.equal(JSON.stringify(history.get(13)), JSON.stringify(history.get(11)));
  assert.ok(calls.some(call => call.params.get('revids') === '13'));
});

test('a concurrent edit is rejected without overwriting newer data', async () => {
  const { client, advance, history } = fixture();
  const request = (params, method) => {
    if (params.action === 'edit') advance();
    return client(params, method);
  };
  await assert.rejects(
    publishSnapshot({ request, graph: backupGraph, apply: true, credentials }), /editconflict/
  );
  assert.equal(history.size, 3);
  assert.equal(history.get(12).manifest.id, currentGraph.manifest.id);
});

test('malformed data is rejected before authentication or writes', async () => {
  const { calls, client } = fixture();
  const broken = structuredClone(currentGraph);
  broken.evidence[broken.links[0].evidence[0]].sources[0].url = 'javascript:alert(1)';
  assert.throws(() => validateGraph(broken), /Invalid published evidence/);
  await assert.rejects(publishSnapshot({ request: client, graph: broken, apply: true, credentials }));
  assert.deepEqual(calls.map(call => call.action), ['query']);
});
