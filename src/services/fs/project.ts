import * as path from 'node:path';
import { fileExists } from './workspace';

const PACKAGE_JSON = 'package.json';

export type ProjectRootResult = {
  repoRoot: string;
  packageJsonPath: string;
};

export async function findProjectRoot(startDir: string): Promise<ProjectRootResult | null> {
  let currentDir = path.resolve(startDir);

  while (true) {
    const packageJsonPath = path.join(currentDir, PACKAGE_JSON);
    if (await fileExists(packageJsonPath)) {
      return { repoRoot: currentDir, packageJsonPath };
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return null;
    }

    currentDir = parentDir;
  }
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
