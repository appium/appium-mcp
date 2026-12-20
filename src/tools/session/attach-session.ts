import type {AttachRequest} from '../../drivers/remote/attach-session.js';
import {listSessions} from '../../session-store.js';
import {attachSession} from '../../session/attach.js';
import {redactUrlCredentials} from '../../utils/sensitive.js';
import {errorResult, textResult, toolErrorMessage} from '../tool-response.js';

export async function attachSessionAction(args: AttachRequest) {
  try {
    const status = await attachSession(args);
    if (status === 'owned') {
      return errorResult(
        `Session ${args.sessionId} is already managed by MCP Appium as an owned session. Use action=select to activate it.`,
      );
    }

    if (status === 'unavailable') {
      return errorResult(
        `Failed to fetch capabilities for session ${args.sessionId} from ${redactUrlCredentials(args.remoteServerUrl)}. ` +
          `The server may be unreachable or the session may no longer exist.`,
      );
    }

    return textResult(`Attached to existing session ${args.sessionId}. Active sessions: ${listSessions().length}`);
  } catch (err: unknown) {
    return errorResult(`Failed to attach session ${args.sessionId}. ${toolErrorMessage(err)}`);
  }
}
