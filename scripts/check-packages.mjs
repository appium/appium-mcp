import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const server = read('packages/appium-mcp/package.json');
const registry = read('packages/appium-mcp/server.json');
assert.equal(registry.version, server.version);
assert.equal(registry.packages[0].version, server.version);
assert.equal(registry.packages[0].identifier, server.name);
assert.equal(server.peerDependenciesMeta['@appium/mcp-documentation'].optional, true);
for (const name of [
  '@appium/mcp-images-plugin',
  '@appium/mcp-documentation',
  '@xenova/transformers',
  '@langchain/core',
]) {
  assert.ok(!server.dependencies[name] && !server.optionalDependencies[name], name);
}

for (const name of ['appium-mcp', '@appium/mcp-documentation', '@appium/mcp-images-plugin']) {
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '-w', name, '--dry-run', '--json'], {encoding: 'utf8'}));
  assert.equal(pack.name, name);
  const files = new Set(pack.files.map((file) => file.path));
  const assets = 'src/resources/submodules/';
  const required = ['dist/index.js', 'dist/index.d.ts', 'README.md', 'LICENSE', 'CHANGELOG.md'];
  if (name === server.name) {
    required.push('server.json', 'docs/README.md', 'dist/core.js');
    for (const file of files) {
      assert.ok(!file.startsWith(assets) && !file.startsWith('dist/uploads/'), file);
    }
  } else if (name === '@appium/mcp-images-plugin') {
    required.push('dist/files.js');
    assert.ok(!files.has('dist/tests/plugin.test.js'));
  } else {
    required.push(
      'dist/uploads/documents.json',
      'dist/tools.js',
      assets + 'appium-skills/skills/setup/drivers/setup-uiautomator2/SKILL.md',
      assets + 'appium-skills/contexts/platform/android/profile.md',
    );
    for (const repo of ['appium', 'appium-uiautomator2-driver', 'appium-xcuitest-driver']) {
      required.push(assets + repo + '/README.md');
    }
    assert.ok(!files.has('server.json'));
    execFileSync('npm', ['run', 'index-docs', '-w', name, '--', '--check'], {stdio: 'inherit'});
  }
  for (const file of required) {
    assert.ok(files.has(file), name + ' is missing ' + file);
  }
  console.log(pack.id, pack.unpackedSize, 'bytes');
}

// Exercise the actual CLI and workspace resolution without querying an embedding model.
for (const enabled of [false, true]) {
  const client = new Client({name: 'workspace-test', version: '1'});
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['packages/appium-mcp/dist/index.js', ...(enabled ? ['--plugin', '@appium/mcp-images-plugin'] : [])],
        env: {APPIUM_MCP_DOCS_ENABLED: String(enabled)},
        stderr: 'ignore',
      }),
    );
    const {tools} = await client.listTools();
    for (const name of [
      'appium_documentation_query',
      'appium_skills',
      'images_find_element',
      'images_find_elements',
      'images_click',
      'images_compare',
    ]) {
      assert.equal(
        tools.some((tool) => tool.name === name),
        enabled,
        name,
      );
    }
  } finally {
    await client.close();
  }
}

// A workspace launcher would resolve this relative plugin path from the wrong directory.
const client = new Client({name: 'root-launcher-test', version: '1'});
try {
  await client.connect(
    new StdioClientTransport({
      command: 'npm',
      args: ['--silent', 'start', '--', '--plugin', './packages/appium-mcp/dist/experimental/agent-focused.js'],
      stderr: 'ignore',
    }),
  );
  const {tools} = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === 'appium_agent_snapshot'));
} finally {
  await client.close();
}
