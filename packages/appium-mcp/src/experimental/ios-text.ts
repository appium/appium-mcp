import {setValue} from '../command.js';
import {adapterFor} from '../drivers/adapter.js';
import {readWebElementId} from '../tools/tool-response.js';
import {resolveSecret} from '../utils/secrets.js';
import type {AgentDriver} from './agent-action.js';

export interface TextEntry {
  text: string;
  replace?: boolean;
}

const entryErrors = {
  UNSUPPORTED_PLATFORM: 'Requires native iOS',
  INVALID_INPUT: 'Focus a non-secure text input first',
  FOCUS_CHANGED: 'Text focus changed',
  FOCUS_CHECK_FAILED: 'Could not inspect the focused input',
  CLEAR_FAILED: 'Clear failed. Inspect before retrying',
  SEND_FAILED: 'Text entry failed. Inspect before retrying',
  READBACK_FAILED: 'Could not verify the entered text. Inspect before retrying',
};

type EntryErrorCode = keyof typeof entryErrors;

export class IosTextEntryError extends Error {
  constructor(readonly code: EntryErrorCode) {
    super(entryErrors[code]);
    this.name = 'IosTextEntryError';
  }
}

// Driver errors may contain field contents. Only expose the failed operation.
async function attempt<T>(code: EntryErrorCode, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch {
    throw new IosTextEntryError(code);
  }
}

// A successful XCTest synthesis can still leave a partial value. Never replay
// an uncertain edit or expose the field's contents through results or errors.
export async function enterIosText(
  {driver, xcuitest}: AgentDriver,
  {text, replace}: TextEntry,
  checkScope: () => Promise<void>,
  progress: {stage: string},
) {
  if (!xcuitest) {
    throw new IosTextEntryError('UNSUPPORTED_PLATFORM');
  }
  // Reject an unknown secret before clearing the field.
  const expected = resolveSecret(text);
  const active = () =>
    attempt('FOCUS_CHECK_FAILED', async () => readWebElementId(await adapterFor(driver).getActiveElement()));
  const id = await active();
  const type = id
    ? await attempt('FOCUS_CHECK_FAILED', () => adapterFor(driver).getElementAttribute(id, 'type'))
    : undefined;
  if (!id || !/^XCUIElementType(TextField|SearchField|TextView)$/.test(type ?? '')) {
    throw new IosTextEntryError('INVALID_INPUT');
  }
  const checkFocus = async () => {
    await checkScope();
    if ((await active()) !== id) {
      throw new IosTextEntryError('FOCUS_CHANGED');
    }
  };
  if (replace) {
    await checkFocus();
    progress.stage = 'Clear attempted';
    await attempt('CLEAR_FAILED', () => adapterFor(driver).clearElement(id));
  }
  await checkFocus();
  progress.stage = 'Text entry attempted';
  await attempt('SEND_FAILED', () => setValue(driver, id, text));
  const value = await attempt('READBACK_FAILED', () => adapterFor(driver).getElementAttribute(id, 'value'));
  return value == null ? 'unavailable' : value === expected ? 'exact' : 'different';
}
