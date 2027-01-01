// Limit raw spaces to a user:password prefix within one field and line.
const SPACED_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)([^[:\s/?#"\\]*):([^\s/?#"\\]*) ([^@/?#"\\\r\n]*)@/gi;
const HOST_WITH_SUFFIX = /^(?:\[[\da-f:.]+\]|[\w.-]+)(?::\d+)?[/?#]/i;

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
 * Mask embedded URL userinfo without reserializing the message.
 * Sanitize known URLs before interpolation, especially if they contain raw spaces.
 */
export function redactUrlCredentials(text: string): string {
  const masked = text.replace(SPACED_USERINFO, maskSpacedUserInfo);
  const jsonStart = masked.search(/[[{,]\s*"/);
  const escapedStart = masked.search(/[[{,]\s*\\"/);
  return masked.replace(URL_USERINFO_PATTERN, (match, scheme: string, token: string, offset: number) => {
    // A neighboring email in compact JSON can put another @ in the token.
    // In plain text, quotes and commas may be part of the password.
    let separator: RegExp | undefined;
    if (escapedStart >= 0 && escapedStart < offset && masked.endsWith('\\"', offset)) {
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
    // JSON.stringify escapes line breaks and tabs. Keep the same boundary as
    // in plain text, but leave literal backslashes in credentials alone.
    if (separator) {
      const whitespace = token.search(/(?<!\\)\\[nrt]/);
      if (whitespace >= 0) {
        end = Math.min(end, whitespace);
      }
    }
    const at = token.lastIndexOf('@', end);
    return at < 0 ? match : scheme + '[REDACTED]' + token.slice(at);
  });
}

function maskSpacedUserInfo(
  match: string,
  scheme: string,
  user: string,
  firstWord: string,
  rest: string,
  offset: number,
  text: string,
): string {
  const hasPort = /^\d+[.,;]?$/.test(firstWord);
  const hasUserInfo = firstWord.includes('@');
  // An email in a diagnostic can itself be followed by a path or query.
  const introducesContact = /^(?:failed for\s+|contact\s+|(?:owner|email)=)\S+$/i.test(rest);
  if ((hasPort || hasUserInfo) && introducesContact) {
    return match;
  }
  // A path, query or fragment marks the end of the destination host.
  if (HOST_WITH_SUFFIX.test(text.slice(offset + match.length))) {
    return scheme + '[REDACTED]@';
  }
  if (hasUserInfo) {
    return match;
  }
  if (hasPort) {
    const looksLikeHost = user.includes('@') || user.includes('.') || user.toLowerCase() === 'localhost';
    const startsLogField = /^\s*[\w.-]+=/.test(rest);
    if (looksLikeHost || firstWord === '4723' || /[.,;]$/.test(firstWord) || startsLogField) {
      return match;
    }
  }
  return scheme + '[REDACTED]@';
}
