import type {Element} from '@xmldom/xmldom';

import {xpathLiteral} from '../locators/locator-generation.js';
import {xmlToDOM} from '../locators/source-parsing.js';

export interface Control {
  row: [role: string, label: string];
  selector: string;
}

const identityAttributes = ['resource-id', 'content-desc', 'name', 'label', 'text'];
const stateAttributes = ['class', 'type', 'enabled', 'clickable', 'displayed', 'visible', 'checked', 'selected'];

export function controlsFromXml(xml: string): Control[] {
  const root = xmlToDOM(xml).documentElement;
  if (!root) {
    throw new Error('Missing source root');
  }
  const controls: Control[] = [];
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  const pending: Element[] = [root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    const element = node;
    const attr = (key: string) => element.getAttribute(key);
    if (['visible', 'displayed', 'enabled'].some((key) => attr(key) === 'false')) {
      continue;
    }
    for (let child = node.lastChild; child; child = child.previousSibling) {
      if (child.nodeType === child.ELEMENT_NODE) {
        pending.push(child as Element);
      }
    }
    const role = (attr('class') || attr('type') || node.tagName).replace(/^(android\.widget\.|XCUIElementType)/, '');
    if (
      attr('clickable') !== 'true' &&
      !/^(Button|ImageButton|EditText|CheckBox|Switch|RadioButton|TextField|SecureTextField|Cell|Link)$/.test(role)
    ) {
      continue;
    }
    const sensitive = attr('password') === 'true' || role === 'SecureTextField';
    const keys = sensitive ? ['resource-id', 'content-desc', 'name', 'label'] : identityAttributes;
    const label = ['label', 'content-desc', ...(sensitive ? [] : ['text']), 'name', 'resource-id']
      .map(attr)
      .find(Boolean);
    if (!label) {
      continue;
    }
    const predicates = [`name()=${xpathLiteral(node.tagName)}`];
    for (const key of [...keys, ...stateAttributes]) {
      const value = attr(key);
      if (value) {
        predicates.push(`@${key}=${xpathLiteral(value)}`);
      }
    }
    // Ancestor visibility can change between observing the source and resolving a ref.
    predicates.push("not(ancestor-or-self::*[@displayed='false' or @visible='false' or @enabled='false'])");
    const selector = `//*[${predicates.join(' and ')}]`;
    if (seen.has(selector)) {
      ambiguous.add(selector);
    }
    seen.add(selector);
    const state = ['checked', 'selected'].filter((key) => attr(key) === 'true').join(' ');
    controls.push({row: [role, state ? `${label} (${state})` : label], selector});
  }
  return controls.filter(({selector}) => !ambiguous.has(selector));
}
