import {isStringObject} from 'node:util/types';

import type {ContentResult} from 'fastmcp';

/** Synchronous string filter scoped to one server. */
export type MaskText = (text: string) => string;

const SENSITIVE_KEY_PARTS = [
  'accesskey',
  'apikey',
  'authorization',
  'clientsecret',
  'credential',
  'passphrase',
  'password',
  'privatekey',
  'remoteserverurl',
  'secret',
  'token',
];

const URL_USERINFO_PATTERN = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]+@/gi;
const JSON_STRING_TOKEN_PATTERN = /"(?:\\.|[^"\\])*"/g;

/**
 * Determines if a given key is considered sensitive based on whether it includes any of the defined sensitive key parts.
 * The check is case-insensitive and ignores non-alphanumeric characters, so keys like "API-Key", "client secret", or "remote_server_url" would all be correctly identified as sensitive.
 * @param key The key to check for sensitivity.
 * @returns True if the key is considered sensitive, false otherwise.
 */
export function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKey(key);
  // Text entry can target secure fields. Match the whole key so "context" stays useful.
  return normalized === 'text' || SENSITIVE_KEY_PARTS.some((part) => normalized.includes(part));
}

function isJsonText(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[' && trimmed[0] !== '"')) {
    return false;
  }
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

/**
 * Finds the end index (exclusive) of a balanced JSON object or array starting at `start`,
 * or -1 if no balanced JSON container starts there.
 */
function findBalancedJsonEnd(text: string, start: number): number {
  const open = text[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === open) {
      depth++;
    } else if (ch === close) {
      depth--;
      if (depth === 0) {
        return i + 1;
      }
    }
  }
  return -1;
}

/**
 * Sanitizes a standalone URL for logs or error messages using the WHATWG URL
 * parser so passwords containing spaces or punctuation cannot leak. If parsing
 * fails, omits the raw input and returns `[REDACTED_URL]`.
 */
export function sanitizeUrlForDisplay(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
      return parsed.href.replace(/^([a-z][a-z0-9+.-]*:\/\/)/i, '$1[REDACTED]@');
    }
    return parsed.href;
  } catch {
    return '[REDACTED_URL]';
  }
}

/** Removes username/password URL userinfo from text intended for logs or errors. */
export function redactUrlCredentials(value: string): string {
  if (isJsonText(value)) {
    return value.replace(JSON_STRING_TOKEN_PATTERN, (token) => {
      const parsed = JSON.parse(token) as string;
      const redacted = redactUrlCredentials(parsed);
      return redacted === parsed ? token : JSON.stringify(redacted);
    });
  }
  let result = '';
  let cursor = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] !== '{' && value[i] !== '[') {
      continue;
    }
    const end = findBalancedJsonEnd(value, i);
    if (end === -1) {
      continue;
    }
    const candidate = value.slice(i, end);
    if (!isJsonText(candidate)) {
      continue;
    }
    result += value.slice(cursor, i).replace(URL_USERINFO_PATTERN, '$1[REDACTED]@');
    result += redactUrlCredentials(candidate);
    cursor = end;
    i = end - 1;
  }
  result += value.slice(cursor).replace(URL_USERINFO_PATTERN, '$1[REDACTED]@');
  return result;
}

/** Strip credentials before a custom replacement can introduce URL delimiters. */
export function redactString(text: string, maskText?: MaskText): string {
  try {
    const redacted = redactUrlCredentials(text);
    return maskText ? maskText(redacted) : redacted;
  } catch {
    return '[REDACTED]';
  }
}

/**
 * Produces a JSON-safe copy for logs, redacting sensitive keys, URL userinfo,
 * and values large enough to make logs unsafe or impractical.
 */
export function redactForLogging(value: unknown, maskText?: MaskText): unknown {
  if (value === undefined || value === null) {
    return value;
  }

  try {
    return JSON.parse(
      JSON.stringify(value, (key, nestedValue) => {
        if (key && isSensitiveKey(key)) {
          return '[REDACTED]';
        }
        if (typeof nestedValue === 'string' || isStringObject(nestedValue)) {
          const text = String(nestedValue);
          if (text.length > 2000) {
            return `[string:${text.length}]`;
          }
          return redactString(text, maskText);
        }
        if (typeof Buffer !== 'undefined' && Buffer.isBuffer(nestedValue)) {
          return `[buffer:${(nestedValue as Buffer).length}]`;
        }
        // JSON.stringify invokes Buffer.toJSON before the replacer, including for
        // getters. Accept the wire shape for logs without reading the holder again.
        if (
          nestedValue &&
          typeof nestedValue === 'object' &&
          Object.getOwnPropertyDescriptor(nestedValue, 'type')?.value === 'Buffer'
        ) {
          const data = Object.getOwnPropertyDescriptor(nestedValue, 'data')?.value;
          if (Array.isArray(data)) {
            return `[buffer:${data.length}]`;
          }
        }
        return nestedValue;
      }),
    );
  } catch {
    return '[Unserializable value]';
  }
}

function normalizeKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
}

/**
 * Normalizes unknown errors into a message string for tool responses.
 */
export function toolErrorMessage(err: unknown, maskText?: MaskText): string {
  try {
    return redactString(err instanceof Error ? err.message : String(err), maskText);
  } catch {
    // A custom message getter or toString can itself throw sensitive information.
    return '[Unserializable error]';
  }
}

/** Mask JSON metadata without applying log-only key redaction or length limits. */
function maskJson<T>(value: T, maskText: MaskText): T {
  return JSON.parse(JSON.stringify(value), (_, item) => (typeof item === 'string' ? maskText(item) : item));
}

/** Only the binary fields of actual MCP content blocks are exempt from text masking. */
export function maskToolResult(result: ContentResult, maskText: MaskText, generatedText?: string): ContentResult {
  const {content, ...fields} = result;
  const maskedFields = maskJson(fields, maskText);
  return {
    ...maskedFields,
    content: Array.from(content, (block) => {
      if (block.type === 'image' || block.type === 'audio') {
        const {type, data, ...metadata} = block;
        return {...maskJson(metadata, maskText), type, data};
      }
      if (block.type === 'resource') {
        const {type, resource, ...metadata} = block;
        const {blob, ...attributes} = resource;
        const masked = maskJson(attributes, maskText);
        return {...maskJson(metadata, maskText), type, resource: blob === undefined ? masked : {...masked, blob}};
      }
      if (block.type === 'text') {
        const {type, text, ...metadata} = block;
        // JSON escapes can hide matches from a literal text filter. Rebuild only
        // our own generated copy, leaving plugin-authored text under its own policy.
        const maskedText =
          generatedText !== undefined && text === generatedText
            ? JSON.stringify(maskedFields.structuredContent ?? maskJson(JSON.parse(generatedText), maskText))
            : maskText(text);
        return {...maskJson(metadata, maskText), type, text: maskedText};
      }
      const {type, ...attributes} = block;
      return {...maskJson(attributes, maskText), type};
    }),
  };
}
