import type {Element} from '@xmldom/xmldom';

import {xpathLiteral} from '../locators/locator-generation.js';
import {xmlToDOM} from '../locators/source-parsing.js';
import {visibleRect} from '../tools/gestures/handlers/geometry.js';

export interface Control {
  focused?: boolean;
  row: [role: string, label: string, checked?: boolean];
  origin?: LabelOrigin;
  /** Secondary native identity when the displayed label takes precedence. */
  nativeIdentifier?: string;
  nativeClass?: string;
  rowTitle?: string;
  iosScope?: IosScope;
  identifierSource?: 'resource-id' | 'name';
  /** Only an explicit native ID or an opt-in WDA placeholder. */
  editTarget?: {source: 'resource-id' | 'rawIdentifier' | 'placeholderValue'; value: string};
  inputKey?: boolean;
  selector: string;
  afterEditSelector?: string;
  iosClassChain?: string;
  nestedScroll?: boolean;
  webViewEdgeSliver?: boolean;
}

interface LabelOrigin {
  source:
    | 'label'
    | 'content-desc'
    | 'hint'
    | 'text'
    | 'name'
    | 'resource-id'
    | 'caption'
    | 'placeholderValue'
    | 'aria-label'
    | 'aria-labelledby'
    | 'innerText'
    | 'Name';
  value: string;
}

// Only use the label's own attribute. Internal selectors may contain runtime IDs,
// layout, transient state or editable values and must never become test locators.
export function labelLocator({origin, row}: Control) {
  if (!origin) {
    return null;
  }
  const {source, value} = origin;
  if (!value || value.length > maxStaticTextLength || /[\p{Cc}\p{Cs}]/u.test(value)) {
    return null;
  }
  switch (source) {
    case 'Name':
      return {strategy: 'name', selector: value};
    case 'content-desc':
      return {strategy: 'accessibility id', selector: value};
    case 'resource-id':
      return {strategy: 'id', selector: value};
    case 'aria-label':
    case 'aria-labelledby': {
      const tag = row[0] === 'Link' ? 'a[href]' : 'button';
      const escaped = value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
      return {strategy: 'css selector', selector: `${tag}[${source}="${escaped}"]`};
    }
    case 'innerText': {
      const tag = row[0] === 'Link' ? 'a[@href]' : 'button';
      return {strategy: 'xpath', selector: `//${tag}[normalize-space(.)=${xpathLiteral(value)}]`};
    }
    case 'caption':
      return null;
    default:
      return {strategy: 'xpath', selector: `//*[@${source}=${xpathLiteral(value)}]`};
  }
}

export function locatorFields<T extends {locator: unknown}>(
  query: string | string[] | undefined,
  lookup: (label: string) => T | null,
) {
  if (query === undefined) {
    return {};
  }
  if (typeof query === 'string') {
    return {target: lookup(query)};
  }
  return {targets: query.map((label) => ({label, ...(lookup(label) ?? {locator: null})}))};
}

export function controlTarget(control: Control, ref: number) {
  const {origin} = control;
  return origin ? {ref, labelSource: origin.source, locator: labelLocator(control)} : null;
}

export function targetLocator(controls: Control[], label: string, scope?: {role: string; title?: string}) {
  let ref = -1;
  for (const [index, {row, rowTitle}] of controls.entries()) {
    if (
      row[1] !== label ||
      (scope && row[0] !== scope.role) ||
      (scope?.title !== undefined && rowTitle !== scope.title)
    ) {
      continue;
    }
    if (ref !== -1) {
      return null;
    }
    ref = index;
  }
  return ref < 0 ? null : controlTarget(controls[ref], ref);
}

// Structural containers may have visible, enabled children even when WDA hides the container.
const iosContainers = ['Other', 'CollectionView'];
const containerXPath = iosContainers.map((type) => `self::XCUIElementType${type}`).join(' or ');
const containerPredicate = iosContainers.map((type) => `type == "XCUIElementType${type}"`).join(' OR ');
const iosInputs = ['TextField', 'SecureTextField', 'SearchField'];
export const editableRoles = new Set([...iosInputs, 'EditText']);
const iosTapRoles = new Set(['Button', 'CheckBox', 'Switch', 'RadioButton', 'Link']);
const iosRoles = new Set([...iosTapRoles, ...iosInputs, 'Cell']);
const interactiveRoles = new Set([...iosRoles, 'ImageButton', 'EditText']);
// Shorten common display roles only. The locator still uses the full class.
const compactRoles = new Map([
  ['android.view.View', 'View'],
  ['com.google.android.material.floatingactionbutton.FloatingActionButton', 'FloatingActionButton'],
]);
const maxStaticTextLength = 96;

export const androidAttributeNames = ['resource-id', 'content-desc', 'enabled'] as const;
type AndroidAttribute = (typeof androidAttributeNames)[number];
type Values = Partial<Record<AndroidAttribute, string | boolean>>;

export function disabledButton(attr: SourceNode['attr'], role: string) {
  const label = attr('content-desc');
  if (
    label?.trim() &&
    label.length <= 96 &&
    !/[\p{Cc}\p{Cs}]/u.test(label) &&
    role === 'android.widget.Button' &&
    attr('enabled') === 'false' &&
    attr('displayed') === 'true' &&
    attr('password') !== 'true' &&
    attr('editable') !== 'true'
  ) {
    return label;
  }
}

// The next watch may use an ordinary snapshot as its baseline. Keep label
// states for omitted controls without retaining their selectors or refs.
export interface LabelEvidence {
  locatorTitle?: string;
  /** Only role names for omitted, non-editable controls whose label is their native ID. */
  repeatedRoles?: Set<string>;
  /** Check visible nodes and count label matches before selector deduplication. */
  sequence?: {pkg: string; blocked?: boolean; candidates: string[]};
  /** Exact status requested for this Android read only. */
  requested?: string;
  passive?: {value: string; source: 'content-desc'};
  watchedLabel?: string;
  filtered: Map<string, 'disabled' | 'ambiguous'>;
}

const displayContainers = new Set(['Application', 'Window', 'Other', 'ScrollView', 'StackView']);
export const iosDisplayIdPattern = /^[A-Za-z_][\w.-]*$/u;
export const displayIdPattern = /^[\w.]+:id\/[\w.]+$/u;
export const maxDisplayIdLength = 160;

// Request-local only. Index the final rows and labels, after filtering and deduplication.
export class SnapshotProjection {
  private readonly controls = new WeakMap<Control, Values>();
  // Count even ineligible siblings so an ambiguous ID cannot become a candidate.
  private readonly displays = new Map<string, boolean>();
  requestedText?: string;
  private readonly labels = new Map<string, Values | undefined>();

  constructor(
    private readonly keys: readonly AndroidAttribute[],
    readonly options: {
      inspect?: (attr: SourceNode['attr'], className: string) => void;
      displayPackage?: string;
      bundleId?: string;
      accessibilityId?: string;
      resourceId?: string;
      changedFrom?: string;
    } = {},
  ) {}

  beginRead() {
    this.labels.clear();
    this.requestedText = undefined;
    this.displays.clear();
  }

  get displayIds() {
    return [...this.displays]
      .filter(([, safe]) => safe)
      .slice(0, 6)
      .map(([id]) => id);
  }

  inspectIosDisplays(source: unknown) {
    this.beginRead();
    const requested = this.options.accessibilityId;
    // Count collisions even in hidden, disabled or interactive subtrees.
    const pending = [{node: source, allowed: isWdaNode(source) && source.type === 'Application'}];
    for (let visit = pending.pop(); visit; visit = pending.pop()) {
      const {node, allowed} = visit;
      if (!isWdaNode(node) || (node.children !== undefined && !Array.isArray(node.children))) {
        throw new Error('Invalid WDA display source');
      }
      const children = node.children ?? [];
      const visible = allowed && wdaTrue(node.isVisible) && wdaTrue(node.isEnabled);
      const descend = visible && displayContainers.has(node.type);
      for (let i = children.length - 1; i >= 0; i--) {
        pending.push({node: children[i], allowed: descend});
      }
      // WDA name may fall back to a label. It can invalidate an ID, never create one.
      const ids = node.rawIdentifier === node.name ? [node.name] : [node.rawIdentifier, node.name];
      for (const id of ids) {
        if (
          typeof id !== 'string' ||
          (requested && requested !== id) ||
          id.length > maxDisplayIdLength ||
          !iosDisplayIdPattern.test(id)
        ) {
          continue;
        }
        const text = visible && !this.displays.has(id) && !children.length ? iosDisplayText(node, id) : undefined;
        this.displays.set(id, !!text);
        if (requested) {
          this.requestedText = text;
        }
      }
    }
  }

  inspectDisplay(attr: SourceNode['attr'], role: string, eligible: boolean) {
    const {displayPackage, resourceId} = this.options;
    const id = attr('resource-id');
    if (
      !id ||
      (resourceId && id !== resourceId) ||
      id.length > maxDisplayIdLength ||
      !id.startsWith(displayPackage + ':id/') ||
      !displayIdPattern.test(id)
    ) {
      return;
    }
    const safe = eligible && !this.displays.has(id) && attr('package') === displayPackage;
    const text = safe ? displayText(attr, role) : null;
    this.displays.set(id, !!text);
    if (resourceId) {
      this.requestedText = text ?? undefined;
      if (text) {
        this.record(text, attr);
      }
    }
  }

  record(target: Control | string, attr: SourceNode['attr']) {
    if (!this.keys.length) {
      return;
    }
    const values: Values = {};
    for (const key of this.keys) {
      const value = attr(key);
      if (key === 'enabled') {
        if (value === 'true' || value === 'false') {
          values[key] = value === 'true';
        }
      } else if (value?.trim() && value.length <= maxStaticTextLength) {
        values[key] = value;
      }
    }
    if (typeof target === 'string') {
      // Two nodes can collapse into the same normalized status label.
      this.labels.set(target, this.labels.has(target) ? undefined : values);
    } else {
      this.controls.set(target, values);
    }
  }

  project(controls: Control[], text?: string[]) {
    if (!this.keys.length) {
      return undefined;
    }
    const indexed = (values: (Values | undefined)[]) =>
      Object.fromEntries(values.flatMap((v, i) => (v && Object.keys(v).length ? [[i, v]] : [])));
    return {
      attributes: indexed(controls.map((c) => this.controls.get(c))),
      ...(text ? {textAttributes: indexed(text.map((label) => this.labels.get(label)))} : {}),
    };
  }
}

const identityAttributes = ['resource-id', 'content-desc', 'name', 'label'];
const identityWithText = [...identityAttributes, 'text'];
const stateAttributes = ['class', 'type', 'enabled', 'clickable', 'displayed', 'visible', 'checked', 'selected'];

interface SourceNode {
  scope?: IosScope;
  focused?: boolean;
  nestedScroll?: boolean;
  webViewEdgeSliver?: boolean;
  tag: string;
  hint?: string;
  wdaDepth?: number;
  caption?: ReturnType<typeof androidCaption>;
  attr: (key: string) => string | null;
}

function addStaticText(labels: Set<string>, value: string) {
  const label = value.replace(/\s+/gu, ' ').trim();
  if (label && label.length <= maxStaticTextLength) {
    labels.add(label);
    return label;
  }
}

// Android Settings puts the title one layout below the row. Compose lists
// often put it directly on a child. Bind the caption to the parent on every lookup.
const androidLayout = /^android\.(?:view\.View(?:Group)?|widget\.(?:LinearLayout|RelativeLayout|FrameLayout))$/u;
const unsafeCaptionFlags = [
  'clickable',
  'long-clickable',
  'checkable',
  'editable',
  'password',
  'text-entry-key',
  'showing-hint',
  'hint',
];
const passive =
  "not(@enabled='false' or @displayed='false' or @visible='false' or " +
  unsafeCaptionFlags.map((key) => `@${key}='true'`).join(' or ') +
  ')';

// Both callers already reject hidden subtrees. Require positive evidence on the
// label itself and reuse the source's visibility attribute for live lookups.
function labelVisibility(attr: SourceNode['attr']) {
  const key = attr('displayed') === null ? 'visible' : 'displayed';
  return attr(key) === 'true' ? key : undefined;
}

function androidCaption(parent: Element, inWebView: boolean, requestedTitle?: string) {
  const candidates: {text: string; predicate: string; title: boolean}[] = [];
  function visit(element: Element, prefix: string, remaining: number) {
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== child.ELEMENT_NODE) {
        continue;
      }
      const node = child as Element;
      const attr = (key: string) => node.getAttribute(key);
      if (
        unsafeCaptionFlags.some((key) => attr(key) === 'true') ||
        ['enabled', 'displayed', 'visible'].some((key) => attr(key) === 'false')
      ) {
        continue;
      }
      const role = attr('class') || node.tagName;
      if (remaining && (androidLayout.test(role) || (requestedTitle && role === 'androidx.cardview.widget.CardView'))) {
        visit(node, `${prefix}*[${passive} and @class=${xpathLiteral(role)}]/`, remaining - 1);
        continue;
      }
      const text = attr('text');
      const visibility = labelVisibility(attr);
      if (role !== 'android.widget.TextView' || !visibility || !text?.trim() || text.length > maxStaticTextLength) {
        continue;
      }
      const title = attr('resource-id') === 'android:id/title';
      const id = title ? " and @resource-id='android:id/title'" : '';
      const predicate = `${prefix}*[${passive} and @class='android.widget.TextView' and @${visibility}='true' and @text=${xpathLiteral(text)}${id}]`;
      candidates.push({text, predicate, title});
    }
  }
  visit(parent, '', requestedTitle ? 2 : 1);
  const choices = !requestedTitle && candidates.length === 1 ? candidates : candidates.filter((c) => c.title);
  if (choices.length === 1 && (!requestedTitle || choices[0].text === requestedTitle)) {
    const {text, predicate, title} = choices[0];
    return {text, predicate, nativeTitle: title && !inWebView};
  }
  return undefined;
}

function allowsAndroidText(className: string, attr: SourceNode['attr'], allowLongPress = false) {
  const role = className.replace(/^android\.widget\./u, '');
  // Controls can contain TextViews for their captions, input contents or IME candidates.
  return (
    !interactiveRoles.has(role) &&
    !['AutoCompleteTextView', 'MultiAutoCompleteTextView', 'SearchView'].includes(role) &&
    !unsafeCaptionFlags.some((key) => (!allowLongPress || key !== 'long-clickable') && attr(key) === 'true') &&
    !className.startsWith('android.inputmethodservice.') &&
    !/^android:id\/(?:inputArea|candidatesArea|extractArea|inputExtractEditText)$/u.test(attr('resource-id') ?? '')
  );
}

// Chromium can expose status text as a passive leaf in the accessibility tree.
function isWebViewLabel(element: Element, attr: SourceNode['attr']) {
  return (
    !element.firstChild &&
    attr('focusable') === 'false' &&
    attr('clickable') === 'false' &&
    !attr('input-type') &&
    !attr('hint')
  );
}

function webViewHint(className: string, attr: SourceNode['attr']) {
  // The hint can be the only stable label for a WebView input.
  const hint = className === 'android.widget.EditText' ? attr('hint') : null;
  return hint?.trim() ? hint : undefined;
}

function androidBounds(value: string | null) {
  const match = value?.match(/^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/u);
  if (!match) {
    return;
  }
  const [x, y, right, bottom] = match.slice(1).map(Number);
  return bounds({x, y, width: right - x, height: bottom - y});
}

// A focusable leaf can announce a status. Keep it out of the ref list and text budget.
function matchPassiveDescription(attr: SourceNode['attr'], requested: string) {
  const value = attr('content-desc');
  if (
    value !== requested ||
    value.length > maxStaticTextLength ||
    !labelVisibility(attr) ||
    attr('enabled') !== 'true' ||
    attr('clickable') !== 'false' ||
    attr('a11y-important') !== 'true' ||
    attr('text') ||
    attr('hint') ||
    attr('input-type')
  ) {
    return;
  }
  const area = androidBounds(attr('bounds'));
  if (area && area.width > 0 && area.height > 0 && area.x + area.width > 0 && area.y + area.height > 0) {
    return value;
  }
}

// Read a named display only for this response. Never promote it to a ref or retained status.
function displayText(attr: SourceNode['attr'], className: string) {
  const text = attr('text');
  if (
    className === 'android.widget.TextView' &&
    labelVisibility(attr) &&
    attr('enabled') === 'true' &&
    attr('password') === 'false' &&
    attr('clickable') === 'false' &&
    attr('focusable') === 'false' &&
    attr('checkable') === 'false' &&
    !attr('hint') &&
    !attr('input-type') &&
    allowsAndroidText(className, attr, true) &&
    text?.trim() &&
    text.length <= maxStaticTextLength &&
    !/[\p{Cc}\p{Cs}]/u.test(text)
  ) {
    return text;
  }
  return null;
}

function* xmlNodes(
  xml: string,
  staticText?: Set<string>,
  attributes?: SnapshotProjection,
  evidence?: LabelEvidence,
): Generator<SourceNode> {
  const root = xmlToDOM(xml).documentElement;
  if (!root) {
    throw new Error('Missing source root');
  }
  const pending: {
    element: Element;
    allowText: boolean;
    inputAncestor?: boolean;
    inWebView: boolean;
    viewport?: Bounds;
    scrollDepth: number;
  }[] = [{element: root, allowText: true, inWebView: false, scrollDepth: 0}];
  for (let node = pending.pop(); node; node = pending.pop()) {
    const {element, allowText, inWebView, viewport} = node;
    const attr = (key: string) => element.getAttribute(key);
    if (attr('visible') === 'false' || attr('displayed') === 'false') {
      continue;
    }
    const guard = evidence?.sequence;
    if (
      guard &&
      ((attr('package') && attr('package') !== guard.pkg) ||
        /Dialog|PopupWindow/i.test(attr('class') ?? element.tagName) ||
        /(?:android:id\/(?:alertTitle|button[123]|parentPanel)|:id\/dialog)/i.test(attr('resource-id') ?? ''))
    ) {
      guard.blocked = true;
    }
    const className = attr('class') || element.tagName;
    // UiAutomator2 can report displayed WebView buttons beyond a scrollable
    // ancestor's edges. Those labels must not stop untilLabel one page early.
    const childInWebView = inWebView || className === 'android.webkit.WebView';
    const isScroller = attr('scrollable') === 'true';
    // Count independently exposed scroll containers. An internal scrolling
    // view hidden from accessibility does not add a second gesture target.
    const scrollDepth = node.scrollDepth + Number(isScroller && attr('a11y-important') === 'true');
    const webScroller = childInWebView && isScroller;
    const rect = viewport || webScroller ? androidBounds(attr('bounds')) : undefined;
    const visible = viewport && rect ? visibleRect(rect, viewport) : rect;
    if (visible && (!visible.width || !visible.height)) {
      continue;
    }
    const childViewport = webScroller && visible ? visible : viewport;
    attributes?.options.inspect?.(attr, className);
    if (attributes?.options.displayPackage) {
      attributes.inspectDisplay(
        attr,
        className,
        allowText && !node.inputAncestor && !inWebView && !element.firstChild && !isScroller,
      );
    }
    if (attr('enabled') === 'false') {
      const label = evidence && disabledButton(attr, className);
      if (evidence && label) {
        evidence.filtered.set(label, evidence.filtered.has(label) ? 'ambiguous' : 'disabled');
      }
      continue;
    }
    const allowChildText = allowText && allowsAndroidText(className, attr);
    if (
      evidence?.requested &&
      allowChildText &&
      !inWebView &&
      className === 'android.view.View' &&
      !element.firstChild &&
      !isScroller
    ) {
      const value = matchPassiveDescription(attr, evidence.requested);
      if (value) {
        evidence.passive = {value, source: 'content-desc'};
      }
    }
    if (
      staticText &&
      allowChildText &&
      labelVisibility(attr) &&
      (className === 'android.widget.TextView' ||
        (inWebView && className === 'android.view.View' && isWebViewLabel(element, attr)))
    ) {
      const label = addStaticText(staticText, attr('text') ?? '');
      if (label && attributes && !attributes.options.displayPackage) {
        attributes.record(label, attr);
      }
    }
    const inputAncestor =
      node.inputAncestor || !!(attributes?.options.displayPackage && (attr('hint') || attr('input-type')));
    for (let child = element.lastChild; child; child = child.previousSibling) {
      if (child.nodeType === child.ELEMENT_NODE) {
        pending.push({
          element: child as Element,
          allowText: allowChildText,
          inputAncestor,
          inWebView: childInWebView,
          viewport: childViewport,
          scrollDepth,
        });
      }
    }
    const rowTitle = allowText && !inWebView && attr('resource-id') ? evidence?.locatorTitle : undefined;
    const needsCaption =
      androidLayout.test(className) && !attr('text') && !attr('content-desc') && !attr('resource-id');
    const caption =
      allowText &&
      attr('clickable') === 'true' &&
      (rowTitle || needsCaption) &&
      !['password', 'editable', 'text-entry-key', 'showing-hint'].some((key) => attr(key) === 'true')
        ? androidCaption(element, inWebView, rowTitle)
        : undefined;
    const hint = inWebView ? webViewHint(className, attr) : undefined;
    // UiAutomator2 can clip a neighbouring WebView card to a few pixels
    // *inside* the viewport. Keep its ref, but flag the narrow strip for scrolling.
    const webViewEdgeSliver =
      viewport &&
      visible &&
      (visible.x === viewport.x || visible.x + visible.width === viewport.x + viewport.width) &&
      visible.width < 0.02 * Math.min(viewport.width, visible.height);
    yield {tag: element.tagName, attr, caption, hint, nestedScroll: scrollDepth > 1, webViewEdgeSliver};
  }
}

// WDA's JSON source uses unprefixed exclusion keys and is-prefixed boolean fields.
/** Include focus only for tvOS remote navigation. */
export function wdaSourceExclusions(inputRefs: boolean, tvos = false): string {
  const excluded = ['accessible', 'nativeAccessibilityElement', 'frame', 'nativeFrame'];
  if (!tvos) {
    excluded.push('focused');
  }
  excluded.push('customActions');
  if (!inputRefs) {
    excluded.push('placeholderValue');
  }
  excluded.push('minValue', 'maxValue');
  return excluded.join(',');
}

function wdaTrue(value: unknown) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function wdaFlag(value: unknown): boolean {
  if (wdaTrue(value)) {
    return true;
  }
  if ([false, 0, '0', 'false'].some((flag) => flag === value)) {
    return false;
  }
  throw new Error('WDA JSON source is missing a valid visibility or enabled flag');
}

type Bounds = {x: number; y: number; width: number; height: number};

function bounds(value: unknown): Bounds | undefined {
  if (!value || typeof value !== 'object') {
    return;
  }
  const {x, y, width, height} = value as Bounds;
  if ([x, y, width, height].every(Number.isFinite) && width > 0 && height > 0) {
    return {x, y, width, height};
  }
}

// WDA can mark a full-window SwiftUI layout invisible while its direct children
// are visible. Never reopen a subtree: only admit individual on-screen text leaves.
function isVisibleAreaLabel(child: unknown, frame: Bounds, heading?: string) {
  if (!child || typeof child !== 'object') {
    return false;
  }
  const item = child as Record<string, unknown>;
  if (
    item.type !== 'StaticText' ||
    item.traits !== (heading === undefined ? 'StaticText' : 'Header, StaticText') ||
    (heading !== undefined && (item.label !== heading || item.name !== heading || item.rawIdentifier)) ||
    (item.children !== undefined && !(Array.isArray(item.children) && !item.children.length))
  ) {
    return false;
  }
  return inside(bounds(item.rect), frame);
}

function fillsWindow(rect: Bounds | undefined, frame: Bounds) {
  return (
    !!rect && rect.x === frame.x && rect.y === frame.y && rect.width === frame.width && rect.height === frame.height
  );
}

function inside(rect: Bounds | undefined, frame: Bounds) {
  return (
    !!rect &&
    rect.x >= frame.x &&
    rect.y >= frame.y &&
    rect.x + rect.width <= frame.x + frame.width &&
    rect.y + rect.height <= frame.y + frame.height
  );
}

type WdaItem = Record<string, unknown>;

function wdaItem(value: unknown): value is WdaItem {
  return !!value && typeof value === 'object';
}

// Only match a standalone label. A value may corroborate a label but can
// never supply it. Do not descend through a control to look for feedback.
function statusLeaf(item: unknown, area: Bounds, traits: string) {
  return (
    wdaItem(item) &&
    item.type === 'StaticText' &&
    item.traits === traits &&
    !item.rawIdentifier &&
    typeof item.label === 'string' &&
    !!item.label &&
    item.label === item.name &&
    (item.value == null || item.value === item.label) &&
    (item.children === undefined || (Array.isArray(item.children) && !item.children.length)) &&
    inside(bounds(item.rect), area)
  );
}

function activeItem(item: unknown): item is WdaItem {
  return wdaItem(item) && wdaFlag(item.isVisible) && wdaFlag(item.isEnabled);
}

function statusLayout(item: unknown, parent: Bounds, named: boolean) {
  if (
    !wdaItem(item) ||
    item.type !== 'Other' ||
    item.traits ||
    item.value ||
    item.rawIdentifier ||
    (named ? !item.label || item.label !== item.name : item.name || item.label) ||
    !Array.isArray(item.children) ||
    !activeItem(item)
  ) {
    return;
  }
  const area = bounds(item.rect);
  if (area && inside(area, parent)) {
    return {area, children: item.children as unknown[]};
  }
}

function input(item: unknown): item is WdaItem {
  return wdaItem(item) && typeof item.type === 'string' && iosInputs.includes(item.type) && activeItem(item);
}

function submit(item: unknown) {
  return wdaItem(item) && item.type === 'Button' && activeItem(item);
}

function normalizeFeedback(value: string) {
  return value.replace(/\s+/gu, ' ').trim().toLowerCase();
}

// Include hidden and disabled fields too. Empty iOS fields can report
// their own accessible label as the value, which is not distinct input.
function inputValues(fields: unknown[]) {
  const values: string[] = [];
  for (const field of fields) {
    if (!wdaItem(field) || !iosInputs.includes(String(field.type))) {
      continue;
    }
    const value = field.value;
    if (typeof value === 'string' && value !== field.label) {
      const normalized = normalizeFeedback(value);
      if (normalized) {
        values.push(normalized);
      }
    }
  }
  return values;
}

// Match individual leaves, never grant text access to a whole scroll view or web form.
function rememberLabel(
  labels: WeakSet<object>,
  item: unknown,
  area: Bounds,
  getValues: () => string[],
  header = false,
) {
  if (!wdaItem(item) || !statusLeaf(item, area, header ? 'Header, StaticText' : 'StaticText')) {
    return;
  }
  const values = getValues();
  if (values.length) {
    const text = normalizeFeedback(String(item.label));
    if (values.some((value) => text.includes(value))) {
      return;
    }
  }
  labels.add(item);
}

function scrollLabels(labels: WeakSet<object>, scroll: unknown, frame: Bounds) {
  if (
    !wdaItem(scroll) ||
    scroll.type !== 'ScrollView' ||
    scroll.name ||
    scroll.label ||
    scroll.value ||
    scroll.traits ||
    scroll.rawIdentifier ||
    !fillsWindow(bounds(scroll.rect), frame) ||
    !Array.isArray(scroll.children) ||
    !activeItem(scroll)
  ) {
    return;
  }
  for (const group of scroll.children) {
    const content = statusLayout(group, frame, false);
    if (!content) {
      continue;
    }
    const {area, children: rows} = content;
    // Scan siblings once, only for groups with eligible labels in this snapshot.
    let values: string[] | undefined;
    const getValues = () => (values ??= inputValues(rows));
    for (const [i, row] of rows.entries()) {
      const beforeButton = rows[i - 2];
      if (wdaItem(row) && row.traits === 'Header, StaticText') {
        rememberLabel(labels, row, area, getValues, true);
      } else if (
        (input(rows[i - 1]) && submit(rows[i + 1])) ||
        (input(beforeButton) && beforeButton.type !== 'SecureTextField' && submit(rows[i - 1]))
      ) {
        rememberLabel(labels, row, area, getValues);
      }
    }
  }
}

// WebKit groups a search result after the form, and a validation message
// between the last input and submit button. Both have a single text child.
function webFormLabels(labels: WeakSet<object>, main: unknown, frame: Bounds) {
  const section = statusLayout(main, frame, true);
  if (!section) {
    return;
  }
  for (const [i, child] of section.children.entries()) {
    const form = statusLayout(child, section.area, true);
    if (!form) {
      continue;
    }
    const rows = form.children;
    if (!submit(rows.at(-1))) {
      continue;
    }
    const search = rows.length === 2 && input(rows[0]) && rows[0].type === 'SearchField';
    if (!search && (rows.length < 3 || !rows.slice(0, -2).every(input))) {
      continue;
    }
    const group = search
      ? statusLayout(section.children[i + 1], section.area, false)
      : statusLayout(rows.at(-2), form.area, true);
    if (group && group.children.length === 1) {
      rememberLabel(labels, group.children[0], group.area, () => inputValues(rows));
    }
  }
}

type WdaNode = WdaItem & {type: string};

function iosDisplayText(node: WdaNode, id: string) {
  const label = node.label;
  if (
    id === node.rawIdentifier &&
    id === node.name &&
    node.type === 'StaticText' &&
    node.traits === 'StaticText' &&
    typeof label === 'string' &&
    label !== id &&
    label.trim() &&
    label.length <= maxStaticTextLength &&
    !/[\p{Cc}\p{Cs}]/u.test(label) &&
    (node.value == null || node.value === label)
  ) {
    return label;
  }
}

function isWdaNode(value: unknown): value is WdaNode {
  return wdaItem(value) && 'type' in value && typeof value.type === 'string';
}

const iosScopeRoles = new Set(['Cell', 'NavigationBar', 'Toolbar', 'SegmentedControl']);

// iOS formats times with nonbreaking spaces. Keep the exact live label in the binding.
function matchesIosTitle(node: WdaNode, title: string) {
  if (!node.label) {
    return node.name === title;
  }
  const spaces = /[\u00a0\u202f]/gu;
  return typeof node.label === 'string' && node.label.replace(spaces, ' ') === title.replace(spaces, ' ');
}

interface IosScope {
  type: string;
  label?: string;
  title: string;
  id: string;
  wrappers: number;
}

// Only cross the observed layout nodes, never an arbitrary descendant axis.
export const iosLayoutStep =
  "XCUIElementTypeOther[@visible='true' and @enabled='true' and not(string(@name)) and not(string(@label)) and not(string(@value))]";

interface WdaVisit {
  scope?: IosScope;
  node: unknown;
  depth: number;
  allowText: boolean;
  inWebView: boolean;
  webHost: boolean;
  windowBounds?: Bounds;
}

function wdaLayout(
  {allowText, inWebView, webHost, windowBounds}: WdaVisit,
  node: WdaNode,
  visible: boolean,
  singleChild: boolean,
) {
  // WebKit can mark an anonymous layout wrapper invisible while its status label is visible.
  // Keep the visibility check on the label itself and never restore text below a field.
  const anonymousLayout = node.type === 'Other' && !node.name && !node.label && !node.value && !node.traits;
  const webLayout = inWebView && anonymousLayout;
  const frame = node.type === 'Window' ? bounds(node.rect) : windowBounds;
  const rect =
    allowText && !visible && !inWebView && anonymousLayout && !node.rawIdentifier && frame
      ? bounds(node.rect)
      : undefined;
  const nativeFrame = frame && fillsWindow(rect, frame) ? frame : undefined;
  // A hidden full-window native host can wrap a visible WKWebView. Carry a
  // separate permission through full-window layout nodes, never allowText.
  const webRect = webHost && frame && !node.rawIdentifier ? bounds(node.rect) : undefined;
  const passWebHost = !!(
    webRect &&
    frame &&
    fillsWindow(webRect, frame) &&
    (node.type === 'WebView' || (node.type === 'Other' && (visible || anonymousLayout))) &&
    !node.traits &&
    !node.value
  );
  const heading =
    webRect &&
    frame &&
    visible &&
    node.type === 'Other' &&
    node.traits === 'Header' &&
    node.value === '1' &&
    singleChild &&
    typeof node.label === 'string' &&
    node.label &&
    node.name === node.label &&
    inside(webRect, frame)
      ? node.label
      : undefined;
  // Button labels, keyboard keys and editable (including secure) field contents
  // are not independent status text. Still traverse their subtrees for the normal projection.
  const allowChildText =
    allowText &&
    (visible || webLayout) &&
    !interactiveRoles.has(node.type) &&
    node.type !== 'Keyboard' &&
    node.type !== 'TextView';
  return {frame, nativeFrame, webRect, passWebHost, heading, allowChildText, anonymousLayout};
}

function wdaControlNode(node: WdaNode, depth: number, inputRefs: boolean): SourceNode {
  const tag = 'XCUIElementType' + node.type;
  const attrs: Record<string, string> = {type: tag, visible: 'true', enabled: 'true'};
  for (const key of ['label', 'name']) {
    const value = node[key];
    if (typeof value === 'string') {
      attrs[key] = value;
    }
  }
  if ((node.type === 'TextField' || node.type === 'SearchField') && typeof node.rawIdentifier === 'string') {
    attrs.rawIdentifier = node.rawIdentifier;
  }
  // A placeholder is a stable hint. Never promote editable values to labels.
  if (
    inputRefs &&
    (node.type === 'TextField' || node.type === 'SearchField') &&
    !attrs.name &&
    !attrs.label &&
    typeof node.placeholderValue === 'string'
  ) {
    attrs.placeholderValue = node.placeholderValue;
  }
  // A button's value can be an app-defined string. Only a trait confirms selection.
  if (typeof node.traits === 'string' && /(?:^|,)\s*Selected(?:,|$)/u.test(node.traits)) {
    attrs.traits = 'Selected';
  }
  if (node.type === 'Switch' && ['0', '1', 'true', 'false'].includes(String(node.value))) {
    attrs.value = String(node.value);
  }
  return {tag, wdaDepth: depth, focused: wdaTrue(node.isFocused), attr: (key) => attrs[key] ?? null};
}

function* wdaNodes(
  source: unknown,
  staticText?: Set<string>,
  inputRefs = false,
  requested?: {title: string; matches: number},
): Generator<SourceNode> {
  const recovered = new WeakSet<object>();
  const pending: WdaVisit[] = [
    {
      node: source,
      depth: 0,
      allowText: staticText !== undefined || requested !== undefined,
      inWebView: false,
      webHost: false,
    },
  ];
  for (let visit = pending.pop(); visit; visit = pending.pop()) {
    const {node, depth, allowText, inWebView} = visit;
    if (!isWdaNode(node)) {
      throw new Error('Invalid WDA JSON source node');
    }
    const visible = wdaFlag(node.isVisible);
    if ((!visible && !iosContainers.includes(node.type)) || !wdaFlag(node.isEnabled)) {
      continue;
    }
    if (
      staticText &&
      node.type === 'StaticText' &&
      (allowText || recovered.has(node)) &&
      typeof node.label === 'string'
    ) {
      addStaticText(staticText, node.label);
    }
    // Count candidate containers before row filtering, including empty and unidentified ones.
    const web = inWebView || node.type === 'WebView';
    let scope: IosScope | undefined;
    if (requested && allowText && !web && iosScopeRoles.has(node.type) && matchesIosTitle(node, requested.title)) {
      requested.matches++;
      if (typeof node.rawIdentifier === 'string' && node.rawIdentifier && node.rawIdentifier === node.name) {
        scope = {
          title: requested.title,
          id: node.rawIdentifier,
          type: 'XCUIElementType' + node.type,
          label: typeof node.label === 'string' ? node.label : undefined,
          wrappers: 0,
        };
      }
    }
    if (node.children !== undefined) {
      if (!Array.isArray(node.children)) {
        throw new Error('Invalid WDA JSON source children');
      }
      const singleChild = node.children.length === 1;
      const layout = wdaLayout(visit, node, visible, singleChild);
      const {frame, nativeFrame, webRect, passWebHost, heading, allowChildText} = layout;
      if (nativeFrame && singleChild) {
        scrollLabels(recovered, node.children[0], nativeFrame);
      }
      if (passWebHost && frame && visible && node.type === 'Other' && node.label && node.name === node.label) {
        for (const child of node.children) {
          webFormLabels(recovered, child, frame);
        }
      }
      if (visit.scope && visit.scope.wrappers < 2 && layout.anonymousLayout && visible && !node.rawIdentifier) {
        scope = {...visit.scope, wrappers: visit.scope.wrappers + 1};
      }
      for (let i = node.children.length - 1; i >= 0; i--) {
        const child: unknown = node.children[i];
        pending.push({
          node: child,
          scope,
          depth: depth + 1,
          allowText:
            allowChildText ||
            (!!nativeFrame && isVisibleAreaLabel(child, nativeFrame)) ||
            (!!heading && !!webRect && isVisibleAreaLabel(child, webRect, heading)),
          webHost: passWebHost || (!!nativeFrame && singleChild && isWdaNode(child) && child.type === 'WebView'),
          inWebView: web,
          windowBounds: frame,
        });
      }
    }
    // Children and static labels are handled above. Only projected roles need selectors.
    if (interactiveRoles.has(node.type)) {
      const control = wdaControlNode(node, depth, inputRefs);
      if (visit.scope && iosTapRoles.has(node.type) && node.name) {
        control.scope = visit.scope;
      }
      yield control;
    }
  }
}

export function controlsFromWda(
  source: unknown,
  staticText?: Set<string>,
  inputRefs = false,
  evidence?: LabelEvidence,
): Control[] {
  const requested = evidence?.locatorTitle ? {title: evidence.locatorTitle, matches: 0} : undefined;
  const nodes = wdaNodes(source, staticText, inputRefs, requested);
  const controls = collectControls(nodes, staticText, undefined, evidence);
  return requested && requested.matches > 1 ? controls.filter((c) => !c.iosScope) : controls;
}

export function controlsFromXml(
  xml: string,
  staticText?: Set<string>,
  attributes?: SnapshotProjection,
  evidence?: LabelEvidence,
): Control[] {
  attributes?.beginRead();
  return collectControls(xmlNodes(xml, staticText, attributes, evidence), staticText, attributes, evidence);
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
  const parent = `enabled == 1 AND (visible == 1 OR ${containerPredicate})`;
  const parents = `/..[\`${parent}\`]`.repeat(depth - 1);
  const root = `/..[\`type == "XCUIElementTypeApplication" AND ${eligible}\`]`;
  return `${'*/'.repeat(depth - 1)}${target}${parents}${root}/**/${target}`;
}

function controlLabel({attr, hint, caption, wdaDepth}: SourceNode, useText: boolean): LabelOrigin | undefined {
  const from = (source: LabelOrigin['source'], value = attr(source)) => (value ? {source, value} : undefined);
  return (
    from('label') ??
    from('content-desc') ??
    from('hint', hint ?? null) ??
    (useText ? from('text') : undefined) ??
    from('name') ??
    from('resource-id') ??
    from('caption', caption?.text ?? null) ??
    (wdaDepth !== undefined ? from('placeholderValue') : undefined)
  );
}

function controlSelectors(
  {tag, attr, hint, caption, wdaDepth, scope}: SourceNode,
  role: string,
  label: string,
  useText: boolean,
) {
  const keys = useText ? identityWithText : identityAttributes;
  const predicates = [`name()=${xpathLiteral(tag)}`];
  if (scope) {
    const path = `parent::${iosLayoutStep}/`.repeat(scope.wrappers);
    const labelCheck = scope.label ? `@label=${xpathLiteral(scope.label)}` : 'not(string(@label))';
    predicates.push(`${path}parent::${scope.type}[@name=${xpathLiteral(scope.id)} and ${labelCheck}]`);
    // A stale tap could undo a toggle that has already reached its desired state.
    const value = role === 'Switch' && attr('value');
    if (value) {
      predicates.push(`@value=${xpathLiteral(value)}`);
    }
  }
  if (hint) {
    predicates.push(`@hint=${xpathLiteral(hint)}`);
  }
  if (wdaDepth !== undefined && attr('placeholderValue')) {
    predicates.push(`@placeholderValue=${xpathLiteral(label)}`);
  }
  for (const key of [...keys, ...stateAttributes]) {
    const value = attr(key);
    if (value) {
      predicates.push(`@${key}=${xpathLiteral(value)}`);
    }
  }
  // Android text can be part of the source selector and change after our own edit.
  // Keep a stable attribute and recheck the bound WebDriver ID after editing.
  const mutableText = role === 'EditText' && useText && attr('text') && (attr('resource-id') || attr('content-desc'));
  // Ancestor visibility can change between observing the source and resolving a ref.
  if (caption) {
    predicates.push(
      caption.predicate,
      "not(@password='true' or @editable='true' or @text-entry-key='true' or @showing-hint='true')",
    );
  }
  const hidden = wdaDepth !== undefined ? `(@visible='false' and not(${containerXPath}))` : "@visible='false'";
  predicates.push(`not(ancestor-or-self::*[@displayed='false' or ${hidden} or @enabled='false'])`);
  const selector = `//*[${predicates.join(' and ')}]`;
  const afterEditSelector = mutableText
    ? `//*[${predicates.filter((p) => !p.startsWith('@text=')).join(' and ')}]`
    : undefined;
  return {selector, afterEditSelector};
}

function controlRow({tag, attr, wdaDepth}: SourceNode, role: string, label: string): Control['row'] {
  // UiAutomator2 also emits checked=false for ordinary buttons.
  const checkable = attr('checkable') === 'true';
  const state = (checkable ? ['selected'] : ['checked', 'selected']).filter((key) => attr(key) === 'true').join(' ');
  const displayRole = compactRoles.get(role) ?? role;
  const status = wdaDepth !== undefined && attr('traits') === 'Selected' ? 'selected' : state;
  const row: Control['row'] = [displayRole, status ? `${label} (${status})` : label];
  if (checkable || tag === 'XCUIElementTypeSwitch') {
    const value = attr(checkable ? 'checked' : 'value');
    if (value === '1' || value === 'true') {
      row.push(true);
    }
    if (value === '0' || value === 'false') {
      row.push(false);
    }
  }
  return row;
}

function controlFromNode(node: SourceNode): Control | undefined {
  const {tag, attr, wdaDepth, hint} = node;
  const nativeClass = attr('class') || attr('type') || tag;
  const role = nativeClass.replace(/^(android\.widget\.|XCUIElementType)/, '');
  if (attr('clickable') !== 'true' && !interactiveRoles.has(role)) {
    return;
  }
  const sensitive = attr('password') === 'true' || role === 'SecureTextField';
  const useText = !sensitive && !hint;
  const origin = controlLabel(node, useText);
  if (!origin) {
    return;
  }
  const label = origin.value;
  const {selector, afterEditSelector} = controlSelectors(node, role, label, useText);
  const row = controlRow(node, role, label);
  // The unscoped class chain can resolve a different row after a UI change.
  const iosClassChain =
    wdaDepth && !node.scope ? iosRefClassChain(role, wdaDepth, attr('name'), attr('label')) : undefined;
  const safe = !sensitive && !editableRoles.has(role) && attr('editable') !== 'true';
  let editTarget: Control['editTarget'];
  if (!sensitive && role === 'EditText') {
    const value = attr('resource-id');
    if (value) {
      editTarget = {source: 'resource-id', value};
    }
  } else if (!sensitive && wdaDepth !== undefined && (role === 'TextField' || role === 'SearchField')) {
    const value = attr('rawIdentifier');
    if (value) {
      editTarget = {source: 'rawIdentifier', value};
    } else if (origin.source === 'placeholderValue') {
      editTarget = {source: 'placeholderValue', value: origin.value};
    }
  }
  const identifier = safe && (attr('resource-id') || attr('name'));
  // Android can expose a spoken description instead of the digit printed on a key.
  const inputKey = attr('text-entry-key') === 'true' || /^\p{Nd}+$/u.test(attr('text')?.trim() ?? '');
  return {
    row,
    selector,
    afterEditSelector,
    iosClassChain,
    ...(node.focused ? {focused: true} : {}),
    ...(safe ? {origin} : {}),
    ...(identifier || (safe && node.caption?.nativeTitle) ? {nativeClass} : {}),
    ...(identifier
      ? {
          nativeIdentifier: identifier,
          ...(node.scope ? {rowTitle: node.scope.title, iosScope: node.scope} : {}),
          ...(node.caption ? {rowTitle: node.caption.text} : {}),
          identifierSource: attr('resource-id') ? ('resource-id' as const) : ('name' as const),
        }
      : {}),
    ...(editTarget ? {editTarget} : {}),
    ...(inputKey ? {inputKey: true} : {}),
    ...(node.nestedScroll ? {nestedScroll: true} : {}),
    ...(node.webViewEdgeSliver ? {webViewEdgeSliver: true} : {}),
  };
}

function collectControls(
  nodes: Iterable<SourceNode>,
  staticText?: Set<string>,
  attributes?: SnapshotProjection,
  evidence?: LabelEvidence,
): Control[] {
  const controls: Control[] = [];
  // Repeated scoped rows must remain ambiguous even if their wrapper depths differ.
  const keyFor = ({rowTitle, row, selector}: Control) =>
    rowTitle !== undefined ? JSON.stringify([row[0], row[1], rowTitle]) : selector;
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  for (const node of nodes) {
    const control = controlFromNode(node);
    if (!control) {
      continue;
    }
    evidence?.sequence?.candidates.push(control.origin?.value ?? control.row[1]);
    const key = keyFor(control);
    if (seen.has(key)) {
      ambiguous.add(key);
    }
    seen.add(key);
    if (attributes && node.attr('password') !== 'true' && control.row[0] !== 'SecureTextField') {
      attributes.record(control, node.attr);
    }
    controls.push(control);
  }
  const unique = controls.filter((control) => {
    if (!ambiguous.has(keyFor(control))) {
      return true;
    }
    const {row, origin} = control;
    const label = row[1];
    // Do not retain an unrequested input value as baseline evidence.
    if (evidence && label.length <= maxStaticTextLength && (origin || label === evidence.watchedLabel)) {
      evidence.filtered.set(label, 'ambiguous');
      const role = row[0];
      if (
        origin &&
        !control.inputKey &&
        control.nativeIdentifier === label &&
        /^[A-Za-z][A-Za-z0-9_.$]{0,95}$/u.test(role) &&
        (evidence.repeatedRoles?.size ?? 0) < 3
      ) {
        (evidence.repeatedRoles ??= new Set()).add(role);
      }
    }
    return false;
  });
  return removeControlLabels(unique, staticText);
}
