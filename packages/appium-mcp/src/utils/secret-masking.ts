/** Keep configured secret values out of tool results and logs. */
// oxlint-disable-next-line no-restricted-imports -- configure the filters of the shared Appium logger
import {logger} from '@appium/support';
// oxlint-disable-next-line no-restricted-imports -- configure the filters of the WebdriverIO loggers
import wdioLogger from '@wdio/logger';

import {configuredSecrets, type Secret} from './secrets.js';
import type {MaskText} from './sensitive.js';

const patterns = new WeakMap<Secret, RegExp>();

/** Replace every secret value in text with its name, in any encoding used by logs and tool results. */
export function maskSecrets(text: string): string {
  let masked = text;
  for (const secret of configuredSecrets()) {
    masked = masked.replace(patternFor(secret), `[secret:${secret.name}]`);
  }
  return masked;
}

/** Combine secret masking with an optional host filter. Without secrets, return the host filter as is. */
export function withSecretMasking(maskText?: MaskText): MaskText | undefined {
  if (!configuredSecrets().length) {
    return maskText;
  }
  // Secrets first: a host replacement could split a value and hide it from the pattern.
  return maskText ? (text) => maskText(maskSecrets(text)) : maskSecrets;
}

/** Drivers log the commands they send, including typed text. */
export async function maskSecretsInLogs(): Promise<void> {
  const sources = configuredSecrets().map((secret) => patternFor(secret).source);
  if (!sources.length) {
    return;
  }
  const {issues} = await logger
    .getLogger()
    // oxlint-disable-next-line no-restricted-properties -- the filter belongs to the underlying logger
    .unwrap()
    .loadSecureValuesPreprocessingRules(sources.map((pattern) => ({pattern})));
  if (issues.length) {
    throw new Error('Secret values cannot be masked in the Appium logs.');
  }
  // Pass an object: a string would be copied to the process environment.
  const configured = process.env.WDIO_LOG_MASKING_PATTERNS;
  const filters = [...(configured ? [configured] : []), ...sources.map((source) => `/${source}/g`)];
  wdioLogger.setMaskingPatterns({webdriver: filters.join(',')});
}

function patternFor(secret: Secret): RegExp {
  let pattern = patterns.get(secret);
  if (!pattern) {
    const chars = Array.from(secret.value);
    const text = chars.map(encodedCharacter).join('');
    // WebDriverAgent receives, and the driver logs, one array item per character.
    const keys = chars.map((char) => escapeUnits(JSON.stringify(char))).join(escapeUnits(','));
    pattern = new RegExp(`${text}|${keys}`, 'g');
    patterns.set(secret, pattern);
  }
  return pattern;
}

// Serializers disagree on which characters to escape, so accept each form of each character.
function encodedCharacter(char: string): string {
  if (/^[A-Za-z0-9]$/.test(char)) {
    return char;
  }
  const json = JSON.stringify(char).slice(1, -1);
  const code = char.codePointAt(0) ?? 0;
  const forms = [
    JSON.stringify(json).slice(1, -1),
    json,
    ...(char === "'" ? ["\\'", '&#039;'] : []),
    ...(XML_ENTITIES[char] ? [XML_ENTITIES[char]] : []),
    `&#${code};`,
    `&#x${code.toString(16)};`,
    `&#x${code.toString(16).toUpperCase()};`,
    // The inspector views embed JSON in scripts, where < becomes a Unicode escape.
    ...['toLowerCase' as const, 'toUpperCase' as const].map((letterCase) => unicodeEscape(char, letterCase)),
    percentEncode(char),
    char,
  ];
  // Longest first, or a value ending in & would leave part of its entity behind.
  const ordered = [...new Set(forms)].sort((a, b) => b.length - a.length);
  return `(?:${ordered.map(escapeUnits).join('|')})`;
}

const XML_ENTITIES: Record<string, string> = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'};

function percentEncode(char: string): string {
  return Array.from(Buffer.from(char), (byte) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`).join('');
}

function unicodeEscape(char: string, letterCase: 'toLowerCase' | 'toUpperCase'): string {
  return char
    .split('')
    .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')[letterCase]()}`)
    .join('');
}

// Escape every UTF-16 unit. WebdriverIO splits its masking patterns at commas.
function escapeUnits(text: string): string {
  return text.replace(/[^A-Za-z0-9]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
