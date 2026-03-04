import * as path from 'node:path';

export const CLI_CONFIG_FILE = '.locin-cli.json';
export const DEFAULT_SOURCE_LANGUAGE = 'en';
export const DEFAULT_LOCALE_OUTPUT = `locales/${DEFAULT_SOURCE_LANGUAGE}/translation.json`;

export function applySourceLanguageToLocalePath(localeOutputPath: string, sourceLanguage: string) {
  const normalizedPath = String(localeOutputPath || '').trim() || DEFAULT_LOCALE_OUTPUT;
  const language = String(sourceLanguage || '').trim() || DEFAULT_SOURCE_LANGUAGE;

  const replaced = normalizedPath
    .replace(/([/\\])en([/\\])/, `$1${language}$2`)
    .replace(/(^|[\\/])en([\\/]|$)/, `$1${language}$2`);

  return replaced;
}

export function resolveRepoPath(repoRoot: string, ...parts: string[]) {
  return path.resolve(repoRoot, ...parts);
}

export function resolveCliConfigPath(repoRoot: string) {
  return resolveRepoPath(repoRoot, CLI_CONFIG_FILE);
}