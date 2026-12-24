import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, symlink, truncate, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';

import type {AppiumMcpCore, McpRegistry} from 'appium-mcp/core';

import ImagesPlugin from '../index.js';

const directory = await mkdtemp(join(tmpdir(), 'mcp-images-'));
after(() => rm(directory, {recursive: true, force: true}));
const root = join(directory, 'templates');
await mkdir(root);
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const jpeg = '/9j/4AAQ';
await writeFile(join(root, 'icon.png'), png, 'base64');
await writeFile(join(root, 'screen.jpg'), jpeg, 'base64');

type Result = {isError?: boolean; content: {text: string}[]};
type Tool = {name: string; execute(args: unknown): Promise<Result>};

function setup(driver: unknown) {
  const tools = new Map<string, Tool>();
  const sessions: (string | undefined)[] = [];
  new ImagesPlugin(root).register(
    {
      addTool(tool: Tool) {
        tools.set(tool.name, tool);
      },
    } as unknown as McpRegistry,
    {
      getDriver(id?: string) {
        sessions.push(id);
        return driver;
      },
    } as AppiumMcpCore,
  );
  async function call(name: string, args: object = {imagePath: 'icon.png'}) {
    const tool = tools.get(name);
    assert.ok(tool);
    return await tool.execute(args);
  }
  return {call, sessions};
}

function result(response: Result) {
  assert.ok(!response.isError, response.content[0].text);
  return JSON.parse(response.content[0].text);
}

void test('find and click use -image and the same selected driver', async () => {
  const clicks: string[] = [];
  const {call, sessions} = setup({
    async findElement(using: string, selector: string) {
      assert.equal(using, '-image');
      assert.equal(selector, png);
      return {'element-6066-11e4-a52e-4f735466cecf': 'one'};
    },
    async elementClick(id: string) {
      clicks.push(id);
    },
  });
  assert.deepEqual(result(await call('images_find_element')), {elementId: 'one'});
  assert.deepEqual(clicks, []);
  assert.deepEqual(result(await call('images_click', {sessionId: 'other', imagePath: 'icon.png'})), {elementId: 'one'});
  assert.deepEqual(clicks, ['one']);
  assert.deepEqual(sessions, [undefined, 'other']);
});

void test('multiple results preserve order and support no matches', async () => {
  const {call} = setup({
    elementClick() {},
    async findElements(using: string, selector: string) {
      assert.equal(using, '-image');
      return selector === png ? [{ELEMENT: 'a'}, 'b'] : [];
    },
  });
  assert.deepEqual(result(await call('images_find_elements')), {elements: [{elementId: 'a'}, {elementId: 'b'}]});
  assert.deepEqual(result(await call('images_find_elements', {imagePath: 'screen.jpg'})), {elements: []});
});

void test('comparison defaults to similarity and forwards mode, image order and options', async () => {
  const calls: unknown[][] = [];
  const {call} = setup({
    elementClick() {},
    async compareImages(...args: unknown[]) {
      calls.push(args);
      return {score: 0.95};
    },
  });
  const paths = {firstImagePath: 'screen.jpg', secondImagePath: 'icon.png'};
  assert.deepEqual(result(await call('images_compare', paths)), {score: 0.95});
  const options = {threshold: 0.8};
  result(await call('images_compare', {...paths, mode: 'matchTemplate', options}));
  result(await call('images_compare', {...paths, mode: 'matchFeatures'}));
  assert.deepEqual(calls, [
    ['getSimilarity', jpeg, png, {}],
    ['matchTemplate', jpeg, png, options],
    ['matchFeatures', jpeg, png, {}],
  ]);
  await assert.rejects(call('images_compare', {...paths, mode: 'unknown'}));
});

void test('missing and embedded sessions give setup guidance', async () => {
  for (const [driver, message] of [
    [null, /session/],
    [{click() {}}, /remoteServerUrl/],
  ] as const) {
    const response = await setup(driver).call('images_find_element');
    assert.ok(response.isError);
    assert.match(response.content[0].text, message);
  }
});

void test('invalid responses and protocol errors never report successful clicks', async () => {
  let clicks = 0;
  for (const match of [{error: 'no such element'}, {}, {ELEMENT: 'one'}]) {
    const {call} = setup({
      async findElement() {
        return match;
      },
      async elementClick() {
        clicks++;
        return {error: 'stale element reference'};
      },
    });
    assert.ok((await call('images_click')).isError);
  }
  assert.equal(clicks, 1);
});

void test('the tool does not echo WebDriver request images on failure', async () => {
  const {call} = setup({
    elementClick() {},
    async findElement() {
      throw new Error('Request failed: ' + png);
    },
  });
  const response = await call('images_find_element');
  assert.ok(response.isError);
  assert.ok(!response.content[0].text.includes(png));
});

void test('reject missing, oversized, non-image and out-of-directory files before sending data', async () => {
  const outside = join(directory, 'outside.png');
  await writeFile(outside, png, 'base64');
  await symlink(outside, join(root, 'link.png'));
  await writeFile(join(root, 'invalid.png'), 'not an image');
  await writeFile(join(root, 'large.png'), png, 'base64');
  await truncate(join(root, 'large.png'), 10 * 1024 * 1024 + 1);
  let sent = false;
  const {call} = setup({
    elementClick() {},
    async findElement() {
      sent = true;
      return 'one';
    },
  });
  for (const imagePath of [outside, '../outside.png', 'link.png', 'missing.png', 'invalid.png', 'large.png', '.']) {
    assert.ok((await call('images_find_element', {imagePath})).isError, imagePath);
  }
  assert.equal(sent, false);
});
