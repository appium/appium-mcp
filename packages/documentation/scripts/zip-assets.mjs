import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {zip as appiumZip} from '@appium/support';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Adjust these paths for your use case
const ZIP_SOURCE_DIR = path.join(__dirname, '..', 'src', 'resources', 'submodules');
const ZIP_OUTPUT_PATH = path.join(__dirname, '..', 'src', 'resources', 'submodules.zip');
const UNZIP_TARGET_DIR = path.join(__dirname, '..', 'src', 'resources', 'submodules');

export async function zipAssets() {
  const zipBase64 = await appiumZip.toInMemoryZip(ZIP_SOURCE_DIR);
  const zipBuffer = Buffer.from(zipBase64, 'base64');
  await fs.writeFile(ZIP_OUTPUT_PATH, zipBuffer);
  console.log(`Zipped ${ZIP_SOURCE_DIR} -> ${ZIP_OUTPUT_PATH}`);
}

const fileExists = async (filePath) => {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
};

export async function unzipAssets() {
  if (!(await fileExists(ZIP_OUTPUT_PATH))) {
    console.log(`Target directory ${ZIP_OUTPUT_PATH} does not exist. Skipping unzip.`);
    return;
  }
  await appiumZip.extractAllTo(ZIP_OUTPUT_PATH, UNZIP_TARGET_DIR);
  console.log(`Unzipped ${ZIP_OUTPUT_PATH} -> ${UNZIP_TARGET_DIR}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cmd = process.argv[2];
  try {
    if (cmd === 'zip') {
      await zipAssets();
    } else if (cmd === 'unzip') {
      await unzipAssets();
    } else {
      console.log('Usage: node zip-assets.mjs [zip|unzip]');
    }
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
