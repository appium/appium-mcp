import type {AppiumMcpCore, AppiumMcpPlugin, McpRegistry} from 'appium-mcp/core';
import {z} from 'zod';

import pkg from '../package.json' with {type: 'json'};
import {loadImage} from './files.js';

type RemoteDriver = Extract<ReturnType<AppiumMcpCore['getDriver']>, {elementClick: unknown}>;
const sessionId = z.string().min(1).optional().describe('Remote session ID. Defaults to the active session.');
const imagePath = z.string().min(1).describe('PNG or JPEG path relative to APPIUM_MCP_IMAGES_DIR.');
const find = z.object({imagePath, sessionId});
const compare = z.object({
  firstImagePath: imagePath,
  secondImagePath: imagePath,
  mode: z.enum(['getSimilarity', 'matchTemplate', 'matchFeatures']).default('getSimilarity'),
  options: z.record(z.string(), z.unknown()).optional().describe('Appium comparison options for the selected mode.'),
  sessionId,
});

// The WebDriver client can resolve a command with a protocol error instead of rejecting.
function checked(value: unknown): unknown {
  if (value && typeof value === 'object' && 'error' in value && typeof value.error === 'string') {
    throw new Error(value.error);
  }
  return value;
}

function element(value: unknown) {
  checked(value);
  const record = value as Record<string, unknown> | null;
  const elementId =
    typeof value === 'string' ? value : (record?.['element-6066-11e4-a52e-4f735466cecf'] ?? record?.ELEMENT);
  if (typeof elementId !== 'string' || !elementId) {
    throw new Error('Appium returned an invalid image element.');
  }
  return {elementId};
}

async function run(core: AppiumMcpCore, id: string | undefined, action: (driver: RemoteDriver) => Promise<unknown>) {
  try {
    const driver = core.getDriver(id);
    if (!driver) {
      throw new Error('No matching session. Create or attach a remote Appium session first.');
    }
    if (!('elementClick' in driver)) {
      throw new Error('Use remoteServerUrl to connect to Appium started with --use-plugins=images.');
    }
    const result = await action(driver);
    return {content: [{type: 'text' as const, text: JSON.stringify(result)}]};
  } catch (error) {
    // WebDriver errors can contain the entire request, including base64 images.
    const message = error instanceof Error ? error.message : 'Image command failed';
    const text = message.replace(/[A-Za-z0-9+/]{80,}={0,2}/g, '[image]').slice(0, 500);
    return {isError: true, content: [{type: 'text' as const, text}]};
  }
}

export default class ImagesPlugin implements AppiumMcpPlugin {
  readonly name = pkg.name;
  readonly version = pkg.version;

  constructor(private readonly directory = process.env.APPIUM_MCP_IMAGES_DIR || 'templates') {}

  register(registry: McpRegistry, core: AppiumMcpCore): void {
    const load = (path: string) => loadImage(this.directory, path);
    for (const [name, description] of [
      ['images_find_element', 'Find the first image match. Pass elementId as elementUUID to interaction tools.'],
      [
        'images_find_elements',
        'Find all image matches. Returns elements with elementId, or an empty array of elements.',
      ],
      ['images_click', 'Find and click the first image match in the same session.'],
    ] as const) {
      registry.addTool({
        name,
        description: description + ' Requires a remote Appium session with the images plugin.',
        parameters: find,
        annotations: {readOnlyHint: name !== 'images_click'},
        execute: async (input) => {
          const args = find.parse(input);
          return run(core, args.sessionId, async (driver) => {
            const template = await load(args.imagePath);
            if (name === 'images_find_elements') {
              const matches = checked(await driver.findElements('-image', template));
              if (!Array.isArray(matches)) {
                throw new Error('Appium returned an invalid image element list.');
              }
              return {elements: matches.map(element)};
            }
            const match = element(await driver.findElement('-image', template));
            if (name === 'images_click') {
              checked(await driver.elementClick(match.elementId));
            }
            return match;
          });
        },
      });
    }

    registry.addTool({
      name: 'images_compare',
      description:
        'Compare two images via a remote Appium images plugin. Use equal sizes for getSimilarity, or put the full image first for matchTemplate.',
      parameters: compare,
      annotations: {readOnlyHint: true},
      execute: async (input) => {
        const args = compare.parse(input);
        return run(core, args.sessionId, async (driver) => {
          const [first, second] = await Promise.all([load(args.firstImagePath), load(args.secondImagePath)]);
          return checked(await driver.compareImages(args.mode, first, second, args.options ?? {}));
        });
      },
    });
  }
}
