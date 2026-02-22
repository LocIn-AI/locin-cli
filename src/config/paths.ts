import * as path from 'node:path';

export const CLI_CONFIG_FILE = '.locin-cli.json';
export const DEFAULT_LOCALE_OUTPUT = 'locales/en/translation.json';

export function resolveRepoPath(repoRoot: string, ...parts: string[]) {
  return path.resolve(repoRoot, ...parts);
}

export function resolveCliConfigPath(repoRoot: string) {
  return resolveRepoPath(repoRoot, CLI_CONFIG_FILE);
}