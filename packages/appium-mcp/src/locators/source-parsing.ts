import {DOMImplementation, DOMParser, MIME_TYPE} from '@xmldom/xmldom';
import type {Document as XMLDocument, Node as XMLNode, Element as XMLElement} from '@xmldom/xmldom';

const domParser = new DOMParser();

export const xmlToDOM = (string: string): XMLDocument => domParser.parseFromString(string, MIME_TYPE.XML_TEXT);

export const htmlToDOM = (source: string): XMLDocument => domParser.parseFromString(source, MIME_TYPE.HTML);

// Keep the browser's element order and all attributes for XPath ranking and
// query filters. Text nodes, scripts' contents and inert template contents
// aren't part of the element tree used for locator generation.
// Some pages override Array.from and ignore its mapper. Use the DOM getters
// directly because form controls can shadow properties such as attributes.
const collectElements = `
const indices = new Map([[null, -1]]);
const rows = [];
for (const el of document.querySelectorAll('*')) {
  const parent = Reflect.get(Node.prototype, 'parentElement', el);
  const row = [indices.get(parent), Reflect.get(Element.prototype, 'localName', el)];
  const attrs = Reflect.get(Element.prototype, 'attributes', el);
  for (let i = 0; i < attrs.length; i++) {
    row.push([attrs[i].name, attrs[i].value]);
  }
  indices.set(el, rows.length);
  rows.push(row);
}`;

/** Browser script for locator generation, without text or inert template descendants. */
export const WEB_ELEMENT_TREE = `${collectElements}
return rows;`;

// Capture the saved HTML and searchable tree in one browser turn. Only XPath
// can inspect text and comments. Pattern searches need just the elements.
const collectContent = `
const walker = document.createTreeWalker(document, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_COMMENT);
for (let node = walker.nextNode(); node; node = walker.nextNode()) {
  content.push([indices.get(node.parentElement), indices.get(node.nextElementSibling) ?? -1, node.nodeType, node.data]);
}`;

/** Build a fixed browser script for filtered saves, independent of the user's XPath and pattern. */
export function webPageSourceScript(withContent: boolean): string {
  return `${collectElements}
const content = [];
${withContent ? collectContent : ''}
return [Reflect.get(Element.prototype, 'outerHTML', document.documentElement), rows, content];`;
}

/** Restore elements, then place each text or comment node before its next element sibling. */
export function webElementsToDOM(rows: unknown, content: unknown = []): XMLDocument {
  if (!Array.isArray(rows) || !rows.length) {
    throw new Error('Expected a non-empty web element tree');
  }
  const document = new DOMImplementation().createDocument(null, '');
  const elements: XMLElement[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || !Number.isInteger(row[0]) || typeof row[1] !== 'string') {
      throw new Error('Invalid web element');
    }
    const [index, name, ...attributes] = row;
    const parent = !elements.length && index === -1 ? document : elements[index];
    if (!parent) {
      throw new Error('Invalid web element parent');
    }
    const element = document.createElement(name);
    for (const pair of attributes) {
      if (!Array.isArray(pair) || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') {
        throw new Error('Invalid web element attribute');
      }
      element.setAttribute(pair[0], pair[1]);
    }
    parent.appendChild(element);
    elements.push(element);
  }
  if (!Array.isArray(content)) {
    throw new Error('Invalid web content');
  }
  for (const item of content) {
    if (!Array.isArray(item)) {
      throw new Error('Invalid web content node');
    }
    const [index, next, type, data] = item;
    const parent = index === -1 ? document : elements[index];
    const before = next === -1 ? null : elements[next];
    if (
      !Number.isInteger(index) ||
      !parent ||
      !Number.isInteger(next) ||
      (next !== -1 && before?.parentNode !== parent) ||
      (type !== document.TEXT_NODE && type !== document.COMMENT_NODE) ||
      typeof data !== 'string'
    ) {
      throw new Error('Invalid web content node');
    }
    parent.insertBefore(
      type === document.TEXT_NODE ? document.createTextNode(data) : document.createComment(data),
      before,
    );
  }
  return document;
}

interface ElementAttributes {
  [key: string]: string;
}

interface JSONElement {
  children: JSONElement[];
  tagName: string;
  attributes: ElementAttributes;
  path: string;
}

/**
 * Get the child nodes of a Node object
 *
 * @param {XMLNode} domNode
 * @returns {Array<XMLNode>} list of Nodes
 */
export function childNodesOf(domNode: XMLNode): XMLNode[] {
  if (!domNode?.hasChildNodes()) {
    return [];
  }
  return Array.from(domNode.childNodes).filter((childNode) => childNode.nodeType === domNode.ELEMENT_NODE);
}

/**
 * Look up an element in the Document source using the provided path
 *
 * @param {string} path a dot-separated string of indices
 * @param {XMLDocument} sourceDoc app source in Document format
 * @returns {XMLNode} element node
 */
export function findDOMNodeByPath(path: string, sourceDoc: XMLDocument): XMLNode {
  let selectedElement =
    childNodesOf(sourceDoc)[0] || (sourceDoc.documentElement ? childNodesOf(sourceDoc.documentElement)[0] : null);
  if (!selectedElement) {
    throw new Error('No element found in document');
  }
  for (const index of path.split('.')) {
    selectedElement = childNodesOf(selectedElement)[parseInt(index, 10)];
  }
  return selectedElement;
}

export function domToJSON(sourceDoc: XMLDocument): JSONElement {
  const translateRecursively = (
    domNode: XMLNode,
    parentPath: string = '',
    index: number | null = null,
  ): JSONElement => {
    const attributes: ElementAttributes = {};
    if ((domNode as XMLElement).attributes) {
      const elementNode = domNode as XMLElement;
      for (let attrIdx = 0; attrIdx < elementNode.attributes.length; ++attrIdx) {
        const attr = elementNode.attributes.item(attrIdx);
        if (attr) {
          // keep the value as is: simple locators are built from it and must match the element
          attributes[attr.name] = attr.value;
        }
      }
    }

    // Dot Separated path of indices
    const path = index == null ? '' : `${!parentPath ? '' : parentPath + '.'}${index}`;

    return {
      children: childNodesOf(domNode).map((childNode, childIndex) => translateRecursively(childNode, path, childIndex)),
      tagName: domNode.nodeName,
      attributes,
      path,
    };
  };

  // get the first child element node in the doc. some drivers write their xml differently so we
  // first try to find an element as a direct descended of the doc, then look for one in
  // documentElement
  const firstChild =
    childNodesOf(sourceDoc)[0] || (sourceDoc.documentElement ? childNodesOf(sourceDoc.documentElement)[0] : null);

  return firstChild
    ? translateRecursively(firstChild)
    : {
        children: [],
        tagName: '',
        attributes: {},
        path: '',
      };
}

export type {ElementAttributes, JSONElement};
