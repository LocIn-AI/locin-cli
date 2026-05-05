import * as path from 'node:path';
import { fileExists } from './workspace';

const PACKAGE_JSON = 'package.json';
const DEFAULT_MAX_TRAVERSAL_LEVELS = 5;

export type ProjectRootResult = {
  repoRoot: string;
  packageJsonPath: string;
  startDir: string;
  traversed: boolean;
  levelsUp: number;
};

export async function findProjectRoot(
  startDir: string,
  maxLevels: number = DEFAULT_MAX_TRAVERSAL_LEVELS,
): Promise<ProjectRootResult | null> {
  const start = path.resolve(startDir);
  let currentDir = start;
  let level = 0;

  while (level <= maxLevels) {
    const packageJsonPath = path.join(currentDir, PACKAGE_JSON);
    if (await fileExists(packageJsonPath)) {
      return {
        repoRoot: currentDir,
        packageJsonPath,
        startDir: start,
        traversed: level > 0,
        levelsUp: level,
      };
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return null;
    }

    currentDir = parentDir;
    level++;
  }

  return null;
}

export function resolveScopedWorkspaceRoot(repoRoot: string, scope?: string) {
  const trimmedScope = typeof scope === 'string' ? scope.trim() : '';
  if (!trimmedScope || trimmedScope === '.') {
    return repoRoot;
  }

  const scopedRoot = path.resolve(repoRoot, trimmedScope);
  const relative = path.relative(repoRoot, scopedRoot);
  const isOutsideRoot = relative.startsWith('..') || path.isAbsolute(relative);

  if (isOutsideRoot) {
    throw new Error(`Scope path must stay inside project root: ${trimmedScope}`);
  }

  return scopedRoot;
}
