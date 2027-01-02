import * as path from 'node:path';
import type { I18nextDetectionResult } from './i18next';
import { fileExists, readTextFile } from '../fs/workspace';

// Existing JSON adapters support one message object per language.
// They do not load framework-specific configuration or parse application source.
const localePattern = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;

export type JsonLocaleFramework = 'vue-i18n' | 'next-intl' | 'react-intl';

type FrameworkDependencies = Pick<I18nextDetectionResult,
  'hasI18nextDependency' | 'hasReactI18nextDependency' | 'hasVueI18nDependency' | 'hasNextIntlDependency' | 'hasReactIntlDependency'>;

export function jsonLocaleFramework(detection: FrameworkDependencies): JsonLocaleFramework | undefined {
  if (detection.hasI18nextDependency || detection.hasReactI18nextDependency) return undefined;
  // Preserve the existing Vue and next-intl adapter precedence in mixed projects.
  if (detection.hasVueI18nDependency) return 'vue-i18n';
  if (detection.hasNextIntlDependency) return 'next-intl';
  if (detection.hasReactIntlDependency) return 'react-intl';
  return undefined;
}

export function jsonLocaleCode(file: string): string | undefined {
  const name = path.basename(file, '.json');
  return file.endsWith('.json') && localePattern.test(name) ? name : undefined;
}

export function jsonSourceLanguage(args: Record<string, unknown>, fallback: string): string {
  for (const value of [args.source, args['source-language']]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return fallback;
}

export async function resolveJsonLocaleSource(
  repoRoot: string,
  localeFiles: string[],
  sourceLanguage: string,
  configuredPath: string,
  framework: JsonLocaleFramework,
): Promise<string> {
  const candidates = localeFiles.filter(
    (file) => jsonLocaleCode(file)?.toLowerCase() === sourceLanguage.toLowerCase(),
  );
  const configured = candidates.find((file) => path.normalize(file) === path.normalize(configuredPath));
  const selected = configured ?? (candidates.length === 1 ? candidates[0] : undefined);
  if (selected) {
    if (framework === 'react-intl') await readReactIntlMessages(repoRoot, selected);
    return selected;
  }
  if (candidates.length === 0) {
    throw new Error(`No ${framework} JSON locale found for source language ${sourceLanguage}. Set --source or sourceLanguage to an existing locale.`);
  }
  throw new Error(`Multiple ${framework} JSON locales found for ${sourceLanguage}. Set localeOutputPath in .locin-cli.json to select one.`);
}

export function jsonLocalePath(sourceFile: string, language: string): string {
  if (!localePattern.test(language)) throw new Error(`Invalid locale code: ${language}`);
  return path.join(path.dirname(sourceFile), `${language}.json`);
}

// FormatJS runtime string maps differ from extracted descriptors and compiled ASTs.
// Keep checks specific to React Intl; the existing Vue and next-intl adapters
// continue to accept their nested JSON objects.
export function isReactIntlMessageMap(value: unknown): value is Record<string, string> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value).every((message) => typeof message === 'string');
}

export function parseReactIntlMessages(content: string, file: string): Record<string, string> {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    throw new Error(`Invalid react-intl JSON locale: ${file}`);
  }
  if (!isReactIntlMessageMap(value)) {
    throw new Error(`Unsupported react-intl JSON locale: ${file}. Expected a flat object mapping message IDs to strings.`);
  }
  return value;
}

export async function readReactIntlMessages(repoRoot: string, file: string): Promise<Record<string, string>> {
  return parseReactIntlMessages(await readTextFile(path.resolve(repoRoot, file)), file);
}

export async function checkReactIntlTargets(repoRoot: string, sourceFile: string, languages: string[]): Promise<void> {
  for (const language of languages) {
    const file = jsonLocalePath(sourceFile, language);
    if (await fileExists(path.resolve(repoRoot, file))) await readReactIntlMessages(repoRoot, file);
  }
}
