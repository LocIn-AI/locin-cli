import * as path from 'node:path';
import type { I18nextDetectionResult } from './i18next';

// This first adapter supports one JSON message object per language, rather than
// loading application configuration or parsing Vue single-file components.
const localePattern = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;

export function usesVueI18n(detection: I18nextDetectionResult): boolean {
  return detection.hasVueI18nDependency && !detection.hasI18nextDependency && !detection.hasReactI18nextDependency;
}

export function vueLocaleCode(file: string): string | undefined {
  const name = path.basename(file, '.json');
  return file.endsWith('.json') && localePattern.test(name) ? name : undefined;
}

export function vueSourceLanguage(args: Record<string, unknown>, fallback: string): string {
  for (const value of [args.source, args['source-language']]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return fallback;
}

export function resolveVueLocaleSource(
  localeFiles: string[],
  sourceLanguage: string,
  configuredPath: string,
): string {
  const candidates = localeFiles.filter(
    (file) => vueLocaleCode(file)?.toLowerCase() === sourceLanguage.toLowerCase(),
  );
  const configured = candidates.find((file) => path.normalize(file) === path.normalize(configuredPath));
  if (configured) return configured;
  if (candidates.length === 1) return candidates[0]!;
  if (candidates.length === 0) {
    throw new Error(`No vue-i18n JSON locale found for source language ${sourceLanguage}. Set --source or sourceLanguage to an existing locale.`);
  }
  throw new Error(`Multiple vue-i18n JSON locales found for ${sourceLanguage}. Set localeOutputPath in .locin-cli.json to select one.`);
}

export function vueLocalePath(sourceFile: string, language: string): string {
  if (!localePattern.test(language)) throw new Error(`Invalid locale code: ${language}`);
  return path.join(path.dirname(sourceFile), `${language}.json`);
}
