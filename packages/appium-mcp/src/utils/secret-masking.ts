/** Keep configured secret values out of tool results and logs. */
// oxlint-disable-next-line no-restricted-imports -- mask messages of the shared Appium logger
import {logger} from '@appium/support';
// oxlint-disable-next-line no-restricted-imports -- mask messages of the WebdriverIO client
import wdioLogger from '@wdio/logger';
import type {FastMCP} from 'fastmcp';

import {currentSecrets, withSecrets, type Secret, type Secrets} from './secrets.js';
import type {MaskText} from './sensitive.js';

type ToolDef = Parameters<FastMCP['addTool']>[0];

const patterns = new Map<string, RegExp>();

// Loggers are shared by all servers in the process, so they mask the secrets of every server.
let loggedSecrets: Secrets = [];

/** Replace every secret value in text with its name, in any encoding used by logs and tool results. */
export function maskSecrets(text: string, secrets = currentSecrets()): string {
  let masked = text;
  for (const secret of secrets) {
    masked = masked.replace(patternFor(secret), `[secret:${secret.name}]`);
  }
  return masked;
}

/** Combine secret masking with an optional host filter. Without secrets, return the host filter as is. */
export function withSecretMasking(secrets: Secrets, maskText?: MaskText): MaskText | undefined {
  if (!secrets.length) {
    return maskText;
  }
  const mask = (text: string) => maskSecrets(text, secrets);
  // Secrets first: a host replacement could split a value and hide it from the pattern.
  return maskText ? (text) => maskText(mask(text)) : mask;
}

/** Give every tool registered from now on access to the secrets of this server. */
export function installSecrets(server: FastMCP, secrets: Secrets): void {
  if (!secrets.length) {
    return;
  }
  maskSecretsInLogs(secrets);
  const addTool = server.addTool.bind(server);
  server.addTool = ((tool: ToolDef) =>
    addTool({
      ...tool,
      execute: (args, context) => {
        maskSecretsInLogs(secrets);
        return withSecrets(secrets, () => tool.execute(args, context));
      },
    })) as FastMCP['addTool'];
}

/** Drivers log typed text and page sources. Mask them in addition to the filters set by the host. */
export function maskSecretsInLogs(secrets: Secrets): void {
  const added = secrets.filter(({name, value}) => !loggedSecrets.some((s) => s.name === name && s.value === value));
  if (added.length) {
    loggedSecrets = [...loggedSecrets, ...added].sort((a, b) => b.value.length - a.value.length);
  }
  if (!loggedSecrets.length) {
    return;
  }
  // The host may have removed the listener or replaced the WebdriverIO patterns since the last call.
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
  const own = loggedSecrets.map(patternFor);
  if (!own.every((pattern, i) => active[i] === pattern)) {
    webdriverLogger.maskingPatterns = [...own, ...active.filter((pattern) => !own.includes(pattern))];
  }
}

function maskMessage(entry: {message: string}): void {
  entry.message = maskSecrets(entry.message, loggedSecrets);
}

function patternFor({value}: Secret): RegExp {
  let pattern = patterns.get(value);
  if (!pattern) {
    const chars = Array.from(value);
    const text = chars.map(encodedCharacter).join('');
    // WebDriverAgent receives, and the driver logs, one array item per character.
    const keys = chars.map((char) => escapeUnits(JSON.stringify(char))).join(escapeUnits(','));
    pattern = new RegExp(`${text}|${keys}`, 'g');
    patterns.set(value, pattern);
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
  const units = char.split('').map((unit) => unit.charCodeAt(0).toString(16).padStart(4, '0'));
  const bytes = Array.from(Buffer.from(char), (byte) => byte.toString(16).padStart(2, '0'));
  const forms = [
    char,
    json,
    JSON.stringify(json).slice(1, -1),
    `&#${code};`,
    ...(EXTRA_FORMS[char] ?? []),
    // Hex digits may be lowercase or uppercase.
    ...[(hex: string) => hex, (hex: string) => hex.toUpperCase()].flatMap((digits) => [
      `&#x${digits(code.toString(16))};`,
      units.map((unit) => `\\u${digits(unit)}`).join(''),
      bytes.map((byte) => `%${digits(byte)}`).join(''),
    ]),
  ];
  // Longest first, or a value ending in & would leave part of its entity behind.
  const ordered = [...new Set(forms)].sort((a, b) => b.length - a.length);
  return `(?:${ordered.map(escapeUnits).join('|')})`;
}

const EXTRA_FORMS: Record<string, string[]> = {
  '&': ['&amp;'],
  '<': ['&lt;'],
  '>': ['&gt;'],
  '"': ['&quot;'],
  "'": ['&apos;', '&#039;', "\\'"],
  ' ': ['+'],
};

function escapeUnits(text: string): string {
  return text.replace(/[^A-Za-z0-9]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
