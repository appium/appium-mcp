import type {Element} from '@xmldom/xmldom';

import {xpathLiteral} from '../locators/locator-generation.js';
import {xmlToDOM} from '../locators/source-parsing.js';

export interface Control {
  row: [role: string, label: string, checked?: boolean];
  selector: string;
  afterEditSelector?: string;
}

const identityAttributes = ['resource-id', 'content-desc', 'name', 'label', 'text'];
const stateAttributes = ['class', 'type', 'enabled', 'clickable', 'displayed', 'visible', 'checked', 'selected'];

interface SourceNode {
  tag: string;
  attr: (key: string) => string | null;
}

function* xmlNodes(xml: string): Generator<SourceNode> {
  const root = xmlToDOM(xml).documentElement;
  if (!root) {
    throw new Error('Missing source root');
  }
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
    yield {tag: node.tagName, attr};
  }
}

// WDA's JSON source uses unprefixed exclusion keys and is-prefixed boolean fields.
export const wdaExcludedAttributes = [
  'accessible',
  'nativeAccessibilityElement',
  'frame',
  'nativeFrame',
  'focused',
  'traits',
  'customActions',
  'placeholderValue',
  'minValue',
  'maxValue',
].join(',');

function wdaFlag(value: unknown): boolean {
  if ([true, 1, '1', 'true'].some((flag) => flag === value)) {
    return true;
  }
  if ([false, 0, '0', 'false'].some((flag) => flag === value)) {
    return false;
  }
  throw new Error('WDA JSON source is missing a valid visibility or enabled flag');
}

function* wdaNodes(source: unknown): Generator<SourceNode> {
  const pending: unknown[] = [source];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== 'object' || !('type' in node) || typeof node.type !== 'string') {
      throw new Error('Invalid WDA JSON source node');
    }
    const fields: Record<string, unknown> = node;
    if (!wdaFlag(fields.isVisible) || !wdaFlag(fields.isEnabled)) {
      continue;
    }
    if (fields.children !== undefined) {
      if (!Array.isArray(fields.children)) {
        throw new Error('Invalid WDA JSON source children');
      }
      for (let i = fields.children.length - 1; i >= 0; i--) {
        pending.push(fields.children[i]);
      }
    }
    const tag = 'XCUIElementType' + node.type;
    const attrs: Record<string, string> = {type: tag, visible: 'true', enabled: 'true'};
    for (const key of ['label', 'name']) {
      const value = fields[key];
      if (typeof value === 'string') {
        attrs[key] = value;
      }
    }
    if (node.type === 'Switch' && ['0', '1', 'true', 'false'].includes(String(fields.value))) {
      attrs.value = String(fields.value);
    }
    yield {tag, attr: (key) => attrs[key] ?? null};
  }
}

export function controlsFromWda(source: unknown): Control[] {
  return collectControls(wdaNodes(source));
}

export function controlsFromXml(xml: string): Control[] {
  return collectControls(xmlNodes(xml));
}

function collectControls(nodes: Iterable<SourceNode>): Control[] {
  const controls: Control[] = [];
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  for (const {tag, attr} of nodes) {
    const role = (attr('class') || attr('type') || tag).replace(/^(android\.widget\.|XCUIElementType)/, '');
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
    const predicates = [`name()=${xpathLiteral(tag)}`];
    for (const key of [...keys, ...stateAttributes]) {
      const value = attr(key);
      if (value) {
        predicates.push(`@${key}=${xpathLiteral(value)}`);
      }
    }
    // Android text can be part of the source selector and change after our own edit.
    // Only relax that predicate when a resource ID still identifies the field.
    const mutableText = role === 'EditText' && attr('resource-id') && attr('text');
    // Ancestor visibility can change between observing the source and resolving a ref.
    predicates.push("not(ancestor-or-self::*[@displayed='false' or @visible='false' or @enabled='false'])");
    const selector = `//*[${predicates.join(' and ')}]`;
    const afterEditSelector =
      mutableText && !sensitive ? `//*[${predicates.filter((p) => !p.startsWith('@text=')).join(' and ')}]` : undefined;
    if (seen.has(selector)) {
      ambiguous.add(selector);
    }
    seen.add(selector);
    const state = ['checked', 'selected'].filter((key) => attr(key) === 'true').join(' ');
    const row: Control['row'] = [role, state ? `${label} (${state})` : label];
    if (tag === 'XCUIElementTypeSwitch') {
      const value = attr('value');
      if (value === '1' || value === 'true') {
        row.push(true);
      }
      if (value === '0' || value === 'false') {
        row.push(false);
      }
    }
    controls.push({row, selector, afterEditSelector});
  }
  return controls.filter(({selector}) => !ambiguous.has(selector));
}
