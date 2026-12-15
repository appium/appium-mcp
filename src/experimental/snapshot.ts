import type {Element} from '@xmldom/xmldom';

import {xpathLiteral} from '../locators/locator-generation.js';
import {xmlToDOM} from '../locators/source-parsing.js';

export interface Control {
  row: [role: string, label: string, checked?: boolean];
  selector: string;
  afterEditSelector?: string;
  iosClassChain?: string;
}

const iosInputs = ['TextField', 'SecureTextField', 'SearchField'];
export const editableRoles = new Set([...iosInputs, 'EditText']);
const iosRoles = new Set(['Button', 'CheckBox', 'Switch', 'RadioButton', ...iosInputs, 'Cell', 'Link']);
const interactiveRoles = new Set([...iosRoles, 'ImageButton', 'EditText']);
const maxStaticTextLength = 96;

const identityAttributes = ['resource-id', 'content-desc', 'name', 'label', 'text'];
const stateAttributes = ['class', 'type', 'enabled', 'clickable', 'displayed', 'visible', 'checked', 'selected'];

interface SourceNode {
  tag: string;
  wdaDepth?: number;
  attr: (key: string) => string | null;
}

function addStaticText(labels: Set<string>, value: string) {
  const label = value.replace(/\s+/gu, ' ').trim();
  if (label && label.length <= maxStaticTextLength) {
    labels.add(label);
  }
}

function* xmlNodes(xml: string, staticText?: Set<string>): Generator<SourceNode> {
  const root = xmlToDOM(xml).documentElement;
  if (!root) {
    throw new Error('Missing source root');
  }
  const pending = [{element: root, allowText: staticText !== undefined}];
  for (let node = pending.pop(); node; node = pending.pop()) {
    const {element, allowText} = node;
    const attr = (key: string) => element.getAttribute(key);
    if (['visible', 'displayed', 'enabled'].some((key) => attr(key) === 'false')) {
      continue;
    }
    let allowChildText = allowText;
    if (allowText && staticText) {
      const className = attr('class') || element.tagName;
      const role = className.replace(/^android\.widget\./u, '');
      // Controls can contain TextViews for their captions, input contents or IME candidates.
      allowChildText =
        !interactiveRoles.has(role) &&
        !['AutoCompleteTextView', 'MultiAutoCompleteTextView', 'SearchView'].includes(role) &&
        !['clickable', 'long-clickable', 'checkable', 'editable', 'password', 'text-entry-key', 'showing-hint'].some(
          (key) => attr(key) === 'true',
        ) &&
        !className.startsWith('android.inputmethodservice.') &&
        !/^android:id\/(?:inputArea|candidatesArea|extractArea|inputExtractEditText)$/u.test(attr('resource-id') ?? '');
      if (allowChildText && className === 'android.widget.TextView' && attr('displayed') === 'true') {
        addStaticText(staticText, attr('text') ?? '');
      }
    }
    for (let child = element.lastChild; child; child = child.previousSibling) {
      if (child.nodeType === child.ELEMENT_NODE) {
        pending.push({element: child as Element, allowText: allowChildText});
      }
    }
    yield {tag: element.tagName, attr};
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
    if (allowText && staticText && node.type === 'StaticText' && typeof fields.label === 'string') {
      addStaticText(staticText, fields.label);
    }
    if (fields.children !== undefined) {
      if (!Array.isArray(fields.children)) {
        throw new Error('Invalid WDA JSON source children');
      }
      // Button labels, keyboard keys and editable (including secure) field contents
      // are not independent status text. Still traverse their subtrees for the normal projection.
      const allowChildText =
        allowText && !interactiveRoles.has(node.type) && node.type !== 'Keyboard' && node.type !== 'TextView';
      for (let i = fields.children.length - 1; i >= 0; i--) {
        pending.push({node: fields.children[i], depth: depth + 1, allowText: allowChildText});
      }
    }
    // Children and static labels are handled above. Only projected roles need selectors.
    if (!interactiveRoles.has(node.type)) {
      continue;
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
  return collectControls(wdaNodes(source, staticText), nativeRefs, staticText);
}

export function controlsFromXml(xml: string, staticText?: Set<string>, compact = false): Control[] {
  return collectControls(xmlNodes(xml, staticText), compact, staticText);
}

function removeControlLabels(controls: Control[], staticText?: Set<string>) {
  if (staticText?.size) {
    for (const {row} of controls) {
      staticText.delete(row[1].replace(/\s+/gu, ' ').trim());
    }
  }
  return controls;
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

function collectControls(nodes: Iterable<SourceNode>, compact: boolean, staticText?: Set<string>): Control[] {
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
    const label =
      attr('label') || attr('content-desc') || (!sensitive && attr('text')) || attr('name') || attr('resource-id');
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
    // Keep a stable attribute and recheck the bound WebDriver ID after editing.
    const mutableText =
      role === 'EditText' && !sensitive && attr('text') && (attr('resource-id') || attr('content-desc'));
    // Ancestor visibility can change between observing the source and resolving a ref.
    predicates.push("not(ancestor-or-self::*[@displayed='false' or @visible='false' or @enabled='false'])");
    const selector = `//*[${predicates.join(' and ')}]`;
    const afterEditSelector = mutableText
      ? `//*[${predicates.filter((p) => !p.startsWith('@text=')).join(' and ')}]`
      : undefined;
    if (seen.has(selector)) {
      ambiguous.add(selector);
    }
    seen.add(selector);
    // UiAutomator2 also emits checked=false for ordinary buttons.
    const checkable = compact && attr('checkable') === 'true';
    const state = (checkable ? ['selected'] : ['checked', 'selected']).filter((key) => attr(key) === 'true').join(' ');
    const row: Control['row'] = [role, state ? `${label} (${state})` : label];
    if (checkable || tag === 'XCUIElementTypeSwitch') {
      const value = attr(checkable ? 'checked' : 'value');
      if (value === '1' || value === 'true') {
        row.push(true);
      }
      if (value === '0' || value === 'false') {
        row.push(false);
      }
    }
    const iosClassChain =
      compact && wdaDepth ? iosRefClassChain(role, wdaDepth, attr('name'), attr('label')) : undefined;
    controls.push({row, selector, afterEditSelector, iosClassChain});
  }
  return removeControlLabels(
    controls.filter(({selector}) => !ambiguous.has(selector)),
    staticText,
  );
}
