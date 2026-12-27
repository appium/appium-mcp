import {DOMImplementation, DOMParser, MIME_TYPE, NAMESPACE} from '@xmldom/xmldom';
import type {Document as XMLDocument, Node as XMLNode, Element as XMLElement} from '@xmldom/xmldom';
import {parse} from 'parse5';
import type {DefaultTreeAdapterTypes} from 'parse5';

const domParser = new DOMParser();

export const xmlToDOM = (string: string): XMLDocument => domParser.parseFromString(string, MIME_TYPE.XML_TEXT);

/** Browsers return HTML that is not XML, so xmldom cannot parse it. */
export function htmlToDOM(source: string): XMLDocument {
  // An XHTML document keeps the case of SVG names such as clipPath; an HTML document does not.
  const document = new DOMImplementation().createDocument(NAMESPACE.HTML, '');
  const appendElements = (parent: XMLNode, {childNodes}: DefaultTreeAdapterTypes.ParentNode): void => {
    for (const child of childNodes) {
      if (!('tagName' in child)) {
        continue;
      }
      const element = document.createElement(child.tagName);
      for (const {prefix, name, value} of child.attrs) {
        element.setAttribute(prefix ? `${prefix}:${name}` : name, value);
      }
      parent.appendChild(element);
      appendElements(element, child);
    }
  };
  appendElements(document, parse(source));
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
