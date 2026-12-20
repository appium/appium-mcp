import {clearElement, getActiveElement, getElementAttribute, setValue} from '../command.js';
import {readWebElementId} from '../tools/tool-response.js';
import type {AgentDriver} from './agent-action.js';

export interface TextEntry {
  text: string;
  replace?: boolean;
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
    throw new Error('Requires native iOS');
  }
  const active = async () => readWebElementId(await getActiveElement(driver));
  const id = await active();
  if (
    !id ||
    !/^XCUIElementType(TextField|SearchField|TextView)$/.test((await getElementAttribute(driver, id, 'type')) ?? '')
  ) {
    throw new Error('Focus a non-secure text input first');
  }
  const checkFocus = async () => {
    await checkScope();
    if ((await active()) !== id) {
      throw new Error('Text focus changed');
    }
  };
  if (replace) {
    await checkFocus();
    progress.stage = 'Clear attempted';
    await clearElement(driver, id);
  }
  await checkFocus();
  progress.stage = 'Text entry attempted';
  try {
    await setValue(driver, id, text);
    const value = await getElementAttribute(driver, id, 'value');
    return value == null ? 'unavailable' : value === text ? 'exact' : 'different';
  } catch {
    throw new Error('Text entry or readback failed. Inspect before retrying');
  }
}
