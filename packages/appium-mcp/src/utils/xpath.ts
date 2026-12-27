import {createRequire} from 'node:module';

import {MIME_TYPE, NAMESPACE, type Node} from '@xmldom/xmldom';
import type * as FontoXPath from 'fontoxpath';

// Node cannot import named exports from FontoXPath's CommonJS entry point.
const {evaluateXPathToNodes} = createRequire(import.meta.url)('fontoxpath') as typeof FontoXPath;

export function selectNodes<T extends Node = Node>(
  expression: string,
  context: Node,
  variables?: Record<string, string>,
): T[] {
  // Match unprefixed element names in xmldom's HTML tree without adding
  // namespace prefixes to the XPath sent to the browser.
  const document = context.ownerDocument ?? context;
  const namespaceResolver =
    'contentType' in document && document.contentType === MIME_TYPE.XML_XHTML_APPLICATION
      ? (prefix: string) => (prefix === '' ? NAMESPACE.HTML : document.lookupNamespaceURI(prefix))
      : undefined;
  // Keep selectors and generated UI text out of the process-wide cache.
  return evaluateXPathToNodes<T>(expression, context, null, variables, {disableCache: true, namespaceResolver});
}
