import {randomBytes} from 'node:crypto';

import {z} from 'zod';

import type {AppiumMcpCore, McpRegistry} from '../plugin.js';
import type {SessionInfo} from '../session-store.js';
import {errorResult, noActiveDriverSessionResult, textResult} from '../tools/tool-response.js';
import {stringifyToolJson} from '../utils/secret-masking.js';
import {AgentUiPlugin, locatorQuery} from './agent-ui.js';
import {AuthoringHistory} from './authoring-history.js';
import {clip, FailureAttributes, row} from './failure-snapshot.js';
import {sameRow, screenText, type Screen, type Snapshot} from './observation.js';
import {locatorFields, type Control} from './snapshot.js';

// Runners supply timings, never raw protocol arguments, input values or errors.
const maxCommands = 32;
const maxSamples = 8;
const elapsed = z.number().int().min(0).max(86_400_000);
const command = z.strictObject({
  op: z.enum(['find', 'displayed', 'enabled', 'read', 'click', 'type', 'clear', 'scroll', 'wait', 'assert', 'other']),
  startMs: elapsed,
  endMs: elapsed,
});
type Command = z.infer<typeof command>;
const runnerCommands = z.array(command).max(maxCommands);

function serial(commands: Command[], from = 0, until = Infinity) {
  // Even a mark with no commands must not move the runner clock backwards.
  if ((commands.at(-1)?.endMs ?? from) > until) {
    return false;
  }
  return commands.every((c, i) => c.endMs >= c.startMs && c.startMs >= (i ? commands[i - 1].endMs : from));
}

const scope = z.object({sessionId: z.string().optional()});
const historyArgs = scope.extend({
  authoring: z.boolean().optional().describe('Read authoring steps instead of runner samples.'),
});
const record = scope
  .extend({
    action: z.enum(['start', 'mark', 'settle', 'clear', 'author', 'finish']),
    id: z.string().min(1).optional().describe('Settle only: saved failure ID.'),
    snapshot: z.string().min(1).optional().describe('Latest snapshot ID for start, mark or settle.'),
    atMs: elapsed.optional().describe('Elapsed time when the snapshot returned, on the runner command clock.'),
    refs: z
      .array(z.number().int().nonnegative())
      .max(8)
      .optional()
      .describe('Start only: positions to sample throughout.'),
    includeText: z.boolean().optional().describe('Start only: retain up to three status labels per sample.'),
    commands: runnerCommands.optional().describe('Mark only: serial commands since the preceding sample.'),
  })
  .strict();
type RecordArgs = z.infer<typeof record>;

interface History {
  last: string;
  windowHandle?: string;
  refs: number[];
  includeText: boolean;
  samples: {atMs: number; commands: Command[]; length: number; rows: ReturnType<typeof row>[]; text?: string[]}[];
}

const capture = scope.extend({
  save: z.boolean().optional().describe('Runner: retain the failure snapshot and return its ID only.'),
  since: z.string().min(1).describe('Latest native snapshot, taken before the operation.'),
  commands: runnerCommands.min(1).describe('Serial runner commands with elapsed milliseconds from one origin.'),
  at: z
    .number()
    .int()
    .min(0)
    .max(maxCommands - 1)
    .describe('Zero-based index of the failing or suspect command.'),
  reason: z.enum(['stale', 'missing', 'timeout', 'assertion', 'early', 'error']),
  refs: z.array(z.number().int().nonnegative()).max(3).optional().describe('Relevant pre-operation row indices.'),
  includeText: z.boolean().optional(),
});

const lookup = scope
  .extend({
    id: z.string().min(1).describe('Saved failure ID. Omit capture fields.'),
    snapshot: z.boolean().optional().describe('Return compact rows at failure time.'),
    locatorFor: locatorQuery,
  })
  .strict();

// Keep a flat MCP input object. Validate the two mutually exclusive forms before any driver I/O.
const parameters = capture
  .partial()
  .extend({...lookup.shape, id: lookup.shape.id.optional()})
  .strict();

interface SavedFailure {
  id: string;
  evidence: ReturnType<FailureAttributes['freeze']>;
  summary: ReturnType<typeof report>;
  windowHandle?: string;
  lastMs: number;
  refs: number[];
  settled?: {atMs: number; length: number; refs: number[]; rows: ReturnType<typeof row>[]; text?: string[]};
}

function changes(before: Control[], after: Control[], refs: number[], saved: boolean) {
  const indices = new Set(refs);
  let changed = 0;
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    if (!sameRow(before[i]?.row, after[i]?.row)) {
      changed++;
      if (indices.size < 4) {
        indices.add(i);
      }
    }
  }
  return {changed, rows: Array.from(indices, (i) => [i, row(before[i], saved), row(after[i], saved)])};
}

function report(before: Snapshot, after: Screen, args: z.infer<typeof capture>) {
  const {at, commands, refs = [], reason, includeText} = args;
  const first = Math.max(0, at - 2);
  return {
    base: before.id,
    reason,
    at,
    first,
    total: commands.length,
    commands: commands.slice(first, at + 3),
    lengths: [before.controls.length, after.controls.length],
    ...changes(before.controls, after.controls, refs, !!args.save),
    ...(includeText ? {text: [screenText(before).text ?? [], screenText(after).text ?? []]} : {}),
  };
}

function startHistory(screen: Snapshot, args: RecordArgs): History | string {
  const refs = [...new Set(args.refs)];
  if (args.commands?.length || (!refs.length && !args.includeText) || refs.some((i) => !screen.controls[i])) {
    return 'Start with valid positions or includeText and no commands.';
  }
  return {refs, includeText: !!args.includeText, samples: [], last: screen.id, windowHandle: screen.windowHandle};
}

function resumeHistory(history: History | undefined, screen: Snapshot, args: RecordArgs): History | string {
  if (!history || history.last === screen.id) {
    return 'Start a history first, then mark a fresh snapshot in the same session.';
  }
  if (history.windowHandle !== screen.windowHandle) {
    return 'Desktop window changed. Start a new history.';
  }
  const {commands = []} = args;
  const {samples} = history;
  const from = samples[samples.length - 1].atMs;
  if (args.refs || args.includeText !== undefined || !serial(commands, from, args.atMs)) {
    return 'Keep the start options and supply serial timings between samples.';
  }
  const total = samples.reduce((n, sample) => n + sample.commands.length, commands.length);
  if (samples.length >= maxSamples || total > maxCommands) {
    return `History full (${maxSamples} samples or ${maxCommands} commands). Read before restarting.`;
  }
  return history;
}

/** Opt-in runner integration. Keep the regular compact tool catalog unchanged. */
export default class AgentTracePlugin extends AgentUiPlugin {
  protected override readonly authoring = new WeakMap<SessionInfo, AuthoringHistory>();
  private readonly failures = new WeakMap<SessionInfo, SavedFailure>();
  private readonly histories = new WeakMap<SessionInfo, History>();

  protected override clearTimelines(session: SessionInfo) {
    super.clearTimelines(session);
    this.clearEvidence(session);
  }

  private clearEvidence(session: SessionInfo) {
    this.authoring.delete(session);
    this.histories.delete(session);
    this.failures.delete(session);
  }

  private readFailure(core: AppiumMcpCore, {sessionId, id, snapshot, locatorFor}: z.infer<typeof lookup>) {
    const session = core.getSessionInfo(sessionId);
    if (!session || session.isDeletingSession) {
      return noActiveDriverSessionResult(sessionId);
    }
    const saved = this.failures.get(session);
    if (!saved || saved.id !== id) {
      return errorResult('Unknown failure ID in this session.');
    }
    const {evidence, summary, settled} = saved;
    if (snapshot || locatorFor) {
      return textResult(
        stringifyToolJson({
          ...(snapshot ? {snapshot: evidence.snapshot} : {}),
          ...locatorFields(locatorFor, (label) => evidence.targets.get(label) ?? null),
        }),
      );
    }
    return textResult(stringifyToolJson({...summary, disabled: evidence.snapshot.disabled.slice(0, 3), settled}));
  }

  private manageHistory(session: SessionInfo, action: 'author' | 'finish' | 'clear', args: RecordArgs) {
    const hasExtraFields = Object.keys(args).some((key) => key !== 'action' && key !== 'sessionId');
    if (action === 'clear') {
      if (hasExtraFields) {
        return errorResult('Clear accepts only action and sessionId.');
      }
      if (this.isObserving(session)) {
        return errorResult('Session busy. Retry clear after the pending observation.');
      }
      this.clearEvidence(session);
      return textResult('Cleared');
    }
    if (this.isObserving(session) || hasExtraFields) {
      return errorResult('Use author or finish alone on an idle session.');
    }
    const current = this.authoring.get(session);
    if (action === 'author') {
      if (current && !current.stopped) {
        return errorResult('Finish the current authoring history first.');
      }
      this.authoring.set(session, new AuthoringHistory());
      return textResult('Started');
    }
    if (!current) {
      return errorResult('No authoring history.');
    }
    current.stop('finished');
    return textResult(stringifyToolJson({stopped: current.stopped, steps: current.steps.length}));
  }

  private capture(session: SessionInfo, args: RecordArgs) {
    const {action, snapshot, atMs, commands = []} = args;
    if (action === 'author' || action === 'finish' || action === 'clear') {
      return this.manageHistory(session, action, args);
    }
    const screen = this.latestSnapshot(session);
    if (!screen || screen.id !== snapshot || atMs === undefined) {
      return errorResult('Expected the latest snapshot ID and atMs.');
    }
    if (action === 'settle') {
      return this.settleFailure(session, screen, args, atMs);
    }
    if (args.id !== undefined) {
      return errorResult('Use id only with settle.');
    }
    const history =
      action === 'start' ? startHistory(screen, args) : resumeHistory(this.histories.get(session), screen, args);
    if (typeof history === 'string') {
      return errorResult(history);
    }
    history.samples.push({
      atMs,
      commands,
      length: screen.controls.length,
      rows: history.refs.map((i) => row(screen.controls[i])),
      ...(history.includeText ? {text: (screenText(screen).text ?? []).map(clip)} : {}),
    });
    history.last = snapshot;
    this.histories.set(session, history);
    return textResult(stringifyToolJson({samples: history.samples.length}));
  }

  private settleFailure(session: SessionInfo, screen: Snapshot, args: RecordArgs, atMs: number) {
    const saved = this.failures.get(session);
    if (
      !saved ||
      saved.id !== args.id ||
      saved.settled ||
      saved.windowHandle !== screen.windowHandle ||
      atMs < saved.lastMs ||
      args.refs ||
      args.commands ||
      args.includeText !== undefined
    ) {
      return errorResult('Settle once with the saved failure ID, latest snapshot and a later runner time.');
    }
    saved.settled = {
      atMs,
      length: screen.controls.length,
      refs: saved.refs,
      rows: saved.refs.map((ref) => row(screen.controls[ref], true)),
      ...(saved.summary.text ? {text: screenText(screen).text ?? []} : {}),
    };
    return textResult('Recorded');
  }

  private captureFailure(core: AppiumMcpCore, args: z.infer<typeof capture>) {
    if (args.at >= args.commands.length || !serial(args.commands)) {
      throw new Error('Expected a valid command index and serial command timings');
    }
    const attributes = args.save ? new FailureAttributes() : undefined;
    return this.observe(core, args.sessionId, {
      base: args.since,
      report: {
        refs: args.refs,
        projection: attributes?.projection,
        render: (before, after, session) => {
          const summary = report(before, after, args);
          if (!attributes) {
            return stringifyToolJson(summary);
          }
          const id = randomBytes(9).toString('base64url');
          this.failures.set(session, {
            id,
            summary,
            evidence: attributes.freeze(after, !!args.includeText),
            windowHandle: before.windowHandle,
            lastMs: args.commands[args.commands.length - 1].endMs,
            refs: args.refs ?? [],
          });
          return stringifyToolJson({id});
        },
      },
    });
  }

  override register(registry: McpRegistry, core: AppiumMcpCore) {
    super.register(registry, core);
    registry.addTool({
      name: 'appium_agent_record',
      description:
        'Runner: start, mark or settle. For test authoring use author then finish to retain operations and verified selectors. Clear discards both histories and failures.',
      parameters: record,
      annotations: {readOnlyHint: false, idempotentHint: false},
      execute: async (input) => {
        const args = record.parse(input);
        const session = core.getSessionInfo(args.sessionId);
        return session && !session.isDeletingSession
          ? this.capture(session, args)
          : noActiveDriverSessionResult(args.sessionId);
      },
    });
    registry.addTool({
      name: 'appium_agent_history',
      description:
        'Read recorded runner actions and UI samples in order, including passing tests. Each sample follows its commands. Rows correspond to positions in refs, not element identities. Transitions between samples may be unseen.',
      parameters: historyArgs,
      annotations: {readOnlyHint: true},
      execute: async (input) => {
        const {sessionId, authoring} = historyArgs.parse(input);
        const session = core.getSessionInfo(sessionId);
        if (!session || session.isDeletingSession) {
          return noActiveDriverSessionResult(sessionId);
        }
        if (authoring) {
          const current = this.authoring.get(session);
          return textResult(
            stringifyToolJson({
              steps: current?.steps ?? [],
              stopped: current?.stopped ?? null,
              active: !!current && !current.stopped,
            }),
          );
        }
        const history = this.histories.get(session);
        return textResult(stringifyToolJson({refs: history?.refs ?? [], samples: history?.samples ?? []}));
      },
    });
    registry.addTool({
      name: 'appium_agent_failure',
      description:
        'Read a saved failure by id. Request snapshot or locatorFor for failure-time details without live reads. Runner: supply since, commands, at and reason to compare the native UI and consume the baseline. Take a fresh snapshot before acting.',
      parameters,
      // The runner form can replace saved evidence and consumes the baseline.
      annotations: {readOnlyHint: false, idempotentHint: false},
      execute: async (input) => {
        const parsed = parameters.parse(input);
        if (parsed.id !== undefined) {
          return this.readFailure(core, lookup.parse(parsed));
        }
        return this.captureFailure(core, capture.strict().parse(parsed));
      },
    });
  }
}
