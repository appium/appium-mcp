// Only consider text up to the last @ before a path, query, fragment or line break.
const URL_USERINFO_PATTERN = /\b([a-z][a-z0-9+.-]*:\/\/)([^/?#\r\n]+@)/gi;
// Stop at JSON field/array boundaries or a log field like ",owner=".
const FIELD_END = /"[}\]]*[,:]|[,;]\s*[\w.-]+=/;
// A colon can introduce either a password ("alice:123 456") or a port ("hub:4723 failed for ...").
const PORT_BEFORE_SEPARATOR = /^\d+(?=[.,;]|\\*"|\s+[^@\s]+\s)/;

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
  const [tail] = candidate.slice(firstAt).split(FIELD_END, 1);
  const field = candidate.slice(0, firstAt + tail.length);

  const passwordStart = findPasswordStart(field);
  if (passwordStart < 0) {
    const username = field.slice(0, firstAt);
    if (/\s/.test(username) || FIELD_END.test(username)) {
      return -1;
    }
    return field.split(/\s/, 1)[0].lastIndexOf('@');
  }

  // Skip any @ in the username, e.g. alice@corp.test:demo pass@hub.
  const firstPasswordAt = field.indexOf('@', passwordStart);
  const [remainder] = field.slice(firstPasswordAt).split(SEPARATE_WORD, 1);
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
  if (username.includes('[') || /[\s"]/.test(username) || PORT_BEFORE_SEPARATOR.test(field.slice(colon + 1))) {
    return -1;
  }
  return colon + 1;
}
