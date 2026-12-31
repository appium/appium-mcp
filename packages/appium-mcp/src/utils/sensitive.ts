import {AsyncLocalStorage} from 'node:async_hooks';
import {isStringObject} from 'node:util/types';

import type {ContentResult} from 'fastmcp';

import {redactUrlCredentials} from './url-redaction.js';

export {redactUrlCredentials, sanitizeUrlForDisplay} from './url-redaction.js';

/** Synchronous string filter scoped to one server. */
export type MaskText = (text: string) => string;

// A handler may format a driver error before the result reaches the tool wrapper.
const toolMask = new AsyncLocalStorage<MaskText | undefined>();

/** Return the current tool filter without exposing its async context. */
export function getToolMask(): MaskText | undefined {
  return toolMask.getStore();
}

/** Scope logging and error formatting to the invoking server. */
export function withToolLogMask<T>(mask: MaskText | undefined, run: () => T): T {
  return toolMask.run(mask, run);
}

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

/** Keep both URL credentials and configured secrets out of diagnostics. */
export function redactString(text: string, maskText?: MaskText): string {
  try {
    const redacted = redactUrlCredentials(text);
    if (redacted === text) {
      return maskText ? maskText(text) : text;
    }

    // A caught error may be formatted before the tool result filter runs.
    // Give the filter the original string while the secret is still intact.
    const mask = maskText ?? getToolMask();
    if (!mask) {
      return redacted;
    }
    const masked = mask(text);
    // Keep the existing host policy even if it only matches sanitized URLs.
    const urlFirst = mask(redacted);
    if (masked === text) {
      return urlFirst;
    }

    // URL redaction can split a secret. Conversely, a replacement can insert
    // URL delimiters. If the two orders disagree, neither is safe to expose.
    const maskFirst = redactUrlCredentials(masked);
    return maskFirst === urlFirst ? urlFirst : '[REDACTED]';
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
