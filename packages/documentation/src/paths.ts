import {existsSync} from 'node:fs';
import path from 'node:path';

export function resolveAppiumResourcesPath(...segments: string[]): string {
  const packagedResourcesPath = path.join(import.meta.dirname, 'resources');
  if (existsSync(packagedResourcesPath)) {
    return path.join(packagedResourcesPath, ...segments);
  }

  return path.join(import.meta.dirname, '..', 'src', 'resources', ...segments);
}
