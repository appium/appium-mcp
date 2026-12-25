import {z} from 'zod';

import type {AppiumMcpCore, McpRegistry} from '../plugin.js';
import AgentCompactPlugin from './agent-compact.js';
import {screenText, type Screen, type Snapshot} from './observation.js';
import type {Control} from './snapshot.js';

// Runners supply timings, never raw protocol arguments, input values or errors.
const elapsed = z.number().int().min(0).max(86_400_000);
const command = z.strictObject({
  op: z.enum(['find', 'displayed', 'enabled', 'read', 'click', 'type', 'clear', 'scroll', 'wait', 'assert', 'other']),
  startMs: elapsed,
  endMs: elapsed,
});
const parameters = z.object({
  sessionId: z.string().optional(),
  since: z.string().min(1).describe('Latest native snapshot, taken before the operation.'),
  commands: z
    .array(command)
    .min(1)
    .max(32)
    .describe('Serial runner commands with elapsed milliseconds from one origin.'),
  at: z.number().int().min(0).max(31).describe('Zero-based index of the failing or suspect command.'),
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
    const a = before[i]?.row;
    const b = after[i]?.row;
    if (a?.[0] !== b?.[0] || a?.[1] !== b?.[1] || a?.[2] !== b?.[2]) {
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
  if (refs.some((i) => i >= before.controls.length)) {
    throw new Error('Unknown pre-operation ref');
  }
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

/** Opt-in runner integration. Keep the regular compact tool catalog unchanged. */
export default class AgentTracePlugin extends AgentCompactPlugin {
  override register(registry: McpRegistry, core: AppiumMcpCore) {
    super.register(registry, core);
    registry.addTool({
      name: 'appium_agent_failure',
      description:
        'Compare a baseline with the current native UI around a runner-reported failure. Returns up to five commands and four [index,before,after] rows. Consumes the baseline. Take a fresh snapshot before acting.',
      parameters,
      annotations: {readOnlyHint: true},
      execute: async (input) => {
        const args = parameters.parse(input);
        if (
          args.at >= args.commands.length ||
          args.commands.some((c, i) => c.endMs < c.startMs || (i > 0 && c.startMs < args.commands[i - 1].endMs))
        ) {
          throw new Error('Expected a valid command index and serial command timings');
        }
        return this.observe(core, args.sessionId, {
          base: args.since,
          report: (before, after) => report(before, after, args),
        });
      },
    });
  }
}
