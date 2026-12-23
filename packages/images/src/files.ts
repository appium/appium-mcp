import {constants} from 'node:fs';
import {open, realpath} from 'node:fs/promises';
import {isAbsolute, relative, resolve, sep} from 'node:path';

const MAX_BYTES = 10 * 1024 * 1024;
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const JPEG = Buffer.from('ffd8ff', 'hex');

export async function loadImage(root: string, imagePath: string): Promise<string> {
  if (isAbsolute(imagePath) || imagePath.split(sep).includes('..')) {
    throw new Error('Use a relative image path inside APPIUM_MCP_IMAGES_DIR.');
  }
  const directory = await realpath(root);
  const file = await realpath(resolve(directory, imagePath));
  const path = relative(directory, file);
  if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) {
    throw new Error('Image resolves outside APPIUM_MCP_IMAGES_DIR.');
  }

  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_BYTES) {
      throw new Error('Expected an image file of at most 10 MiB.');
    }
    const data = await handle.readFile();
    if (!data.subarray(0, PNG.length).equals(PNG) && !data.subarray(0, JPEG.length).equals(JPEG)) {
      throw new Error('Expected a PNG or JPEG image.');
    }
    return data.toString('base64');
  } finally {
    await handle.close();
  }
}
