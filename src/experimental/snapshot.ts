import type {Element} from '@xmldom/xmldom';

import {xpathLiteral} from '../locators/locator-generation.js';
import {xmlToDOM} from '../locators/source-parsing.js';

export interface Control {
  row: [role: string, label: string, checked?: boolean];
  selector: string;
  afterEditSelector?: string;
  iosClassChain?: string;
}

const iosRoles = new Set([
  'Button',
  'CheckBox',
  'Switch',
  'RadioButton',
  'TextField',
  'SecureTextField',
  'Cell',
  'Link',
]);
const interactiveRoles = new Set([...iosRoles, 'ImageButton', 'EditText']);
const maxStaticTextLength = 96;

const identityAttributes = ['resource-id', 'content-desc', 'name', 'label', 'text'];
const stateAttributes = ['class', 'type', 'enabled', 'clickable', 'displayed', 'visible', 'checked', 'selected'];

interface SourceNode {
  tag: string;
  wdaDepth?: number;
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

function* wdaNodes(source: unknown, staticText?: Set<string>): Generator<SourceNode> {
  const pending = [{node: source, depth: 0, allowText: staticText !== undefined}];
  while (pending.length) {
    const {node, depth, allowText} = pending.pop() as (typeof pending)[number];
    if (!node || typeof node !== 'object' || !('type' in node) || typeof node.type !== 'string') {
      throw new Error('Invalid WDA JSON source node');
    }
    const fields: Record<string, unknown> = node;
    if (!wdaFlag(fields.isVisible) || !wdaFlag(fields.isEnabled)) {
      continue;
    }
    if (allowText && node.type === 'StaticText' && typeof fields.label === 'string') {
      const label = fields.label.replace(/\s+/gu, ' ').trim();
      if (label && label.length <= maxStaticTextLength) {
        staticText?.add(label);
      }
    }
    if (fields.children !== undefined) {
      if (!Array.isArray(fields.children)) {
        throw new Error('Invalid WDA JSON source children');
      }
      // Button labels, keyboard keys and editable (including secure) field contents
      // are not independent status text. Still traverse their subtrees for the normal projection.
      const allowChildText =
        allowText &&
        !interactiveRoles.has(node.type) &&
        node.type !== 'Keyboard' &&
        node.type !== 'TextView' &&
        node.type !== 'SearchField';
      for (let i = fields.children.length - 1; i >= 0; i--) {
        pending.push({node: fields.children[i], depth: depth + 1, allowText: allowChildText});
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
    yield {tag, wdaDepth: depth, attr: (key) => attrs[key] ?? null};
  }
}

export function controlsFromWda(source: unknown, staticText?: Set<string>, nativeRefs = false): Control[] {
  const controls = collectControls(wdaNodes(source, staticText), nativeRefs);
  if (staticText?.size) {
    for (const {row} of controls) {
      staticText.delete(row[1].replace(/\s+/gu, ' ').trim());
    }
  }
  return controls;
}

export function controlsFromXml(xml: string): Control[] {
  return collectControls(xmlNodes(xml));
}

// Reach a live target at the observed depth, walk back to the actual search root
// through eligible parents, then enumerate all matching controls under that root.
// A singleton proves both ancestry and global uniqueness in one WDA lookup.
function iosRefClassChain(role: string, depth: number | undefined, name: string | null, label: string | null) {
  if (!depth || depth > 16 || !iosRoles.has(role)) {
    return;
  }
  const identity: string[] = [];
  for (const [key, value] of Object.entries({name, label})) {
    if (!value) {
      continue;
    }
    if (value.length > 96 || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)) {
      return;
    }
    // Quote the NSPredicate string first, then escape the class-chain delimiter.
    const literal = value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('`', '``');
    identity.push(`${key} == "${literal}"`);
  }
  if (!identity.length) {
    return;
  }
  const eligible = 'enabled == 1 AND visible == 1';
  const target = `XCUIElementType${role}[\`${identity.join(' AND ')} AND ${eligible}\`]`;
  const parents = `/..[\`${eligible}\`]`.repeat(depth - 1);
  const root = `/..[\`type == "XCUIElementTypeApplication" AND ${eligible}\`]`;
  return `${'*/'.repeat(depth - 1)}${target}${parents}${root}/**/${target}`;
}

function collectControls(nodes: Iterable<SourceNode>, nativeRefs = false): Control[] {
  const controls: Control[] = [];
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  for (const {tag, attr, wdaDepth} of nodes) {
    const role = (attr('class') || attr('type') || tag).replace(/^(android\.widget\.|XCUIElementType)/, '');
    if (attr('clickable') !== 'true' && !interactiveRoles.has(role)) {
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
    const iosClassChain = nativeRefs ? iosRefClassChain(role, wdaDepth, attr('name'), attr('label')) : undefined;
    controls.push({row, selector, afterEditSelector, iosClassChain});
  }
  return controls.filter(({selector}) => !ambiguous.has(selector));
}
