// Standalone Node.js script to generate locators for all elements from sourceXML
// Using existing functions from src/locators directory

import type {Document as XMLDocument} from '@xmldom/xmldom';

import {log} from '../logger.js';
import {shouldIncludeElement} from './element-filter.js';
import type {FilterOptions} from './element-filter.js';
import {createBatchSelector, getSuggestedLocators} from './locator-generation.js';
import {domToJSON, xmlToDOM} from './source-parsing.js';
import type {JSONElement} from './source-parsing.js';
import type {DriverName} from './types.js';

// Below this size FontoXPath's parsing overhead can outweigh faster traversal.
const MIN_ANDROID_ELEMENTS_FOR_FONTOXPATH = 64;

export interface LocatorGenerationOptions extends FilterOptions {
  /** Additional XPath attributes, tried before the built-in attributes. */
  xpathAttributes?: string[];
}

export interface ElementWithLocators {
  tagName: string;
  locators: Record<string, string>;
  text: string;
  contentDesc: string;
  resourceId: string;
  clickable: boolean;
  enabled: boolean;
  displayed: boolean;
}

/**
 * Main function to generate locators for all elements from sourceXML
 *
 * @param sourceXML - The XML page source to process
 * @param isNative - Whether this is a native context
 * @param automationName - The automation driver name (uiautomator2, xcuitest, etc.)
 * @param filters - Optional filters to apply when selecting elements
 * @returns Array of elements with their generated locators
 */
export function generateAllElementLocators(
  sourceXML: string,
  isNative: boolean = true,
  automationName: DriverName,
  filters: LocatorGenerationOptions = {},
): ElementWithLocators[] {
  const sourceDoc = xmlToDOM(sourceXML);
  const sourceJSON = domToJSON(sourceDoc);
  const results: ElementWithLocators[] = [];

  if (sourceJSON) {
    const useFontoXPath =
      isNative &&
      automationName === 'uiautomator2' &&
      !sourceXML.includes('xmlns') &&
      sourceDoc.getElementsByTagName('*').length >= MIN_ANDROID_ELEMENTS_FOR_FONTOXPATH;
    traverseAndProcessElements(
      sourceJSON,
      sourceDoc,
      isNative,
      automationName,
      filters,
      results,
      createBatchSelector(useFontoXPath),
    );
  }

  return results;
}

/**
 * Transforms a JSONElement with locators into ElementWithLocators format
 */
function transformElementWithLocators(element: JSONElement, locators: [string, string][]): ElementWithLocators {
  // Filter out any undefined or invalid entries before converting to object
  const validLocators = locators.filter(
    (locator): locator is [string, string] =>
      Array.isArray(locator) &&
      locator.length === 2 &&
      typeof locator[0] === 'string' &&
      typeof locator[1] === 'string',
  );

  return {
    tagName: element.tagName,
    locators: Object.fromEntries(validLocators),
    text: element.attributes.text || '',
    contentDesc: element.attributes['content-desc'] || '',
    resourceId: element.attributes['resource-id'] || '',
    clickable: element.attributes.clickable === 'true',
    enabled: element.attributes.enabled === 'true',
    displayed: element.attributes.displayed === 'true',
  };
}

/**
 * Processes a single element: generates locators if it passes filters
 */
function processElement(
  element: JSONElement,
  sourceDoc: XMLDocument,
  isNative: boolean,
  automationName: DriverName,
  filters: LocatorGenerationOptions,
  results: ElementWithLocators[],
  select: ReturnType<typeof createBatchSelector>,
): void {
  if (!shouldIncludeElement(element, filters, isNative, automationName)) {
    return;
  }

  try {
    const strategyMap = getSuggestedLocators(
      element,
      sourceDoc,
      isNative,
      automationName,
      filters.xpathAttributes,
      select,
    );
    results.push(transformElementWithLocators(element, strategyMap));
  } catch (error) {
    log.error(`Error generating locators for element at path ${element.path}:`, error);
  }
}

/**
 * Recursively traverses the element tree and processes each element
 */
function traverseAndProcessElements(
  element: JSONElement | null,
  sourceDoc: XMLDocument,
  isNative: boolean,
  automationName: DriverName,
  filters: LocatorGenerationOptions,
  results: ElementWithLocators[],
  select: ReturnType<typeof createBatchSelector>,
): void {
  if (!element) {
    return;
  }

  // Process current element
  processElement(element, sourceDoc, isNative, automationName, filters, results, select);

  // Recursively process children (even if parent was filtered out)
  if (element.children && element.children.length > 0) {
    element.children.forEach((child) =>
      traverseAndProcessElements(child, sourceDoc, isNative, automationName, filters, results, select),
    );
  }
}
