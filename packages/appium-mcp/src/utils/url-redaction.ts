// Match a single authority token. Raw whitespace always ends the token.
const URL_USERINFO_PATTERN = /\b([a-z][a-z0-9+.-]*:\/\/)([^\s/?#]+@)/gi;

// A literal quote in a JSON string is escaped. Also recognize a URL inside
// one level of stringified JSON, where the delimiters themselves are escaped.
const JSON_SEPARATOR = /(?<!\\)"[}\]]*[,:]/;
const ESCAPED_JSON_SEPARATOR = /(?<!\\)\\"[}\]]*[,:]/;
const JSON_VALUE_START = /^(?:\\?"|[[{0-9-]|true|false|null)/;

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
 * Mask userinfo in whitespace-delimited text without reserializing the message.
 * Sanitize known URLs before interpolation, especially if they contain raw spaces.
 */
export function redactUrlCredentials(text: string): string {
  const jsonStart = text.search(/[[{,]\s*"/);
  const escapedStart = text.search(/[[{,]\s*\\"/);
  return text.replace(URL_USERINFO_PATTERN, (match, scheme: string, token: string, offset: number) => {
    // A neighboring email in compact JSON can put another @ in the token.
    // In plain text, quotes and commas may be part of the password.
    let separator: RegExp | undefined;
    if (escapedStart >= 0 && escapedStart < offset && text.endsWith('\\"', offset)) {
      separator = ESCAPED_JSON_SEPARATOR;
    } else if (jsonStart >= 0 && jsonStart < offset) {
      separator = JSON_SEPARATOR;
    }
    // A quote and comma alone can be password characters, e.g. 123",pass.
    const boundary = separator?.exec(token);
    let end = token.length;
    if (boundary && JSON_VALUE_START.test(token.slice(boundary.index + boundary[0].length))) {
      end = boundary.index;
    }
    const at = token.lastIndexOf('@', end);
    return at < 0 ? match : scheme + '[REDACTED]' + token.slice(at);
  });
}
