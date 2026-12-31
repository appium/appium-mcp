/** Keep configured secret values out of tool results and logs. */
// oxlint-disable-next-line no-restricted-imports -- mask messages of the shared Appium logger
import {logger} from '@appium/support';
// oxlint-disable-next-line no-restricted-imports -- mask messages of the WebdriverIO client
import wdioLogger from '@wdio/logger';

import {loadedSecrets, type Secret} from './secrets.js';
import type {MaskText} from './sensitive.js';

const patterns = new Map<string, RegExp>();

/** Replace every secret value in text with its name, in any encoding used by logs and tool results. */
export function maskSecrets(text: string): string {
  let masked = text;
  for (const secret of loadedSecrets()) {
    masked = masked.replace(patternFor(secret), `[secret:${secret.name}]`);
  }
  return masked;
}

/** Combine secret masking with an optional host filter. Without secrets, return the host filter as is. */
export function withSecretMasking(maskText?: MaskText): MaskText | undefined {
  if (!loadedSecrets().length) {
    return maskText;
  }
  // Secrets first: a host replacement could split a value and hide it from the pattern.
  return maskText ? (text) => maskText(maskSecrets(text)) : maskSecrets;
}

/** Drivers log typed text and page sources. Mask them in addition to the filters set by the host. */
export function maskSecretsInLogs(): void {
  const own = loadedSecrets().map(patternFor);
  if (!own.length) {
    return;
  }
  // The Appium logger emits a message after applying the host rules and before storing or writing it.
  // oxlint-disable-next-line no-restricted-properties -- only the underlying logger emits messages
  const appiumLogger = logger.getLogger().unwrap();
  // With _TESTING=1 the logger is a silent stub without events.
  if (typeof appiumLogger.prependListener === 'function' && appiumLogger.listeners('log')[0] !== maskMessage) {
    appiumLogger.off('log', maskMessage);
    appiumLogger.prependListener('log', maskMessage);
  }

  const webdriverLogger = wdioLogger('webdriver');
  const active = webdriverLogger.maskingPatterns ?? [];
  if (!own.every((pattern, i) => active[i] === pattern)) {
    webdriverLogger.maskingPatterns = [...own, ...active.filter((pattern) => !own.includes(pattern))];
  }
}

function maskMessage(entry: {message: string}): void {
  entry.message = maskSecrets(entry.message);
}

function patternFor({value}: Secret): RegExp {
  let pattern = patterns.get(value);
  if (!pattern) {
    const chars = Array.from(value);
    // One group per run of backslashes: their forms overlap, so a near match would backtrack for long.
    const text = (value.match(/\\+|[^\\]/gu) ?? [])
      .map((run) => (run[0] === '\\' ? encodedCharacter('\\', run.length) : encodedCharacter(run)))
      .join('');
    // WebDriverAgent receives, and the driver logs, one array item per character.
    const keys = chars.map((char) => escapeUnits(JSON.stringify(char))).join(escapeUnits(','));
    pattern = new RegExp(`${text}|${keys}`, 'g');
    patterns.set(value, pattern);
  }
  return pattern;
}

// Serializers disagree on which characters to escape, so accept each form of each character.
function encodedCharacter(char: string, count = 1): string {
  const json = JSON.stringify(char).slice(1, -1);
  const code = char.codePointAt(0) ?? 0;
  const units = char.split('').map((unit) => unit.charCodeAt(0).toString(16).padStart(4, '0'));
  const bytes = Array.from(Buffer.from(char), (byte) => byte.toString(16).padStart(2, '0'));
  const forms = [
    char,
    json,
    JSON.stringify(json).slice(1, -1),
    ...(EXTRA_FORMS[char] ?? []),
    // Hex digits may be lowercase or uppercase.
    ...[(hex: string) => hex, (hex: string) => hex.toUpperCase()].flatMap((digits) => [
      units.map((unit) => `\\u${digits(unit)}`).join(''),
      bytes.map((byte) => `%${digits(byte)}`).join(''),
    ]),
  ];
  // Longest first, or a value ending in & would leave part of its entity behind.
  const ordered = [...new Set(forms)].sort((a, b) => b.length - a.length);
  // XML permits leading zeros and mixed-case hexadecimal digits.
  const hex = code.toString(16).replace(/[a-f]/g, (digit) => `[${digit}${digit.toUpperCase()}]`);
  const patterns = [`&#0*${code};`, `&#x0*${hex};`, ...ordered.map(escapeUnits)];
  return `(?:${patterns.map((pattern) => (count > 1 ? `(?:${pattern}){${count}}` : pattern)).join('|')})`;
}

const EXTRA_FORMS: Record<string, string[]> = {
  '&': ['&amp;'],
  '<': ['&lt;'],
  '>': ['&gt;'],
  '"': ['&quot;'],
  "'": ['&apos;', "\\'"],
  '/': ['\\/'],
  ' ': ['+'],
};

function escapeUnits(text: string): string {
  return text.replace(/[^A-Za-z0-9]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
