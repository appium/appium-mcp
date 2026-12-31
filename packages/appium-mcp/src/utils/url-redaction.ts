// Only consider text up to the last @ before a path, query, fragment or line break.
const URL_USERINFO_PATTERN = /\b([a-z][a-z0-9+.-]*:\/\/)([^/?#\r\n]+@)/gi;
// A closing JSON string can be followed by whitespace and nested containers.
const JSON_BOUNDARY = /"[\s}\]]*[,:]/;
// Require whitespace before a log field. A compact ";key=value" can be userinfo.
const LOG_FIELD = /\s[\w.-]+=/;

// Passwords can contain spaces. Stop at a separate word or after a recognizable host.
const SEPARATE_WORD = /\s[^@\s]+\s/;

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
 * Best-effort fallback for URLs embedded in prose or serialized data.
 * Use sanitizeUrlForDisplay when the entire input is a URL.
 */
export function redactUrlCredentials(text: string): string {
  return text.replace(URL_USERINFO_PATTERN, (match, scheme: string, candidate: string) => {
    const at = findUserInfoEnd(candidate);
    return at < 0 ? match : scheme + '[REDACTED]' + candidate.slice(at);
  });
}

function findUserInfoEnd(candidate: string): number {
  // Quotes and commas can occur inside a password. Only look for the next
  // field after an @, then ignore any @ in that field (e.g. an owner's email).
  const firstAt = candidate.indexOf('@');
  const [tail] = candidate.slice(firstAt).split(JSON_BOUNDARY, 1);
  const field = candidate.slice(0, firstAt + tail.length);

  const passwordStart = findPasswordStart(field);
  if (passwordStart < 0) {
    const username = field.slice(0, firstAt);
    if (/\s/.test(username) || JSON_BOUNDARY.test(username)) {
      return -1;
    }
    return field.split(/\s/, 1)[0].lastIndexOf('@');
  }

  // Skip any @ in the username, e.g. alice@corp.test:demo pass@hub.
  const firstPasswordAt = field.indexOf('@', passwordStart);
  const [beforeLogField] = field.slice(firstPasswordAt).split(LOG_FIELD, 1);
  const [remainder] = beforeLogField.split(SEPARATE_WORD, 1);
  for (const match of remainder.matchAll(/@([^@\s]+)\s/g)) {
    const host = match[1];
    if (host.toLowerCase() === 'localhost' || /[.:\]]/.test(host)) {
      return firstPasswordAt + match.index;
    }
  }
  return firstPasswordAt + remainder.lastIndexOf('@');
}

function findPasswordStart(field: string): number {
  const colon = field.indexOf(':');
  // Ignore colons in a host (alice@[::1]:4723) or in surrounding prose.
  if (colon < 0 || colon > field.lastIndexOf('@')) {
    return -1;
  }
  const username = field.slice(0, colon);
  if (username.includes('[') || /[\s"]/.test(username)) {
    return -1;
  }
  const beforeAt = field.slice(colon + 1, field.indexOf('@', colon));
  return looksLikePortInText(beforeAt) ? -1 : colon + 1;
}

// Keep "alice:123 pass@hub" intact for masking. Digits alone do not imply a port.
function looksLikePortInText(text: string): boolean {
  if (/^\d+\\*"/.test(text)) {
    return JSON_BOUNDARY.test(text);
  }
  if (!/^\d+[.,;]?\s/.test(text)) {
    return false;
  }
  return LOG_FIELD.test(text) || SEPARATE_WORD.test(text) || /\s\(/.test(text);
}
