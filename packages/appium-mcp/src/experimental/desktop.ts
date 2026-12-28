import {z} from 'zod';

import {adapterFor} from '../drivers/adapter.js';
import {xpathLiteral} from '../locators/locator-generation.js';
import {xmlToDOM} from '../locators/source-parsing.js';
import type {SessionInfo} from '../session-store.js';
import {readWebElementId} from '../tools/tool-response.js';
import type {Screen} from './observation.js';
import type {Control} from './snapshot.js';

// Fixed, read-only projection. Never interpolate page data or tool arguments into script.
const readDom = `
const rows = [];
const excluded = '[hidden],[inert],[aria-hidden="true"],[contenteditable],input,textarea,select,script,style';
const visible = el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible' &&
  (!el.checkVisibility || el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
function safeText(el) {
  if (!el.querySelector(excluded)) return el.innerText || '';
  const parts = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement;
    if (!parent.closest(excluded) && visible(parent)) parts.push(walker.currentNode.data);
  }
  // Inline markup can split one word across text nodes. Keep the author's whitespace.
  return parts.join('');
}
function referencedName(node) {
  const ids = node.getAttribute('aria-labelledby')?.trim();
  if (!ids) return '';
  return ids.split(/\\s+/u).map(id => {
    const ref = document.getElementById(id);
    return ref && !ref.closest(excluded) && visible(ref) ? safeText(ref) : '';
  }).join(' ').trim();
}
for (const node of document.querySelectorAll('button,a[href],h1,h2,[role="status"],[role="alert"]')) {
  if (node.closest(excluded + ',[aria-disabled="true"]') || node.matches(':disabled') || !visible(node)) continue;
  const role = node.matches('button') ? 'Button' : node.matches('a[href]') ? 'Link' : 'Text';
  if (role === 'Text' && (node.closest('button,a') || node.querySelector('button,a'))) continue;
  const referenced = referencedName(node);
  const aria = node.getAttribute('aria-label');
  const label = (referenced || aria?.trim() || safeText(node)).trim().replace(/\\s+/gu, ' ');
  if (!label || label.length > 96) continue;
  const source = referenced ? 'aria-labelledby' : aria?.trim() ? 'aria-label' : 'innerText';
  // XPath normalize-space(.) includes hidden text and trims only XML whitespace.
  // Keep nonbreaking spaces intact when checking that the visible label would match.
  const value = source === 'innerText'
    ? (node.textContent?.replace(/[\\t\\r\\n ]+/gu, ' ').replace(/^ | $/gu, '') === label ? label : '')
    : node.getAttribute(source);
  rows.push({role, label, source, value, element:role === 'Text' ? null : node});
}
return rows;`;

const domRows = z.array(
  z.object({
    role: z.enum(['Button', 'Link', 'Text']),
    label: z.string().min(1).max(96),
    source: z.enum(['aria-label', 'aria-labelledby', 'innerText']).optional(),
    value: z.string().optional(),
    element: z.unknown(),
  }),
);

function desktopScreen(controls: Control[], staticText: Set<string>): Screen {
  const seen = new Set<string>();
  const duplicates = new Map<string, 'ambiguous'>();
  for (const {
    row: [, label],
  } of controls) {
    if (seen.has(label)) {
      duplicates.set(label, 'ambiguous');
    }
    seen.add(label);
  }
  const unique = controls.filter(({row}) => !duplicates.has(row[1]));
  for (const {row} of unique) {
    staticText.delete(row[1]);
  }
  // Keep duplicate labels as evidence for a later watch, never as actionable refs.
  return {controls: unique, staticText, evidence: duplicates.size ? {filtered: duplicates} : undefined};
}

function browserScreen(result: unknown): Screen {
  const controls: Control[] = [];
  const text = new Set<string>();
  for (const {role, label, element, source, value} of domRows.parse(result)) {
    if (role === 'Text') {
      text.add(label);
    } else {
      const id = readWebElementId(element);
      if (!id) {
        throw new Error('Missing browser element reference');
      }
      controls.push({
        row: [role, label],
        selector: id,
        origin: source && value !== undefined ? {source, value} : undefined,
      });
    }
  }
  return desktopScreen(controls, text);
}

function automationScreen(source: string): Screen {
  const root = xmlToDOM(source).documentElement;
  if (root?.tagName !== 'Window' || !root.hasAttribute('IsOffscreen') || !root.hasAttribute('IsEnabled')) {
    throw new Error('Expected Windows UI Automation XML');
  }
  const controls: Control[] = [];
  const text = new Set<string>();
  const pending = [root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    const element = node;
    const attr = (key: string) => element.getAttribute(key);
    const role = node.tagName;
    if (
      ['TitleBar', 'Edit', 'Document'].includes(role) ||
      attr('IsPassword') !== 'False' ||
      attr('IsEnabled') !== 'True' ||
      attr('IsOffscreen') !== 'False'
    ) {
      continue;
    }
    if (role !== 'Text' && role !== 'Button') {
      pending.push(...Array.from(node.children).reverse());
      continue;
    }
    const name = attr('Name');
    const label = name?.replace(/\s+/gu, ' ').trim();
    if (!label || label.length > 96 || !name) {
      continue;
    }
    if (role === 'Text') {
      text.add(label);
      continue;
    }
    const identity = ['Name', 'AutomationId', 'RuntimeId'].flatMap((key) => {
      const value = attr(key);
      return value ? [`@${key}=${xpathLiteral(value)}`] : [];
    });
    controls.push({
      row: ['Button', label],
      selector: `//Button[${identity.join(' and ')}]`,
      origin: {source: 'Name', value: name},
    });
  }
  return desktopScreen(controls, text);
}

const invokeExtension = z.object({rest: z.object({driver: z.object({'windows: invoke': z.object({})})})});

export function desktopObservation(session: SessionInfo) {
  const {platform, capabilities} = session.metadata;
  if (!platform || !/^(windows|linux|mac|macos)$/iu.test(platform)) {
    return;
  }
  const driver = adapterFor(session.driver);
  if (driver.kind !== 'remote') {
    return;
  }
  const browser = typeof capabilities?.browserName === 'string' && !!capabilities.browserName.trim();
  if (!browser && platform.toLowerCase() !== 'windows') {
    return;
  }
  const read = async () =>
    browser ? browserScreen(await driver.execute(readDom, {})) : automationScreen(await driver.getPageSource());
  return {
    async window() {
      if (!browser && (await driver.getCurrentContext()) !== 'NATIVE_APP') {
        throw new Error('Expected native context');
      }
      const handle = await driver.getWindowHandle?.();
      if (!handle) {
        throw new Error('Missing desktop window handle');
      }
      return handle;
    },
    read,
    async resolve(target: Control) {
      // Re-read before dispatch. Reject recycled buttons, changed labels and new duplicates.
      const screen = await read();
      const [role, label] = target.row;
      if (screen.evidence?.filtered.has(label)) {
        return {reason: 'ambiguous'} as const;
      }
      const current = screen.controls.find((c) => c.row[0] === role && c.row[1] === label);
      if (!current) {
        return {reason: 'missing'} as const;
      }
      if (current.selector !== target.selector) {
        return {reason: 'stale'} as const;
      }
      // Windows controls still need the same unique XPath lookup as native refs.
      return {id: browser ? current.selector : undefined};
    },
    async prepareTap() {
      if (browser) {
        return (id: string) => driver.elementClick(id);
      }
      const extensions = await driver.getAppiumExtensions?.();
      if (!invokeExtension.safeParse(extensions).success) {
        throw new Error('UI Automation tap requires the windows: invoke extension');
      }
      return (elementId: string) => driver.execute('windows: invoke', {elementId});
    },
  };
}

export type DesktopObservation = NonNullable<ReturnType<typeof desktopObservation>>;
