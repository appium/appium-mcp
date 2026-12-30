import {z} from 'zod';

import {adapterFor} from '../drivers/adapter.js';
import {useToolAdapter} from '../drivers/observation.js';
import type {AppiumMcpPlugin, McpRegistry, AppiumMcpCore, ToolCallContext, ToolCallResult} from '../plugin.js';
import type {SessionInfo} from '../session-store.js';
import {createChromiumSession} from '../session/create.js';
import {errorResult, textResult, toolErrorMessage} from '../tools/tool-response.js';
import {capture, recordable, Recording} from './cdp-recording.js';
import {runCdpBatch} from './cdp-runtime.js';
import {generateCdpScript} from './cdp-script.js';

const selector = z.string().min(1).max(2048);
const step = z.union([
  z.strictObject({action: z.literal('buttons')}),
  z.strictObject({action: z.enum(['click', 'text']), selector}),
]);
const sessionId = z.string().min(1).optional();
const run = z.strictObject({
  sessionId,
  url: z
    .url({protocol: /^https?$/})
    .max(8192)
    .refine((value) => {
      const parsed = new URL(value);
      return !parsed.username && !parsed.password;
    }, 'Use a URL without credentials')
    .optional(),
  steps: z.array(step).min(1).max(30),
});
const scripts = z.strictObject({sessionId, action: z.enum(['generate', 'clear'])});
const chrome = z.object({'goog:chromeOptions': z.object({debuggerAddress: z.string()})});

function current(core: Pick<AppiumMcpCore, 'getSessionInfo'>, id?: string) {
  const session = core.getSessionInfo(id);
  if (!session || session.isDeletingSession) {
    throw new Error('Select a live Appium Chrome session first.');
  }
  if (
    session.remoteServerUrl &&
    !['localhost', '127.0.0.1', '[::1]'].includes(new URL(session.remoteServerUrl).hostname)
  ) {
    throw new Error('CDP requires an Appium server on this host.');
  }
  const automation = session.metadata.automationName?.toLowerCase();
  if (
    !['chromium', 'uiautomator2'].includes(automation ?? '') ||
    session.metadata.capabilities.browserName?.toLowerCase() !== 'chrome'
  ) {
    throw new Error('Use browserName Chrome with Chromium or UiAutomator2.');
  }
  return session;
}

export default class CdpPlugin implements AppiumMcpPlugin {
  readonly name = 'appium-mcp/experimental/cdp';
  readonly version = '0.2.0';
  private history = new WeakMap<SessionInfo, Recording>();
  private pending = new WeakMap<ToolCallContext, () => void>();
  private busy = new WeakSet<SessionInfo>();

  private recording(session: SessionInfo) {
    let history = this.history.get(session);
    if (!history) {
      history = new Recording();
      this.history.set(session, history);
    }
    return history;
  }

  async beforeCall(ctx: ToolCallContext) {
    if (!recordable(ctx.toolName, ctx.args.action)) {
      return;
    }
    let session: SessionInfo;
    try {
      session = current(ctx.session, typeof ctx.args.sessionId === 'string' ? ctx.args.sessionId : undefined);
    } catch {
      // Non-Chrome sessions use the ordinary tool unchanged.
      return;
    }
    if (this.busy.has(session)) {
      return {...errorResult('Wait for the current CDP operation to finish.'), isError: true};
    }
    const {adapter, commit} = capture(
      this.recording(session),
      ctx.toolName,
      adapterFor(session.driver),
      ctx.args.action,
    );
    useToolAdapter(ctx, session.driver, adapter);
    this.pending.set(ctx, commit);
  }

  async afterCall(ctx: ToolCallContext, result: ToolCallResult) {
    const commit = this.pending.get(ctx);
    this.pending.delete(ctx);
    if (commit && !result.isError) {
      commit();
    }
    if (ctx.toolName === 'appium_generate_tests' && !result.isError) {
      return {
        ...result,
        content: [
          ...result.content,
          {
            type: 'text' as const,
            text: 'For Chrome, mix appium_cdp and Appium tools in one session. Find elements before using them. Generate with appium_cdp_script action=generate before deleting the session. Save the returned WebdriverIO module as replay.mjs. Provide typed inputs via APPIUM_INPUT_1, APPIUM_INPUT_2, etc.',
          },
        ],
      };
    }
  }

  register(registry: McpRegistry, core: AppiumMcpCore) {
    registry.addTool({
      name: 'appium_cdp_start_chromium',
      description:
        'Start a local headless desktop Chrome session. Select or delete it with appium_session_management. For Android use normal session creation with browserName Chrome.',
      parameters: z.strictObject({}),
      annotations: {readOnlyHint: false, idempotentHint: false},
      execute: async () => {
        try {
          return textResult(JSON.stringify({sessionId: await createChromiumSession()}));
        } catch (error) {
          return errorResult(toolErrorMessage(error));
        }
      },
    });
    registry.addTool({
      name: 'appium_cdp',
      description:
        'Experimental. Optionally navigate via Appium, then inspect button names, read text or click CSS selectors in the current Chrome tab via CDP. Successful batches retain URLs and selectors for appium_cdp_script. Avoid secrets.',
      parameters: run,
      annotations: {readOnlyHint: false, idempotentHint: false},
      execute: async (input) => {
        try {
          const {sessionId: id, ...batch} = run.parse(input);
          const session = current(core, id);
          if (this.busy.has(session)) {
            throw new Error('CDP operation already running.');
          }
          this.busy.add(session);
          try {
            const history = this.recording(session);
            if (history.batches >= 100 || history.entries.length >= 500) {
              throw new Error('Generate and clear the CDP recording before continuing.');
            }
            const adapter = adapterFor(session.driver);
            const getHandle = adapter.getChromeWindowHandle ?? adapter.getWindowHandle;
            if (!adapter.getChromeCapabilities || !getHandle || !adapter.navigateBrowser) {
              throw new Error('CDP is unavailable for this driver.');
            }
            const caps = chrome.safeParse(await adapter.getChromeCapabilities());
            if (!caps.success) {
              throw new Error('No debuggerAddress returned by ChromeDriver.');
            }
            if (batch.url) {
              await adapter.navigateBrowser(batch.url);
            }
            const values = await runCdpBatch(
              caps.data['goog:chromeOptions'].debuggerAddress,
              await getHandle(),
              batch.steps,
            );
            history.entries.push(batch);
            history.batches++;
            return textResult(
              JSON.stringify({values, recordedBatches: history.batches, recordedCalls: history.entries.length}),
            );
          } finally {
            this.busy.delete(session);
          }
        } catch (error) {
          return errorResult(toolErrorMessage(error));
        }
      },
    });
    registry.addTool({
      name: 'appium_cdp_script',
      description:
        'Generate one WebdriverIO .mjs script from Appium interactions and CDP batches in execution order, or clear this session recording. Typed inputs use numbered APPIUM_INPUT_* variables.',
      parameters: scripts,
      annotations: {readOnlyHint: false, openWorldHint: false},
      execute: async (input) => {
        try {
          const args = scripts.parse(input);
          const session = current(core, args.sessionId);
          if (this.busy.has(session)) {
            throw new Error('CDP operation already running.');
          }
          if (args.action === 'clear') {
            this.history.delete(session);
            return textResult('CDP recording cleared.');
          }
          const history = this.recording(session);
          if (history.gap) {
            return errorResult(history.gap + ' Clear and re-record before generating.');
          }
          return textResult(
            generateCdpScript(
              session.metadata.automationName?.toLowerCase() === 'uiautomator2',
              history.entries,
              history.inputs,
            ),
          );
        } catch (error) {
          return errorResult(toolErrorMessage(error));
        }
      },
    });
  }
}
