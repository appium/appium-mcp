import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

import {z} from 'zod';

import type {AppiumMcpCore, McpRegistry} from '../plugin.js';
import type {SessionInfo} from '../session-store.js';
import {DEFAULT_LONG_PRESS_DURATION_MS} from '../tools/gestures/handlers/tap.js';
import {errorResult, noActiveDriverSessionResult, textResult} from '../tools/tool-response.js';
import {
  performRefActions,
  pinchScale,
  shortHoldMs,
  type AgentDriver,
  type AgentAction,
  type NativeAction,
} from './agent-action.js';
import AgentFocusedPlugin from './agent-focused.js';
import {observationDevice, observationScope} from './agent-ui.js';
import type {Screen} from './observation.js';
import {readObservation} from './screen-reader.js';
import {nativePlatform, actionTarget, inspectAction, type ActionRecorder, type ActionTarget} from './tap-locator.js';

const limit = 32;
const label = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u);
const digest = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
const tap = z.strictObject({action: z.literal('tap'), target: digest});
const recordedStep = z.discriminatedUnion('action', [
  tap,
  z.strictObject({action: z.literal('double_tap'), target: digest}),
  z.strictObject({
    action: z.literal('long_press'),
    target: digest,
    durationMs: z.union([z.literal(shortHoldMs), z.literal(DEFAULT_LONG_PRESS_DURATION_MS)]),
  }),
  z.strictObject({action: z.literal('pinch_zoom'), target: digest, scale: pinchScale}),
  z.strictObject({action: z.literal('drag'), target: digest, destination: digest}),
]);
type RecordedStep = z.infer<typeof recordedStep>;
const recipe = z
  .strictObject({
    version: z.union([z.literal(2), z.literal(3)]),
    platform: z.enum(['ios', 'android']),
    nonce: z.string().regex(/^[A-Za-z0-9_-]{22}$/u),
    complete: z.literal(true),
    steps: z.array(recordedStep).min(1).max(limit),
    visibleTextTag: digest,
    seal: digest,
  })
  .refine(({version, steps}) => version === versionFor(steps));

function versionFor(steps: RecordedStep[]): 2 | 3 {
  return steps.every(({action}) => action === 'tap') ? 2 : 3;
}
type Recipe = z.infer<typeof recipe>;
type Payload = Omit<Recipe, 'seal'>;

function recordingKey() {
  const value = process.env.APPIUM_MCP_RECORDING_KEY;
  if (value === undefined) {
    return randomBytes(32);
  }
  if (!/^[a-fA-F0-9]{64}$/u.test(value)) {
    throw new Error('APPIUM_MCP_RECORDING_KEY must contain 64 hex digits.');
  }
  return Buffer.from(value, 'hex');
}

// Bind tags to a single recording and position. No label dictionary is retained.
function tag(key: Buffer, nonce: string, ...parts: (string | number | boolean | null)[]) {
  return createHmac('sha256', key)
    .update(JSON.stringify(['appium-mcp-v2', nonce, ...parts]))
    .digest('base64url');
}
function targetTag(key: Buffer, nonce: string, index: number, target: ActionTarget, endpoint: string) {
  const {role, source, value, identifier, display, checked} = target;
  // A unique label can now point at a different control or the opposite toggle state.
  return tag(key, nonce, endpoint, index, role, source, value, identifier ?? null, display, checked ?? null);
}
function encodeStep(key: Buffer, state: Capture, step: NativeAction<ActionTarget>): RecordedStep {
  const encode = (target: ActionTarget, endpoint: string) =>
    targetTag(key, state.nonce, state.steps.length, target, endpoint);
  const target = encode(step.target, step.action);
  if (step.action === 'drag') {
    return {action: 'drag', target, destination: encode(step.destination, 'drag.destination')};
  }
  return recordedStep.parse({...step, target});
}

function seal(key: Buffer, record: Payload) {
  if (record.version === 3) {
    // Bind every field independently of JSON object key order.
    return tag(
      key,
      record.nonce,
      'complete-v3',
      record.platform,
      ...record.steps.map((step) => JSON.stringify(step, Object.keys(step).sort())),
      record.visibleTextTag,
    );
  }
  return tag(
    key,
    record.nonce,
    'complete-with-state',
    record.platform,
    ...record.steps.map((step) => step.target),
    record.visibleTextTag,
  );
}

const parameters = z.strictObject({
  sessionId: z.string().optional(),
  action: z.enum(['start', 'stop', 'export', 'clear', 'replay']),
  visibleText: label.optional().describe('Stop: exact status text required in the latest snapshot.'),
  record: recipe.optional().describe('Replay: a complete v2 or v3 export.'),
});

interface Capture {
  running: boolean;
  failed: boolean;
  nonce: string;
  platform: Recipe['platform'];
  steps: Recipe['steps'];
  visibleTextTag?: string;
}

const json = (value: unknown) => textResult(JSON.stringify(value));

/** Focused catalog with one session-local recorder. No trace samples or disk persistence. */
export default class AgentRecordingPlugin extends AgentFocusedPlugin {
  readonly #key = recordingKey();
  private readonly recordings = new WeakMap<SessionInfo, Capture>();
  protected override activeRecorder(session: SessionInfo): ActionRecorder | undefined {
    const state = this.recordings.get(session);
    if (!state?.running) {
      return;
    }
    return {
      get failed() {
        return state.failed;
      },
      invalidate: () => {
        state.failed = true;
      },
      append: (step) => {
        if (state.failed || state.steps.length >= limit) {
          state.failed = true;
          return;
        }
        state.steps.push(encodeStep(this.#key, state, step));
      },
    };
  }
  override getToolAllowlist() {
    return [...super.getToolAllowlist(), /^appium_agent_recording$/];
  }
  override register(registry: McpRegistry, core: AppiumMcpCore) {
    super.register(registry, core);
    registry.addTool({
      name: 'appium_agent_recording',
      description:
        'Record native tap, double_tap, long_press, drag and pinch_zoom refs without saving labels. Start, stop with visibleText, export or clear. Replay a trusted complete export once on a reset app. Inspect on error.',
      annotations: {readOnlyHint: false, idempotentHint: false},
      parameters,
      execute: async (args) => {
        const {sessionId, action, visibleText, record} = parameters.parse(args);
        const session = core.getSessionInfo(sessionId);
        if (!session || session.isDeletingSession) {
          return noActiveDriverSessionResult(sessionId);
        }
        if (this.isObserving(session)) {
          return errorResult('Session busy.');
        }
        if ((visibleText !== undefined && action !== 'stop') || (record !== undefined && action !== 'replay')) {
          return errorResult('Use visibleText only with stop and record only with replay.');
        }
        const states = this.recordings;
        const state = states.get(session);
        if (action === 'clear') {
          states.delete(session);
          return json({cleared: true});
        }
        const device = observationDevice(session, undefined);
        const platform = nativePlatform(device);
        if (!platform) {
          return errorResult('Native iOS or Android required.');
        }
        if (action === 'start') {
          if (state) {
            return errorResult('Clear the previous recording first.');
          }
          states.set(session, {
            running: true,
            failed: false,
            platform,
            nonce: randomBytes(16).toString('base64url'),
            steps: [],
          });
          return json({running: true});
        }
        if (action === 'replay') {
          if (
            !record ||
            state?.running ||
            record.platform !== platform ||
            !timingSafeEqual(Buffer.from(record.seal), Buffer.from(seal(this.#key, record)))
          ) {
            return errorResult('Expected a complete matching native recording and idle recorder.');
          }
          return this.withObservation(core, session, async (isCurrent) => {
            const scope = observationScope(session, undefined, isCurrent);
            if (scope.desktop) {
              return errorResult('Native context required.');
            }
            return replay(record, device, scope.checkScope, this.#key);
          });
        }
        if (!state) {
          return errorResult('No recording.');
        }
        if (action === 'stop') {
          return this.stop(session, state, visibleText);
        }
        return this.exportRecord(state);
      },
    });
  }

  private stop(session: SessionInfo, state: Capture, visibleText?: string) {
    if (!state.running || !visibleText) {
      return errorResult('Stop requires an active recording and visibleText.');
    }
    state.running = false;
    if (!state.steps.length || !this.latestSnapshot(session)?.staticText?.has(visibleText)) {
      state.failed = true;
    }
    if (!state.failed) {
      state.visibleTextTag = tag(this.#key, state.nonce, 'visibleText', visibleText);
    }
    return json({complete: !state.failed, completed: state.steps.length});
  }
  private exportRecord(state: Capture) {
    if (state.running) {
      return errorResult('Stop before export.');
    }
    const data = {version: versionFor(state.steps), platform: state.platform, nonce: state.nonce, steps: state.steps};
    if (state.failed || !state.visibleTextTag) {
      return json({...data, complete: false});
    }
    const payload: Payload = {...data, complete: true, visibleTextTag: state.visibleTextTag};
    return json({...payload, seal: seal(this.#key, payload)});
  }
}

function resolveStep(
  device: AgentDriver,
  screen: Screen,
  key: Buffer,
  nonce: string,
  index: number,
  step: RecordedStep,
): AgentAction {
  const resolve = (expected: string, endpoint: string) => {
    const matches = screen.controls.flatMap((control, ref) => {
      const target = actionTarget(device, control, true);
      return target && targetTag(key, nonce, index, target, endpoint) === expected ? [ref] : [];
    });
    if (matches.length !== 1) {
      throw new Error('Expected one control');
    }
    return matches[0];
  };
  const ref = resolve(step.target, step.action);
  switch (step.action) {
    case 'drag':
      return {action: step.action, ref, toRef: resolve(step.destination, 'drag.destination')};
    case 'pinch_zoom':
      return {action: step.action, ref, scale: step.scale};
    default:
      return {action: step.action, ref};
  }
}

async function replay(record: Recipe, device: AgentDriver, checkScope: () => Promise<void>, key: Buffer) {
  const progress = {completed: 0, stage: 'No action dispatched'};
  let beforeTap: Screen | undefined;
  try {
    for (const step of record.steps) {
      progress.stage = 'Next action not dispatched';
      await checkScope();
      // Use the same bounded transition read as ordinary Android ref taps.
      const {screen} = await readObservation(device, checkScope, progress, {
        inputRefs: false,
        beforeTap,
        lastAction: record.steps[progress.completed - 1]?.action,
      });
      await checkScope();
      const action = resolveStep(device, screen, key, record.nonce, progress.completed, step);
      await performRefActions(
        device,
        [action],
        screen.controls,
        checkScope,
        progress,
        step.action === 'long_press' ? step.durationMs : undefined,
        {
          async inspect(binding, index) {
            if (!(await inspectAction(device, binding, index, 'record')).verified) {
              throw new Error('Unverified action');
            }
          },
        },
      );
      beforeTap = screen;
    }
    progress.stage = 'Final visible text unconfirmed';
    for (const wait of [0, 180, 360]) {
      if (wait) {
        await delay(wait);
      }
      await checkScope();
      const {screen} = await readObservation(device, checkScope, progress, {inputRefs: false});
      await checkScope();
      for (const value of screen.staticText ?? []) {
        if (tag(key, record.nonce, 'visibleText', value) === record.visibleTextTag) {
          return json({completed: progress.completed, matched: true});
        }
      }
    }
    throw new Error('Missing final text');
  } catch {
    return errorResult(
      `Replay stopped after ${progress.completed} confirmed actions. ${progress.stage}. Inspect the current screen.`,
    );
  }
}
