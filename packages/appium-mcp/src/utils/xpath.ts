import {createRequire} from 'node:module';

import type {Node} from '@xmldom/xmldom';
import type * as FontoXPath from 'fontoxpath';

// Node cannot import named exports from FontoXPath's CommonJS entry point.
const {evaluateXPathToNodes} = createRequire(import.meta.url)('fontoxpath') as typeof FontoXPath;

export function selectNodes<T extends Node = Node>(
  expression: string,
  context: Node,
  variables?: Record<string, string>,
): T[] {
  // Keep selectors and generated UI text out of the process-wide cache.
  return evaluateXPathToNodes<T>(expression, context, null, variables, {disableCache: true});
}
