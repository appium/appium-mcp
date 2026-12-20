import {copyFile, mkdir, readdir} from 'node:fs/promises';

// Keep one source of truth for the repository landing page and the npm guides.
await mkdir('docs', {recursive: true});
for (const file of ['README.md', 'LICENSE']) {
  await copyFile('../../' + file, file);
}
for (const file of await readdir('../../docs')) {
  if (file.endsWith('.md')) {
    await copyFile('../../docs/' + file, 'docs/' + file);
  }
}
