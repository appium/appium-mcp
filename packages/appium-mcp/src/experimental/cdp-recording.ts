import type {DriverAdapter} from '../drivers/types.js';
import {readWebElementId} from '../tools/tool-response.js';
import type {Batch} from './cdp-runtime.js';

export type Entry = Batch | {tool: string; commands: string[]};
export class Recording {
  entries: Entry[] = [];
  elements = new Map<string, string>();
  inputs = 0;
  batches = 0;
  gap?: string;
}

const supported = new Set([
  'appium_find_element',
  'appium_find_elements',
  'appium_get_active_element',
  'appium_get_text',
  'appium_get_element_attribute',
  'appium_set_value',
  'appium_gesture',
  'appium_drag_and_drop',
  'appium_perform_actions',
  'appium_context',
  'appium_get_window_size',
  'appium_get_page_source',
  'appium_screenshot',
  'appium_orientation',
  'appium_mobile_press_key',
  'appium_mobile_keyboard',
  'appium_alert',
]);

export function recordable(tool: string, action: unknown) {
  return (
    supported.has(tool) ||
    (tool === 'appium_app_lifecycle' && ['activate', 'deep_link', 'terminate', 'background'].includes(String(action)))
  );
}

// Collect only the calls used by this tool. Commit them together on MCP success.
// The driver IDs never become part of the generated program.
export function capture(history: Recording, tool: string, base: DriverAdapter, action?: unknown) {
  const commands: string[] = [];
  const found = new Map<string, string>();
  const sequence = history.entries.length;
  let inputs = history.inputs;
  let gap: string | undefined;
  const literal = (value: unknown) => JSON.stringify(value);
  function input() {
    return 'env.APPIUM_INPUT_' + ++inputs;
  }
  function reference(id: string) {
    const ref = found.get(id) ?? history.elements.get(id);
    if (!ref) {
      gap = 'Unknown element. Find it again after clearing the recording.';
    }
    return ref;
  }
  function remember(element: unknown, ref: string) {
    const id = readWebElementId(element);
    if (id) {
      found.set(id, ref);
    }
  }
  function lookup(method: 'findElement' | 'findElements' | 'getActiveElement', args: string[], value: unknown) {
    const name = 'match' + sequence + '_' + commands.length;
    commands.push('const ' + name + ' = await client.' + method + '(' + args.map(literal).join(', ') + ');');
    if (Array.isArray(value)) {
      value.forEach((element, index) => remember(element, 'elementId(' + name + '[' + index + '])'));
    } else {
      remember(value, 'elementId(' + name + ')');
    }
  }
  const emit = (command: string) => commands.push('await client.' + command + ';');
  const read = (command: string) => commands.push('print(await client.' + command + ');');
  if (tool === 'appium_alert' && action === 'get_text') {
    read('getAlertText()');
  }
  const adapter: DriverAdapter = {
    ...base,
    async findElement(strategy, selector) {
      const value = await base.findElement(strategy, selector);
      lookup('findElement', [strategy, selector], value);
      return value;
    },
    async findElements(strategy, selector) {
      const value = await base.findElements(strategy, selector);
      lookup('findElements', [strategy, selector], value);
      return value;
    },
    async getActiveElement() {
      const value = await base.getActiveElement();
      lookup('getActiveElement', [], value);
      return value;
    },
    async elementClick(id) {
      await base.elementClick(id);
      emit('elementClick(' + reference(id) + ')');
    },
    async getElementText(id) {
      const value = await base.getElementText(id);
      read('getElementText(' + reference(id) + ')');
      return value;
    },
    async getElementAttribute(id, name) {
      const value = await base.getElementAttribute(id, name);
      read('getElementAttribute(' + reference(id) + ', ' + literal(name) + ')');
      return value;
    },
    async setValue(id, text) {
      const value = await base.setValue(id, text);
      emit('elementSendKeys(' + reference(id) + ', ' + input() + ')');
      return value;
    },
    async performActions(actions) {
      await base.performActions(actions);
      if (tool === 'appium_set_value') {
        emit(
          "performActions([{type:'key',id:'keyboard',actions:Array.from(" +
            input() +
            ").flatMap(value=>[{type:'keyDown',value},{type:'keyUp',value}])}])",
        );
      } else if (actions.some((source) => source.type === 'key')) {
        emit('performActions(JSON.parse(' + input() + '))');
      } else {
        emit('performActions(' + literal(actions) + ')');
      }
    },
    async back() {
      await base.back();
      emit('back()');
    },
    async setContext(name) {
      await base.setContext(name);
      emit('switchAppiumContext(' + literal(name) + ')');
    },
    async getContexts() {
      const values = await base.getContexts();
      read('getAppiumContexts()');
      return values;
    },
    async getWindowRect() {
      const rect = await base.getWindowRect();
      if (tool === 'appium_get_window_size') {
        read('getWindowRect()');
      }
      return rect;
    },
    async getPageSource() {
      const source = await base.getPageSource();
      if (tool === 'appium_get_page_source') {
        emit('getPageSource()');
      }
      return source;
    },
    async getScreenshot(id) {
      const data = await base.getScreenshot(id);
      emit(id ? 'takeElementScreenshot(' + reference(id) + ')' : 'takeScreenshot()');
      return data;
    },
    async getOrientation() {
      const value = await base.getOrientation();
      read('getOrientation()');
      return value;
    },
    async setOrientation(value) {
      await base.setOrientation(value);
      emit('setOrientation(' + literal(value) + ')');
    },
    async activateApp(id) {
      await base.activateApp(id);
      emit('activateApp(' + literal(id) + ')');
    },
    async deepLink(url, id, wait) {
      await base.deepLink(url, id, wait);
      emit("executeScript('mobile: deepLink', [" + literal({url, package: id, waitForLaunch: wait ?? true}) + '])');
    },
    async execute(cmd, params) {
      const value = await base.execute(cmd, params);
      if (
        [
          'mobile: hideKeyboard',
          'mobile: isKeyboardShown',
          'mobile: acceptAlert',
          'mobile: dismissAlert',
          'mobile: pinchOpenGesture',
          'mobile: terminateApp',
          'mobile: backgroundApp',
        ].includes(cmd)
      ) {
        const {elementId, ...rest} = params ?? {};
        const data = elementId ? '{...' + literal(rest) + ',elementId:' + reference(elementId) + '}' : literal(rest);
        emit('executeScript(' + literal(cmd) + ', [' + data + '])');
      } else {
        gap = 'Unsupported mobile command in ' + tool;
      }
      return value;
    },
  };
  if (base.pressKey) {
    const press = base.pressKey;
    adapter.pressKey = async (keycode, isLongPress) => {
      await press(keycode, isLongPress);
      emit("executeScript('mobile: pressKey', [" + literal({keycode, isLongPress}) + '])');
    };
  }
  return {
    adapter,
    commit() {
      if (sequence !== history.entries.length) {
        gap = 'Overlapping operations. Record the scenario sequentially.';
      }
      if (history.entries.length >= 500) {
        gap = 'Recording limit reached.';
      }
      if (gap) {
        history.gap = gap;
        return;
      }
      if (!commands.length) {
        return;
      }
      for (const [id, ref] of found) {
        history.elements.set(id, ref);
      }
      history.inputs = inputs;
      history.entries.push({tool, commands});
    },
  };
}
