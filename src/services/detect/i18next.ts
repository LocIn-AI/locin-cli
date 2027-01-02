import * as path from 'node:path';
import { fileExists, listWorkspaceFiles, readTextFile } from '../fs/workspace';
import { jsonLocaleCode, jsonLocaleFramework } from './jsonLocales';

export type I18nextDetectionResult = {
  hasI18nextDependency: boolean;
  hasReactI18nextDependency: boolean;
  hasVueI18nDependency: boolean;
  hasNextIntlDependency: boolean;
  hasReactIntlDependency: boolean;
  foundInitFiles: string[];
  foundLocaleFiles: string[];
};

function safeJsonParse<T>(input: string): T | null {
  try {
    return JSON.parse(input) as T;
  } catch {
    return null;
  }
}

export async function detectI18next(repoRoot: string): Promise<I18nextDetectionResult> {
  const packageJsonPath = path.resolve(repoRoot, 'package.json');
  const packageJsonExists = await fileExists(packageJsonPath);

  let hasI18nextDependency = false;
  let hasReactI18nextDependency = false;
  let hasVueI18nDependency = false;
  let hasNextIntlDependency = false;
  let hasReactIntlDependency = false;

  if (packageJsonExists) {
    const packageJsonRaw = await readTextFile(packageJsonPath);
    const packageJson = safeJsonParse<{
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    }>(packageJsonRaw);

    if (packageJson) {
      const mergedDependencies = {
        ...(packageJson.dependencies ?? {}),
        ...(packageJson.devDependencies ?? {}),
      };

      hasI18nextDependency = typeof mergedDependencies.i18next === 'string';
      hasReactI18nextDependency = typeof mergedDependencies['react-i18next'] === 'string';
      hasVueI18nDependency = typeof mergedDependencies['vue-i18n'] === 'string';
      hasNextIntlDependency = typeof mergedDependencies['next-intl'] === 'string';
      hasReactIntlDependency = typeof mergedDependencies['react-intl'] === 'string';
    }
  }

  const initPatterns = [
    '**/i18n.{ts,tsx,js,jsx,mjs,cjs}',
    '**/*i18n*.{ts,tsx,js,jsx,mjs,cjs}',
    '**/localization/**/*.{ts,tsx,js,jsx,mjs,cjs}',
  ];

  const localePatterns = [
    '**/{locales,i18n,translations}/**/*.{json,yaml,yml}',
    '**/*.locale.{json,yaml,yml}',
  ];

  const dependencies = { hasI18nextDependency, hasReactI18nextDependency, hasVueI18nDependency, hasNextIntlDependency, hasReactIntlDependency };
  const framework = jsonLocaleFramework(dependencies);
  const [foundInitFiles, localeFiles] = await Promise.all([
    listWorkspaceFiles(repoRoot, { patterns: initPatterns }),
    listWorkspaceFiles(repoRoot, { patterns: framework ? ['**/{locales,messages,i18n}/**/*.json'] : localePatterns }),
  ]);

  return {
    ...dependencies,
    foundInitFiles,
    foundLocaleFiles: framework ? localeFiles.filter((file) => jsonLocaleCode(file) !== undefined) : localeFiles,
  };
}
