import {loadedSecrets, type Secret} from './secrets.js';
import type {MaskText} from './sensitive.js';

const patterns = new WeakMap<Secret, RegExp>();

/** Mask known representations of configured secrets, longest value first. */
export function maskSecrets(text: string): string {
  let masked = text;
  for (const secret of loadedSecrets()) {
    masked = masked.replace(getPattern(secret), `[secret:${secret.name}]`);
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

/** Return the same patterns used for tool results so WebdriverIO can reuse them across server starts. */
export function getSecretPatterns(): RegExp[] {
  return loadedSecrets().map(getPattern);
}

function getPattern(secret: Secret): RegExp {
  const cached = patterns.get(secret);
  if (cached) {
    return cached;
  }
  const {value} = secret;
  // One group per run of backslashes: their forms overlap, so a near match would backtrack for long.
  const text = (value.match(/\\+|[^\\]/gu) ?? [])
    .map((run) => (run[0] === '\\' ? matchCharacter('\\', run.length) : matchCharacter(run)))
    .join('');
  // WebDriverAgent receives, and the driver logs, one array item per character.
  const keys = Array.from(value)
    .map((char) => escapeUnits(JSON.stringify(char)))
    .join(escapeUnits(','));
  const pattern = new RegExp(`${text}|${keys}`, 'g');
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
