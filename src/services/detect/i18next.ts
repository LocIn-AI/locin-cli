import * as path from 'node:path';
import { fileExists, listWorkspaceFiles, readTextFile } from '../fs/workspace';

export type I18nextDetectionResult = {
  hasI18nextDependency: boolean;
  hasReactI18nextDependency: boolean;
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

  const [foundInitFiles, foundLocaleFiles] = await Promise.all([
    listWorkspaceFiles(repoRoot, { patterns: initPatterns }),
    listWorkspaceFiles(repoRoot, { patterns: localePatterns }),
  ]);

  return {
    hasI18nextDependency,
    hasReactI18nextDependency,
    foundInitFiles,
    foundLocaleFiles,
  };
}
