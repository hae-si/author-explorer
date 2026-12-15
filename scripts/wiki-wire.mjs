import { gzipSync, gunzipSync } from 'node:zlib';
import { validateGraph } from '../src/graph-format.js';

export function encodeWikiGraph(graph) {
  const json = JSON.stringify(graph);
  if (Buffer.byteLength(json) <= 1_000_000) return graph;
  const encoded = {
    encoding: 'gzip+base64',
    snapshot: graph.manifest.id,
    payload: gzipSync(json).toString('base64')
  };
  if (encoded.payload.length > 1_000_000) throw Error('Wiki snapshot exceeds the page size budget');
  return encoded;
}

export function decodeWikiGraph(data) {
  if (data?.encoding !== 'gzip+base64') return validateGraph(data);
  const graph = validateGraph(JSON.parse(gunzipSync(Buffer.from(data.payload, 'base64'), {
    maxOutputLength: 32_000_000
  }).toString('utf8')));
  if (graph.manifest.id !== data.snapshot) throw Error('Wiki snapshot ID mismatch');
  return graph;
}
