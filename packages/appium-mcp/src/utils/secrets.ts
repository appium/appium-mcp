import {readFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';

const SECRETS_FILE_ENV = 'APPIUM_MCP_SECRETS_FILE';
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PLACEHOLDER_START = '{{secret:';
const PLACEHOLDER = /^\{\{secret:([^{}]*)\}\}$/;
// Masking a shorter value would also rewrite unrelated prices, counts and IDs.
const MIN_SECRET_LENGTH = 6;

interface Secret {
  name: string;
  value: string;
  pattern: RegExp;
}

// Driver commands have no server reference, so the process shares one set of secrets.
let secrets: ReadonlyMap<string, Secret> = new Map();

/** Load the operator's secrets. Fails startup rather than running with some of them unmasked. */
export async function loadSecretsFromEnv(): Promise<void> {
  const path = process.env[SECRETS_FILE_ENV];
  if (path === undefined) {
    secrets = new Map();
    return;
  }
  let content: string;
  try {
    content = await readFile(path, 'utf8');
  } catch (err) {
    const reason = (err as NodeJS.ErrnoException).code ?? 'unknown error';
    throw new Error(`${SECRETS_FILE_ENV} cannot be read (${reason}).`, {cause: err});
  }
  const entries = Object.entries(parseEnv(content));
  if (!entries.length) {
    throw new Error(`${SECRETS_FILE_ENV} contains no NAME=value entries.`);
  }
  rejectAmbiguousValues(content);
  const loaded = entries.map(([name, value]) => createSecret(name, value ?? ''));
  // A longer value may contain a shorter one.
  loaded.sort((a, b) => b.value.length - a.value.length);
  secrets = new Map(loaded.map((secret) => [secret.name, secret]));
}

/** Names the model may type as placeholders. */
export function secretNames(): string[] {
  return [...secrets.keys()].sort();
}

/** Regular expression sources matching every secret in the encodings used by logs and tool results. */
export function secretPatternSources(): string[] {
  return [...secrets.values()].map(({pattern}) => pattern.source);
}

/** Explain why text cannot be typed, or return undefined. Without secrets, all text is literal. */
export function secretProblem(text: string): string | undefined {
  if (!secrets.size || !text.includes(PLACEHOLDER_START)) {
    return;
  }
  const name = PLACEHOLDER.exec(text)?.[1];
  if (name === undefined) {
    return 'A secret placeholder must be the entire text. Nothing was typed.';
  }
  return secrets.has(name) ? undefined : `Unknown secret. Available: ${secretNames().join(', ')}. Nothing was typed.`;
}

/** Replace a placeholder with its value. Never put the result in a message. */
export function resolveSecret(text: string): string {
  const problem = secretProblem(text);
  if (problem) {
    throw new Error(problem);
  }
  const name = PLACEHOLDER.exec(text)?.[1];
  return (name === undefined ? undefined : secrets.get(name)?.value) ?? text;
}

/** Replace every secret value in text with its name. */
export function maskSecrets(text: string): string {
  let masked = text;
  for (const {name, pattern} of secrets.values()) {
    masked = masked.replace(pattern, `[secret:${name}]`);
  }
  return masked;
}

/** Mask the text of a tool result. Image, audio and blob payloads are returned unchanged. */
export function maskSecretsDeep<T>(value: T): T {
  return maskValue(value) as T;
}

function maskValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return maskSecrets(value);
  }
  if (Array.isArray(value)) {
    return value.map(maskValue);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  if ('type' in value && (value.type === 'image' || value.type === 'audio')) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [key, key === 'blob' ? nested : maskValue(nested)]),
  );
}

// parseEnv silently shortens these values, which would type the wrong password.
function rejectAmbiguousValues(content: string): void {
  const assignments = /^[ \t]*(?:export[ \t]+)?([^\s=#]+)[ \t]*=[ \t]*(?:(["'`])[\s\S]*?\2)?([^\n]*)/gm;
  for (const [, name, quote, rest] of content.matchAll(assignments)) {
    const trailing = rest.trim();
    if (quote ? trailing && !trailing.startsWith('#') : /^["'`]|\S#/.test(trailing)) {
      throw new Error(
        `${SECRETS_FILE_ENV}: ${NAME.test(name) ? name : 'an entry'} is ambiguous. ` +
          'Put the value in quotes of a kind it does not contain. Backslash escapes are not supported.',
      );
    }
  }
}

function createSecret(name: string, value: string): Secret {
  // Errors name the entry only. Never include any part of the value.
  if (!NAME.test(name)) {
    throw new Error(`${SECRETS_FILE_ENV}: names may contain only letters, digits and underscores.`);
  }
  if (value.length < MIN_SECRET_LENGTH) {
    throw new Error(`${SECRETS_FILE_ENV}: ${name} must have at least ${MIN_SECRET_LENGTH} characters.`);
  }
  if (value.includes(PLACEHOLDER_START)) {
    throw new Error(`${SECRETS_FILE_ENV}: ${name} must not contain a secret placeholder.`);
  }
  const chars = Array.from(value);
  const text = chars.map(encodedCharacter).join('');
  // WebDriverAgent receives, and the driver logs, one array item per character.
  const keys = chars.map((char) => escapeUnits(JSON.stringify(char))).join(escapeUnits(','));
  return {name, value, pattern: new RegExp(`${text}|${keys}`, 'g')};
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
