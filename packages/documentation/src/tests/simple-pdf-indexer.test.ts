import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, test} from 'node:test';

import {getMarkdownFilesInDirectory, rankCandidates} from '../simple-pdf-indexer.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, {recursive: true, force: true});
    }
  }
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appium-mcp-docs-'));
  tempDirs.push(dir);
  return dir;
}

void describe('getMarkdownFilesInDirectory', () => {
  void test('returns markdown files and excludes appium-skills content', async () => {
    const root = makeTempDir();
    const docsDir = path.join(root, 'docs');
    const skillsDir = path.join(root, 'appium-skills');
    const nestedSkillsDir = path.join(skillsDir, 'skills', 'android');

    fs.mkdirSync(docsDir, {recursive: true});
    fs.mkdirSync(nestedSkillsDir, {recursive: true});
    fs.writeFileSync(path.join(root, 'README.md'), '# Root');
    fs.writeFileSync(path.join(docsDir, 'guide.md'), '# Guide');
    fs.writeFileSync(path.join(docsDir, 'ignore.txt'), 'ignore');
    fs.writeFileSync(path.join(nestedSkillsDir, 'SKILL.md'), '# Skill');

    const markdownFiles = await getMarkdownFilesInDirectory(root);
    const relativeFiles = markdownFiles.map((file) => path.relative(root, file));

    assert.deepEqual(relativeFiles.sort(), ['README.md', 'docs/guide.md']);
  });
});

void describe('rankCandidates', () => {
  const doc = (relativePath: string) => ({metadata: {relativePath, filename: path.basename(relativePath)}});

  void test('promotes a close multi-word filename match without overriding a strong result', () => {
    const first = doc('intro.md');
    const single = doc('server.md');
    const guide = doc('server-logs.md');
    assert.deepEqual(
      rankCandidates('SERVER logs', [
        [first, 0.9],
        [single, 0.8],
        [guide, 0.78],
      ]),
      [first, guide, single],
    );
    assert.deepEqual(
      rankCandidates('server server md', [
        [first, 0.8],
        [guide, 0.78],
      ]),
      [first, guide],
    );
  });

  void test('keeps pairs together but makes room for other paths when one file dominates', () => {
    const a = doc('a/index.md');
    const b = doc('b/index.md');
    const extra = doc('c/index.md');
    assert.deepEqual(
      rankCandidates('', [
        [a, 0.9],
        [a, 0.88],
        [b, 0.87],
      ]),
      [a, a, b],
    );
    assert.deepEqual(
      rankCandidates('', [
        [a, 0.9],
        [a, 0.88],
        [b, 0.87],
        [a, 0.86],
        [extra, 0.6],
      ]),
      [a, b, a, a, extra],
    );
  });

  void test('preserves ties, missing metadata and the tail outside the default window', () => {
    const docs = Array.from({length: 25}, (_, id) => ({metadata: {id}}));
    const tail = doc('server-logs.md');
    const matches: [{metadata: Record<string, unknown>}, number][] = docs.map((d) => [d, 0.7]);
    assert.deepEqual(rankCandidates('server logs', [...matches, [tail, 0.69]]), [...docs, tail]);
    assert.deepEqual(rankCandidates('empty', []), []);
  });
});
