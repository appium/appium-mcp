#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  chunkMarkdownFile,
  getMarkdownFilesInDirectory,
  indexMarkdown,
  indexAllMarkdownFiles,
} from '../simple-pdf-indexer.js';

// Generate the release corpus without downloading a model or persisting a partial index.
async function packagedIndex(check: boolean) {
  const root = 'src/resources/submodules';
  const files = await getMarkdownFilesInDirectory(root);
  for (const repo of ['appium', 'appium-uiautomator2-driver', 'appium-xcuitest-driver']) {
    if (!files.some((file) => file.startsWith(path.join(root, repo) + path.sep))) {
      throw new Error('Missing Markdown for ' + repo + '. Initialize the documentation submodules first.');
    }
  }
  const documents = [];
  for (const file of files) {
    for (const {pageContent, metadata} of await chunkMarkdownFile(root, file)) {
      documents.push({pageContent, metadata});
    }
  }
  const corpus = JSON.stringify(documents, null, 2) + '\n';
  for (const target of ['src/uploads/documents.json', 'dist/uploads/documents.json']) {
    if (check) {
      if (fs.readFileSync(target, 'utf8') !== corpus) {
        throw new Error(
          target + ' is stale. Run npm run index-docs -w @appium/mcp-documentation and commit the source index.',
        );
      }
    } else {
      fs.writeFileSync(target, corpus);
    }
  }
  console.log(`${check ? 'Checked' : 'Generated'} ${documents.length} chunks from ${files.length} files`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (!args.length || args[0] === '--check') {
    await packagedIndex(args[0] === '--check');
    return;
  }
  const markdownPath = path.resolve(process.cwd(), args[0]);
  const indexSingleFile = fs.statSync(markdownPath).isFile();
  let chunkSize = 2500; // Default chunk size
  let chunkOverlap = 200; // Default overlap
  if (args.length > 1 && !isNaN(Number(args[1]))) {
    chunkSize = Number(args[1]);
    console.log(`Using chunk size: ${chunkSize}`);
  }

  if (args.length > 2 && !isNaN(Number(args[2]))) {
    chunkOverlap = Number(args[2]);
    console.log(`Using overlap: ${chunkOverlap}`);
  }

  console.log('Using sentence-transformers embeddings (no API key required)');

  console.log('Starting simplified documentation indexing process with in-memory vector store...');

  try {
    if (indexSingleFile) {
      console.log(`Indexing single Markdown file: ${markdownPath}`);
      await indexMarkdown(markdownPath, chunkSize, chunkOverlap);
      console.log('Documentation indexing completed successfully');
    } else {
      console.log(`Indexing all Markdown files in directory: ${markdownPath}`);
      const indexedFiles = await indexAllMarkdownFiles(markdownPath, chunkSize, chunkOverlap);
      console.log(`Documentation indexing completed successfully for ${indexedFiles.length} Markdown files`);
    }
    process.exit(0);
  } catch (error: any) {
    console.error('Documentation indexing failed:', error);
    process.exit(1);
  }
}

void main();
