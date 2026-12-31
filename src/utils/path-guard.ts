import fs from 'fs-extra';
import * as path from 'path';

/**
 * Optional sandbox for every path the tools read or write.
 *
 * Set `SVG_TO_FONT_ALLOWED_DIRS` to one or more directories (separated by `:` on macOS/Linux, `;` on Windows).
 * When it is set, any path outside those directories is rejected, symlinks included.
 * When it is not set, paths are not restricted (the behaviour of earlier versions).
 */
export const ALLOWED_DIRS_ENV = 'SVG_TO_FONT_ALLOWED_DIRS';

let cachedRoots: string[] | null | undefined;

/** Resolves a path through symlinks; for a path that does not exist yet, resolves its nearest existing ancestor. */
async function canonicalPath(target: string): Promise<string> {
  const absolute = path.resolve(target);
  const missing: string[] = [];
  let current = absolute;

  while (true) {
    try {
      const real = await fs.realpath(current);
      return missing.length > 0 ? path.join(real, ...missing.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return absolute;
      }
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

export async function getAllowedRoots(): Promise<string[] | null> {
  if (cachedRoots !== undefined) {
    return cachedRoots;
  }

  const raw = process.env[ALLOWED_DIRS_ENV]?.trim();
  if (!raw) {
    cachedRoots = null;
    return cachedRoots;
  }

  const entries = raw
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);

  cachedRoots = await Promise.all(entries.map((entry) => canonicalPath(entry)));
  return cachedRoots;
}

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export async function isPathAllowed(target: string): Promise<boolean> {
  const roots = await getAllowedRoots();
  if (!roots) {
    return true;
  }

  const resolved = await canonicalPath(target);
  return roots.some((root) => isInside(root, resolved));
}

/**
 * Checks a set of named paths and returns an error message for the first one outside the allowed directories,
 * or `null` when all of them are allowed (or no restriction is configured).
 */
export async function checkAllowedPaths(paths: Record<string, string | undefined>): Promise<string | null> {
  const roots = await getAllowedRoots();
  if (!roots) {
    return null;
  }

  for (const [name, value] of Object.entries(paths)) {
    if (value !== undefined && !(await isPathAllowed(value))) {
      return `❌ ${name} "${value}" is outside the allowed directories (${ALLOWED_DIRS_ENV}).`;
    }
  }

  return null;
}

/** Drops files that resolve (through symlinks) outside the allowed directories. */
export async function filterAllowedFiles(files: string[]): Promise<string[]> {
  const roots = await getAllowedRoots();
  if (!roots) {
    return files;
  }

  const allowed = await Promise.all(files.map((file) => isPathAllowed(file)));
  return files.filter((_, index) => allowed[index]);
}
