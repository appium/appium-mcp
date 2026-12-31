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

function redactPlainUrlCredentials(value: string): string {
  return value.replace(URL_USERINFO_PATTERN, '$1[REDACTED]@');
}

function redactJsonValueStrings(value: unknown): unknown {
  if (typeof value === 'string') {
    return redactPlainUrlCredentials(value);
  }
  if (Array.isArray(value)) {
    return value.map(redactJsonValueStrings);
  }
  if (value && typeof value === 'object') {
    const redacted: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      redacted[key] = redactJsonValueStrings(entry);
    }
    return redacted;
  }
  return value;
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

/**
 * Removes username/password URL userinfo from text intended for logs or errors.
 *
 * When the input is a complete JSON object or array, parses it natively so
 * adjacent JSON fields cannot bleed into URL matching. For free-form text,
 * applies a conservative regex fallback (prefer `sanitizeUrlForDisplay()` for
 * standalone URLs and `redactForLogging()` for structured objects).
 */
export function redactUrlCredentials(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        return JSON.stringify(redactJsonValueStrings(parsed));
      }
    } catch {
      // Fall through to plain-text redaction when input is not a complete JSON document.
    }
  }
  return redactPlainUrlCredentials(value);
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
