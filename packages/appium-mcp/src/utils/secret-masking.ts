import {isStringObject} from 'node:util/types';

import {loadedSecrets, type Secret} from './secrets.js';
import {getToolMask, type MaskText} from './sensitive.js';

const patterns = new WeakMap<Secret, {all: RegExp; keys: RegExp}>();

/** Mask known representations of configured secrets, longest value first. */
export function maskSecrets(text: string): string {
  const secrets = loadedSecrets();
  const masked = maskText(text, secrets);
  if (masked === text || !text.includes('\\\\') || !(text.startsWith('{') || text.startsWith('['))) {
    return masked;
  }
  // A neighboring backslash can look like part of an encoded secret.
  // Decode at most once, regardless of how many secrets were found.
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
    return mask ? stringifyValues(value, secrets, space, mask) : JSON.stringify(value, null, space);
  }

  // A host filter can change an individual key before the full sequence is
  // recognizable. Finish both kinds of secret masking before invoking it.
  let json = stringifyValues(value, secrets, space);
  if (json?.includes('",')) {
    for (const secret of secrets) {
      json = json.replace(getPatterns(secret).keys, `[secret:${secret.name}]`);
    }
  }
  if (!mask || mask === maskSecrets || json === undefined) {
    return json;
  }
  // Only revisit our own JSON. The original getters and toJSON run once.
  // Preserve raw numeric IDs that would lose precision as JavaScript numbers.
  const parsed = JSON.parse(json, preserveNumber);
  return stringifyValues(parsed, [], space, mask);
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

function stringifyValues(value: unknown, secrets: readonly Secret[], space?: number, mask?: MaskText): string {
  return JSON.stringify(
    value,
    (_, item: unknown) => {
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
    const parsed: unknown = JSON.parse(text);
    if (JSON.stringify(parsed) !== text) {
      return;
    }
    const result = stringifyValues(parsed, secrets);
    // Also cover representations spanning multiple values, e.g. driver key arrays.
    return maskText(result, secrets);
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
  const keys = Array.from(value, (char) => escapeUnits(JSON.stringify(char).slice(1, -1))).join(String.raw`"\s*,\s*"`);
  const keySequence = String.raw`(?<=[\[,]\s*")${keys}(?="\s*[,\]])`;
  const pattern = {all: new RegExp(`${text}|${keySequence}`, 'g'), keys: new RegExp(keySequence, 'g')};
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
