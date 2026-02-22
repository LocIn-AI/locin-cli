import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { globby } from 'globby';

export type WorkspaceFile = {
  absolutePath: string;
  relativePath: string;
};

export async function fileExists(filePath: string) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function readTextFile(filePath: string) {
  return fs.readFile(filePath, 'utf8');
}

export async function writeTextFile(filePath: string, contents: string) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  return fs.writeFile(filePath, contents, 'utf8');
}

export type ListWorkspaceFilesOptions = {
  patterns?: string[];
  ignore?: string[];
  includeDotfiles?: boolean;
};

export async function listWorkspaceFiles(repoRoot: string, options: ListWorkspaceFilesOptions = {}) {
  const {
    patterns = ['**/*'],
    ignore = ['**/node_modules/**', '**/dist/**', '**/.git/**'],
    includeDotfiles = false,
  } = options;

  return globby(patterns, {
    cwd: repoRoot,
    onlyFiles: true,
    dot: includeDotfiles,
    gitignore: true,
    ignore,
    followSymbolicLinks: false,
  });
}
