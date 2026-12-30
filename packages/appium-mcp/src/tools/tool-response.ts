import type {ContentResult} from 'fastmcp';

import type {DriverInstance} from '../drivers/types.js';
import {resolveSessionDriver} from '../session/resolve.js';
import {toolErrorMessage} from '../utils/sensitive.js';
export const W3C_ELEMENT_ID = 'element-6066-11e4-a52e-4f735466cecf';

export type DriverOrError = {ok: true; driver: DriverInstance} | {ok: false; result: ContentResult};

export {toolErrorMessage};

/**
 * Reads the WebDriver element id from a findElement/activeElement payload,
 * or returns the value when the driver already returned a plain id string.
 */
export function readWebElementId(element: unknown): string | undefined {
  if (typeof element === 'string') {
    return element;
  }
  if (element === null || typeof element !== 'object') {
    return undefined;
  }
  const rec = element as Record<string, unknown>;
  const id = rec[W3C_ELEMENT_ID] ?? rec.ELEMENT;
  return typeof id === 'string' ? id : undefined;
}

/** Additional driver fields, excluding duplicate protocol element IDs. */
export function readWebElementAttributes(element: unknown): Record<string, unknown> {
  if (element === null || typeof element !== 'object') {
    return {};
  }
  return Object.fromEntries(Object.entries(element).filter(([key]) => key !== 'ELEMENT' && key !== W3C_ELEMENT_ID));
}

/**
 * Standard success ContentResult.
 */
export function textResult(text: string): ContentResult {
  return {content: [{type: 'text', text}]};
}

/**
 * Canonical first line: machine-parseable `elementId '<value>'`, then human-readable detail.
 * Strips newlines from elementId so the first line stays one logical field for parsers.
 */
export function textResultWithPrimaryElementId(elementId: string, detail: string): ContentResult {
  const safeId = sanitizePrimaryElementIdLine(elementId);
  const d = detail.replace(/^\s+/, '');
  return textResult(`elementId '${safeId}'\n${d}`);
}

/**
 * Standard error ContentResult. Sets isError so MCP clients can handle
 * failures consistently without throwing (which adds an unhelpful prefix).
 */
export function errorResult(text: string): ContentResult {
  return {content: [{type: 'text', text}], isError: true};
}

/** Message body for {@link noActiveDriverSessionResult} (shared when throwing from helpers). */
export function noActiveDriverSessionMessage(sessionId?: string): string {
  const ctx = sessionId ? ` for session '${sessionId}'` : '';
  return `No active driver session${ctx}. Use appium_session_management (action=create or action=attach), or pass a valid sessionId.`;
}

/**
 * Standard tool-execution error when no driver is active for the given session.
 * Keeps copy aligned with the registered `appium_session_management` tool.
 */
export function noActiveDriverSessionResult(sessionId?: string): ContentResult {
  return errorResult(noActiveDriverSessionMessage(sessionId));
}

/**
 * Resolves the driver for a tool call or returns a standardised error result.
 * On cache miss, transparently re-attaches to any persisted attached session
 * matching the requested id, so tools survive MCP process recycles.
 * Does not throw.
 */
export async function resolveDriver(sessionId?: string): Promise<DriverOrError> {
  const driver = await resolveSessionDriver(sessionId);
  return driver ? {ok: true, driver} : {ok: false, result: noActiveDriverSessionResult(sessionId)};
}

/**
 * Returns a standard error result for platform-mismatch cases
 * (e.g. shake is iOS-only, open-notifications is Android-only).
 */
export function platformMismatch(action: string, expected: string, actual: string): ContentResult {
  return errorResult(`action=${action} is ${expected}-only. Current session platform is '${actual}'.`);
}

function sanitizePrimaryElementIdLine(elementId: string): string {
  return elementId.replace(/[\r\n]+/g, '').trim();
}
