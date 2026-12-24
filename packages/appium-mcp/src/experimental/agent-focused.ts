import {z} from 'zod';

import type {AppiumMcpCore, McpRegistry, ToolCallContext, ToolCallResult} from '../plugin.js';
import type {SessionInfo} from '../session-store.js';
import AgentCompactPlugin from './agent-compact.js';
import {focusedTools, focusedToolsWithTyping} from './agent-tools.js';

/** Compact interactions with a smaller catalog for prepared native devices. */
export default class AgentFocusedPlugin extends AgentCompactPlugin {
  constructor(
    private readonly options: {iosTextInput?: boolean; iosInputRefs?: boolean; observeGestures?: boolean} = {},
  ) {
    super();
    this.inputRefs = options.iosInputRefs ?? false;
  }

  private readonly pendingGestures = new WeakMap<ToolCallContext, {session: SessionInfo; epoch: number}>();

  override getInteractionInstructions() {
    const guidance = super.getInteractionInstructions();
    return this.options.observeGestures
      ? guidance + ' Gestures and perform_actions include a fresh snapshot when available.'
      : guidance;
  }

  override async beforeCall(ctx: ToolCallContext) {
    const {toolName, args, session} = ctx;
    const id = typeof args.sessionId === 'string' ? args.sessionId : undefined;
    const target =
      this.options.observeGestures && (toolName === 'appium_gesture' || toolName === 'appium_perform_actions')
        ? session.getSessionInfo(id)
        : undefined;
    const invalidation = super.beforeCall(ctx);
    if (target) {
      this.pendingGestures.set(ctx, {session: target, epoch: this.currentEpoch(target)});
    }
    await invalidation;
  }

  async afterCall(ctx: ToolCallContext, result: ToolCallResult) {
    const pending = this.pendingGestures.get(ctx);
    this.pendingGestures.delete(ctx);
    if (!pending || result.isError) {
      return;
    }
    const {session, epoch} = pending;
    const id = typeof ctx.args.sessionId === 'string' ? ctx.args.sessionId : undefined;
    if (ctx.session.getSessionInfo(id) !== session || this.currentEpoch(session) !== epoch) {
      return;
    }
    // Preserve the gesture result if native observation is unavailable. Never replay the action.
    const snapshot = await this.observe(ctx.session, session.sessionId, {includeText: true});
    if (!snapshot.isError && ctx.session.getSessionInfo(id) === session && this.currentEpoch(session) === epoch) {
      return {...result, content: [...result.content, ...snapshot.content]};
    }
  }

  override register(registry: McpRegistry, core: AppiumMcpCore) {
    super.register(registry, core);
    if (!this.options.iosTextInput) {
      return;
    }
    const parameters = z.strictObject({
      sessionId: z.string().optional(),
      text: z.string().min(1),
      replace: z.boolean().optional().describe('Clear the field before typing. Defaults to inserting at the cursor.'),
    });
    registry.addTool({
      name: 'appium_agent_type',
      description:
        'Type into the focused native iOS text field or text view without a ref. Returns rows and readback comparing the entire field with text. Inspect before retrying.',
      parameters,
      annotations: {readOnlyHint: false, idempotentHint: false},
      execute: async (args) => {
        const {sessionId, ...entry} = parameters.parse(args);
        return this.observe(core, sessionId, {entry});
      },
    });
  }

  getToolAllowlist(): readonly RegExp[] {
    return this.options.iosTextInput ? focusedToolsWithTyping : focusedTools;
  }
}
