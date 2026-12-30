import {AsyncLocalStorage} from 'node:async_hooks';
import {readFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';

const SECRETS_FILE_ENV = 'APPIUM_MCP_SECRETS_FILE';
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PLACEHOLDER_START = '{{secret:';
const PLACEHOLDER = /^\{\{secret:([^{}]*)\}\}$/;
// Masking a shorter value would also rewrite unrelated prices, counts and IDs.
const MIN_SECRET_LENGTH = 6;
// Page sources and element IDs use words such as password, so masking one would break them.
const PLAIN_WORD = /^[A-Za-z]?[a-z]*$/;

export interface Secret {
  readonly name: string;
  readonly value: string;
}

/** The secrets of one server, longest value first. */
export type Secrets = readonly Secret[];

// Driver commands have no server reference, so each tool call carries the secrets of its server.
const callSecrets = new AsyncLocalStorage<Secrets>();

/** Load the operator's secrets. Fails startup rather than running with some of them unmasked. */
export async function loadSecretsFromEnv(): Promise<Secrets> {
  const path = process.env[SECRETS_FILE_ENV];
  if (path === undefined) {
    return [];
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
  return Object.freeze(loaded.sort((a, b) => b.value.length - a.value.length));
}

/** Run a tool with the secrets of its server only. */
export function withSecrets<T>(secrets: Secrets, run: () => T): T {
  return callSecrets.run(secrets, run);
}

/** The secrets of the server that runs the current tool. */
export function currentSecrets(): Secrets {
  return callSecrets.getStore() ?? [];
}

/** Names the model may type as placeholders. */
export function secretNames(secrets = currentSecrets()): string[] {
  return secrets.map(({name}) => name).sort();
}

/** Explain why text cannot be typed, or return undefined. Without secrets, all text is literal. */
export function secretProblem(text: string): string | undefined {
  const secrets = currentSecrets();
  if (!secrets.length || !text.includes(PLACEHOLDER_START)) {
    return;
  }
  const name = PLACEHOLDER.exec(text)?.[1];
  if (name === undefined) {
    return 'A secret placeholder must be the entire text. Nothing was typed.';
  }
  return findSecret(name) ? undefined : `Unknown secret. Available: ${secretNames().join(', ')}. Nothing was typed.`;
}

/** Replace a placeholder with its value. Never put the result in a message. */
export function resolveSecret(text: string): string {
  const problem = secretProblem(text);
  if (problem) {
    throw new Error(problem);
  }
  return findSecret(PLACEHOLDER.exec(text)?.[1])?.value ?? text;
}

function findSecret(name?: string): Secret | undefined {
  return currentSecrets().find((secret) => secret.name === name);
}

// parseEnv silently shortens these values, which would type the wrong password.
function rejectAmbiguousValues(content: string): void {
  const assignments = /^[ \t]*(?:export[ \t]+)?([^\s=#]+)[ \t]*=[ \t]*(?:(["'`])[\s\S]*?\2)?([^\n]*)/gm;
  for (const [, name, quote, rest] of content.matchAll(assignments)) {
    const [trailing] = rest.trim().split(/(?:^|\s)#/);
    if (quote ? trailing : /^["'`]|#/.test(trailing)) {
      throw new Error(
        `${SECRETS_FILE_ENV}: ${NAME.test(name) ? name : 'an entry'} is ambiguous. ` +
          'Put the value in quotes of a kind it does not contain.',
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
  if (PLAIN_WORD.test(value)) {
    throw new Error(`${SECRETS_FILE_ENV}: ${name} must not be a plain word such as password.`);
  }
  if (value.includes(PLACEHOLDER_START)) {
    throw new Error(`${SECRETS_FILE_ENV}: ${name} must not contain a secret placeholder.`);
  }
  return Object.freeze({name, value});
}
