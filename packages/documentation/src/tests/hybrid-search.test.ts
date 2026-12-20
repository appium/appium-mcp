import assert from 'node:assert/strict';
import {test} from 'node:test';

import {Document} from '@langchain/core/documents';

import {buildBM25, fuseResults} from '../hybrid-search.js';
import {hybridModelFor} from '../simple-pdf-indexer.js';

function doc(pageContent: string, filename = 'guide.md') {
  return new Document({pageContent, metadata: {filename, relativePath: filename}});
}

void test('BM25 matches distinct Unicode terms in filenames and content and excludes zero scores', () => {
  const first = doc('Über setup', 'network.md');
  const second = doc('network setup setup');
  const search = buildBM25([first, second, doc('unrelated')]);
  assert.deepEqual(search('NETWORK über network', 2), [first, second]);
  assert.deepEqual(search('setup', 1), [second]);
  assert.deepEqual(search('unknown', 25), []);
  assert.deepEqual(buildBM25([])('empty', 1), []);
});

void test('fusion locks the first ten, counts a chunk once per list and distinguishes paths', () => {
  const primary = Array.from({length: 13}, (_, i) => doc(String(i)));
  const extra = doc('extra');
  const another = doc('extra', 'other.md');
  const fused = fuseResults(primary, [doc('0'), extra, another], [doc('extra')]);
  assert.deepEqual(fused.slice(0, 10), primary.slice(0, 10));
  assert.deepEqual(fused.slice(10), [extra, another, primary[10]]);
  assert.deepEqual(fuseResults(primary, [extra, extra], [another, doc('extra', 'other.md')]).slice(10, 12), [
    extra,
    another,
  ]);
  assert.deepEqual(fuseResults(primary.slice(0, 4), [extra], []), primary.slice(0, 4));
});

void test('hybrid retrieval requires opt-in and a budget beyond the protected prefix', () => {
  const previous = process.env.APPIUM_MCP_DOCS_HYBRID;
  try {
    delete process.env.APPIUM_MCP_DOCS_HYBRID;
    assert.equal(hybridModelFor(25), undefined);
    process.env.APPIUM_MCP_DOCS_HYBRID = 'true';
    assert.equal(hybridModelFor(10), undefined);
    const mini = 'Xenova/all-MiniLM-L6-v2';
    assert.equal(hybridModelFor(25), process.env.SENTENCE_TRANSFORMERS_MODEL === mini ? undefined : mini);
  } finally {
    if (previous === undefined) delete process.env.APPIUM_MCP_DOCS_HYBRID;
    else process.env.APPIUM_MCP_DOCS_HYBRID = previous;
  }
});
