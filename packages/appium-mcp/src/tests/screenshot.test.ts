import * as os from 'node:os';
import {join} from 'node:path';

import {describe, test, expect, beforeEach, afterEach} from '@jest/globals';

import {resolveScreenshotDir} from '../utils/paths.js';

describe('resolveScreenshotDir', () => {
  const originalEnv = process.env.SCREENSHOTS_DIR;
  const cwd = process.cwd();

  beforeEach(() => {
    delete process.env.SCREENSHOTS_DIR;
  });

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env.SCREENSHOTS_DIR = originalEnv;
    } else {
      delete process.env.SCREENSHOTS_DIR;
    }
  });

  test('should return os.tmpdir() when SCREENSHOTS_DIR is not set', () => {
    const result = resolveScreenshotDir();
    expect(result).toBe(os.tmpdir());
  });

  test('should return os.tmpdir() when SCREENSHOTS_DIR is empty string', () => {
    process.env.SCREENSHOTS_DIR = '';
    const result = resolveScreenshotDir();
    expect(result).toBe(os.tmpdir());
  });

  test('should return absolute path as-is when SCREENSHOTS_DIR is absolute', () => {
    const absolutePath = '/tmp/screenshots';
    process.env.SCREENSHOTS_DIR = absolutePath;
    const result = resolveScreenshotDir();
    expect(result).toBe(absolutePath);
  });

  test('should join relative path with process.cwd()', () => {
    const relativePath = 'screenshots';
    process.env.SCREENSHOTS_DIR = relativePath;
    const result = resolveScreenshotDir();
    expect(result).toBe(join(cwd, relativePath));
  });

  test('should handle nested relative paths', () => {
    const relativePath = 'output/screenshots/test';
    process.env.SCREENSHOTS_DIR = relativePath;
    const result = resolveScreenshotDir();
    expect(result).toBe(join(cwd, relativePath));
  });

  test('should handle relative path starting with ./', () => {
    const relativePath = './screenshots';
    process.env.SCREENSHOTS_DIR = relativePath;
    const result = resolveScreenshotDir();
    expect(result).toBe(join(cwd, relativePath));
  });

  test('should handle relative path with parent directory reference', () => {
    const relativePath = '../screenshots';
    process.env.SCREENSHOTS_DIR = relativePath;
    const result = resolveScreenshotDir();
    expect(result).toBe(join(cwd, relativePath));
  });
});
