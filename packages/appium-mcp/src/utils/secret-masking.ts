import {isStringObject} from 'node:util/types';

import {loadedSecrets, type Secret} from './secrets.js';
import {getToolMask, type MaskText} from './sensitive.js';

const patterns = new WeakMap<Secret, {all: RegExp; keys: RegExp; chars: string[]}>();

/** Mask known representations of configured secrets, longest value first. */
export function maskSecrets(text: string): string {
  const secrets = loadedSecrets();
  const masked = maskText(text, secrets);
  if (masked === text || !/^\s*[\[{]/.test(text)) {
    return masked;
  }
  // A match in serialized text can span separators or adjacent backslashes.
  if (
    !text.includes('\\\\') &&
    !secrets.some((secret) => secret.value.includes('"') || getPatterns(secret).keys.test(text))
  ) {
    return masked;
  }
  return maskJsonValues(text, secrets) ?? masked;
}

/**
 * Serialize a built-in tool response while its values are still unescaped.
 * JSON.stringify handles toJSON, nesting and indentation without cloning the input.
 */
export function stringifyToolJson(value: unknown, space?: number): string {
  const secrets = loadedSecrets();
  const mask = getToolMask();
  if (!secrets.length) {
    return mask ? stringifyValues(value, {space, mask}) : JSON.stringify(value, null, space);
  }

  // A host filter can change an individual key before the full sequence is
  // recognizable. Finish both kinds of secret masking before invoking it.
  const json = stringifyValues(value, {space, secrets});
  const host = mask === maskSecrets ? undefined : mask;
  const hasKeys = json?.includes('[') && secrets.some((secret) => getPatterns(secret).keys.test(json));
  if (json === undefined || (!host && !hasKeys)) {
    return json;
  }
  // Only revisit our own JSON. The original getters and toJSON run once.
  const parsed = JSON.parse(json, preserveNumber);
  return stringifyValues(parsed, {space, mask: host, keySecrets: hasKeys ? secrets : undefined});
}

/** Combine secret masking with an optional host filter. Without secrets, return the host filter as is. */
export function withSecretMasking(maskText?: MaskText): MaskText | undefined {
  if (!loadedSecrets().length) {
    return maskText;
  }
  // Secrets first: a host replacement could split a value and hide it from the pattern.
  return maskText ? (text) => maskText(maskSecrets(text)) : maskSecrets;
}

/** Return the same patterns used for tool results so WebdriverIO can reuse them across server starts. */
export function getSecretPatterns(): RegExp[] {
  return loadedSecrets().map((secret) => getPatterns(secret).all);
}

// All supported Node versions provide the reviver context and JSON.rawJSON.
// The TypeScript JSON declarations do not yet include them.
function preserveNumber(_key: string, value: unknown, context?: {source?: string}): unknown {
  if (typeof value === 'number' && context?.source && context.source !== String(value)) {
    return (JSON as JSON & {rawJSON(source: string): unknown}).rawJSON(context.source);
  }
  return value;
}

// Only inspect arrays from our private JSON.parse result. A comma inside a
// string must never be mistaken for the separator between two driver keys.
function maskDriverKeys(items: unknown[], secrets: readonly Secret[]): unknown[] {
  for (const secret of secrets) {
    const {chars} = getPatterns(secret);
    if (items.length < chars.length || !items.includes(chars[0])) {
      continue;
    }
    const result: unknown[] = [];
    for (let read = 0; read < items.length;) {
      if (items[read] === chars[0] && chars.every((char, offset) => items[read + offset] === char)) {
        result.push(`[secret:${secret.name}]`);
        read += chars.length;
      } else {
        result.push(items[read++]);
      }
    }
    items = result;
  }
  return items;
}

interface MaskOptions {
  space?: string | number;
  secrets?: readonly Secret[];
  keySecrets?: readonly Secret[];
  mask?: MaskText;
}

function stringifyValues(value: unknown, {space, secrets = [], keySecrets, mask}: MaskOptions): string {
  return JSON.stringify(
    value,
    (_, item: unknown) => {
      if (keySecrets && Array.isArray(item)) {
        return maskDriverKeys(item, keySecrets);
      }
      if (typeof item !== 'string' && !isStringObject(item)) {
        return item;
      }
      const masked = maskText(String(item), secrets, true);
      if (!mask) {
        return masked;
      }
      try {
        return mask(masked);
      } catch {
        // Tool handlers can include caught errors in their responses.
        // Never expose a filter exception that may contain its input.
        return '[REDACTED]';
      }
    },
    space,
  );
}

function maskText(text: string, secrets: readonly Secret[], decoded = false): string {
  let masked = text;
  for (const secret of secrets) {
    const pattern = getPatterns(secret).all;
    const marker = `[secret:${secret.name}]`;
    masked = decoded
      ? masked.replace(pattern, (match) => maskDecodedMatch(match, secret.value, marker))
      : masked.replace(pattern, marker);
  }
  return masked;
}

// Only rewrite JSON that round-trips exactly. Reformatting plugin output could
// lose duplicate keys, significant digits or whitespace.
function maskJsonValues(text: string, secrets: readonly Secret[]): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text, preserveNumber);
    const space = text.match(/\n([ \t]+)/)?.[1];
    if (JSON.stringify(parsed, null, space) !== text) {
      return;
    }
    return stringifyValues(parsed, {space, secrets, keySecrets: secrets});
  } catch {
    // Diagnostics may start with a bracket without being JSON.
    return;
  }
}

function maskDecodedMatch(match: string, secret: string, marker: string): string {
  // In a string value the final backslash is literal. Characters after it
  // belong to the suffix, even if they look like an escape (e.g. u005c.txt).
  if (match.includes(secret) && (secret.endsWith('\\') || /^\\+$/.test(match.replace(secret, '')))) {
    return match.replace(secret, marker);
  }
  // After JSON.parse, a backslash before a slash or quote belongs to the
  // surrounding text even when the rest of the match is percent-encoded.
  const prefix = match.match(/^\\+(?=["'/])/)?.[0];
  return prefix && !secret.startsWith('\\') ? prefix + marker : marker;
}

function getPatterns(secret: Secret) {
  const cached = patterns.get(secret);
  if (cached) {
    return cached;
  }
  const {value} = secret;
  // One group per run of backslashes: their forms overlap, so a near match would backtrack for long.
  const text = (value.match(/\\+|[^\\]/gu) ?? [])
    .map((run) => (run[0] === '\\' ? matchCharacter('\\', run.length) : matchCharacter(run)))
    .join('');
  // WebDriverAgent logs one string per key. Leave the outer quotes in
  // place so replacing the sequence produces a single JSON string.
  const chars = Array.from(value);
  const keys = chars.map((char) => escapeUnits(JSON.stringify(char).slice(1, -1))).join(String.raw`"\s*,\s*"`);
  const keySequence = String.raw`(?<=[\[,]\s*")${keys}(?="\s*[,\]])`;
  const pattern = {all: new RegExp(`${text}|${keySequence}`, 'g'), chars, keys: new RegExp(keySequence)};
  patterns.set(secret, pattern);
  return pattern;
}

// Serializers disagree on which characters to escape, so accept each form of each character.
function matchCharacter(char: string, count = 1): string {
  const json = JSON.stringify(char).slice(1, -1);
  const code = char.codePointAt(0) ?? 0;
  const decimalEntity = `&#0*${code};`;
  const hexEntity = `&#x0*${matchHexDigits(code)};`;
  // JSON escapes UTF-16 code units. URLs encode UTF-8 bytes.
  const unicode = char
    .split('')
    .map((unit) => String.raw`\\u${matchHexDigits(unit.charCodeAt(0), 4)}`)
    .join('');
  const percent = Array.from(Buffer.from(char), (byte) => `%${matchHexDigits(byte, 2)}`).join('');
  const nestedJson = JSON.stringify(json).slice(1, -1);

  if (count > 1) {
    // Only backslashes are grouped. Keep the one-, two- and four-backslash
    // forms in separate runs so a near miss cannot repartition them exponentially.
    const nestedRun = `(?:${escapeUnits(nestedJson)}){${count}}`;
    const jsonRun = `(?:${escapeUnits(json)}|${unicode}){${count}}`;
    const textRun = `(?:${escapeUnits(char)}|${decimalEntity}|${hexEntity}|${percent}){${count}}`;
    return `(?:${nestedRun}|${jsonRun}|${textRun})`;
  }

  const literals = [char, json, nestedJson, ...(EXTRA_FORMS[char] ?? [])];
  // Prefer a complete entity to its literal prefix, e.g. &amp; before &.
  const ordered = [...new Set(literals)].sort((a, b) => b.length - a.length);
  const forms = [decimalEntity, hexEntity, unicode, percent, ...ordered.map(escapeUnits)];
  return `(?:${forms.join('|')})`;
}

// Only the encoded digits are case-insensitive. The secret itself is case-sensitive.
function matchHexDigits(value: number, width = 1): string {
  return value
    .toString(16)
    .padStart(width, '0')
    .replace(/[a-f]/g, (digit) => `[${digit}${digit.toUpperCase()}]`);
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
