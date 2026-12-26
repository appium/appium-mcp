import {z} from 'zod';

import type {AppiumMcpCore, McpRegistry} from '../plugin.js';
import type {SessionInfo} from '../session-store.js';
import {errorResult, noActiveDriverSessionResult, textResult} from '../tools/tool-response.js';
import AgentCompactPlugin from './agent-compact.js';
import {sameRow, screenText, type Screen, type Snapshot} from './observation.js';
import type {Control} from './snapshot.js';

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
const record = scope
  .extend({
    action: z.enum(['start', 'mark', 'clear']),
    snapshot: z.string().min(1).optional().describe('Latest snapshot ID for start or mark.'),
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

const parameters = scope.extend({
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

function clip(value: string) {
  if (value.length <= 96) {
    return value;
  }
  // Avoid cutting a surrogate pair in a long UI string.
  const end = /[\uD800-\uDBFF]/u.test(value[94]) ? 94 : 95;
  return value.slice(0, end) + '…';
}

function row(control?: Control) {
  if (!control) {
    return null;
  }
  const [role, label, checked] = control.row;
  return [clip(role), clip(label), ...(checked === undefined ? [] : [checked])];
}

function changes(before: Control[], after: Control[], refs: number[]) {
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
  return {changed, rows: Array.from(indices, (i) => [i, row(before[i]), row(after[i])])};
}

function report(before: Snapshot, after: Screen, args: z.infer<typeof parameters>) {
  const {at, commands, refs = [], reason, includeText} = args;
  const first = Math.max(0, at - 2);
  return JSON.stringify({
    base: before.id,
    reason,
    at,
    first,
    total: commands.length,
    commands: commands.slice(first, at + 3),
    lengths: [before.controls.length, after.controls.length],
    ...changes(before.controls, after.controls, refs),
    ...(includeText ? {text: [screenText(before).text ?? [], screenText(after).text ?? []]} : {}),
  });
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
export default class AgentTracePlugin extends AgentCompactPlugin {
  private readonly histories = new WeakMap<SessionInfo, History>();

  protected override clearTimelines(session: SessionInfo) {
    super.clearTimelines(session);
    this.histories.delete(session);
  }

  private capture(session: SessionInfo, args: RecordArgs) {
    const {action, snapshot, atMs, commands = []} = args;
    if (action === 'clear') {
      if (Object.keys(args).some((key) => key !== 'action' && key !== 'sessionId')) {
        return errorResult('Clear accepts only action and sessionId.');
      }
      this.histories.delete(session);
      return textResult('Cleared');
    }
    const screen = this.latestSnapshot(session);
    if (!screen || screen.id !== snapshot || atMs === undefined) {
      return errorResult('Expected the latest snapshot ID and atMs.');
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
    return textResult(JSON.stringify({samples: history.samples.length}));
  }

  override register(registry: McpRegistry, core: AppiumMcpCore) {
    super.register(registry, core);
    registry.addTool({
      name: 'appium_agent_record',
      description:
        'Runner only. Start or mark history from an existing snapshot, or clear it. No driver calls. Never send raw arguments.',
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
      parameters: scope,
      annotations: {readOnlyHint: true},
      execute: async (input) => {
        const {sessionId} = scope.parse(input);
        const session = core.getSessionInfo(sessionId);
        if (!session || session.isDeletingSession) {
          return noActiveDriverSessionResult(sessionId);
        }
        const history = this.histories.get(session);
        return textResult(JSON.stringify({refs: history?.refs ?? [], samples: history?.samples ?? []}));
      },
    });
    registry.addTool({
      name: 'appium_agent_failure',
      description:
        'Compare a baseline with the current native UI around a runner-reported failure. Returns up to five commands and four [index,before,after] rows. Consumes the baseline. Take a fresh snapshot before acting.',
      parameters,
      annotations: {readOnlyHint: true},
      execute: async (input) => {
        const args = parameters.parse(input);
        if (args.at >= args.commands.length || !serial(args.commands)) {
          throw new Error('Expected a valid command index and serial command timings');
        }
        return this.observe(core, args.sessionId, {
          base: args.since,
          report: {refs: args.refs, render: (before, after) => report(before, after, args)},
        });
      },
    });
  }
}
