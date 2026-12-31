import {isStringObject} from 'node:util/types';

import type {ContentResult} from 'fastmcp';

import {redactUrlCredentials} from './url-redaction.js';

export {redactUrlCredentials, sanitizeUrlForDisplay} from './url-redaction.js';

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

const MAX_LOG_STRING_LENGTH = 2000;

/** Match sensitive key variants regardless of case or separators. */
export function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKey(key);
  // Text entry can target secure fields. Match the whole key so "context" stays useful.
  return normalized === 'text' || SENSITIVE_KEY_PARTS.some((part) => normalized.includes(part));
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
          if (text.length > MAX_LOG_STRING_LENGTH) {
            return `[string:${text.length}]`;
          }
          return redactString(text, maskText);
        }
        const length = getBufferLength(nestedValue);
        return length === undefined ? nestedValue : `[buffer:${length}]`;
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

function getBufferLength(value: unknown): number | undefined {
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {
    return value.length;
  }
  // JSON.stringify calls Buffer.toJSON before the replacer. Inspect only data
  // properties of the serialized shape so we never invoke getters twice.
  if (!value || typeof value !== 'object' || Object.getOwnPropertyDescriptor(value, 'type')?.value !== 'Buffer') {
    return undefined;
  }
  const data = Object.getOwnPropertyDescriptor(value, 'data')?.value;
  return Array.isArray(data) ? data.length : undefined;
}
