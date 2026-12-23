import assert from 'node:assert/strict';
import {test} from 'node:test';

import {Document} from '@langchain/core/documents';

import {SupportingChunks} from '../supporting-chunks.js';

function chunk(pageContent: string, filename = 'guide.md', headerPath = '') {
  return new Document({pageContent, metadata: {filename, relativePath: filename, headerPath}});
}

const dense = Array.from({length: 60}, (_, i) => chunk(`reference ${i}`));

void test('adds rare terms with filename evidence without changing the leading hits or budget', () => {
  const special = chunk('Acme hardware', 'adapters.md');
  const support = new SupportingChunks([...dense, special]);
  const hits = dense.slice(0, 10);
  const result = support.augment('Acme adapter', hits);
  assert.deepEqual(result, [...hits.slice(0, 5), special, ...hits.slice(5, 9)]);
  assert.deepEqual(support.augment('Acme alone', hits), hits);
  assert.deepEqual(support.augment('reference adapter', hits), hits);
  assert.deepEqual(support.augment('Acme adapter', hits.slice(0, 3)), hits.slice(0, 3));
});

void test('promotes a distinctive phrase in a heading once, including contracted negatives', () => {
  const section = chunk('## Cannot connect', 'network.md', '## Cannot connect');
  const support = new SupportingChunks([...dense, section]);
  const matches = [...dense.slice(0, 8), section];
  const result = support.augment("can't connect", matches);
  assert.equal(result[5], section);
  assert.equal(result.length, matches.length);
  assert.equal(new Set(result).size, result.length);
});

void test('recovers a split parent heading only across adjacent chunks of the same file', () => {
  const parent = chunk('## Configure\nDescription');
  const child = chunk('Arguments', 'guide.md', '## Configure > ### Options');
  const matches = [child, ...dense.slice(0, 9)];
  const support = new SupportingChunks([parent, child, ...dense]);
  assert.equal(support.augment('options', matches)[5], parent);
  for (const docs of [
    [chunk('## Configure', 'other.md'), child],
    [parent, dense[0], child],
  ]) {
    assert.deepEqual(new SupportingChunks(docs).augment('options', matches), matches);
  }
});
