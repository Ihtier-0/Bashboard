import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

// A first-run library or a new script may not exist yet. Resolve the closest
// existing ancestor, including macOS /var aliases and Windows short paths.
export function canonicalPath(input: string): string {
  const path = resolve(input);
  try {
    return realpathSync.native(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(path) === path) throw e;
    return join(canonicalPath(dirname(path)), basename(path));
  }
}
