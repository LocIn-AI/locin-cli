import * as path from 'node:path';
import { DEFAULT_LOCALE_OUTPUT, DEFAULT_SOURCE_LANGUAGE, applySourceLanguageToLocalePath } from '../../config/paths';
import { readCliConfig } from '../fs/config';
import { fileExists, readTextFile, writeTextFile } from '../fs/workspace';

type PackageJsonShape = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [key: string]: unknown;
};

export type I18nextSetupResult = {
  packageJsonUpdated: boolean;
  createdFiles: string[];
};

function parsePackageJson(raw: string): PackageJsonShape {
  const parsed = JSON.parse(raw) as PackageJsonShape;
  return {
    ...parsed,
    dependencies: { ...(parsed.dependencies ?? {}) },
    devDependencies: { ...(parsed.devDependencies ?? {}) },
  };
}

export async function ensureI18nextSupport(repoRoot: string): Promise<I18nextSetupResult> {
  const createdFiles: string[] = [];
  const cliConfig = await readCliConfig(repoRoot);
  const sourceLanguage = String(cliConfig.sourceLanguage || DEFAULT_SOURCE_LANGUAGE).trim() || DEFAULT_SOURCE_LANGUAGE;
  const packageJsonPath = path.resolve(repoRoot, 'package.json');
  const packageJsonRaw = await readTextFile(packageJsonPath);
  const packageJson = parsePackageJson(packageJsonRaw);

  const dependencies = packageJson.dependencies ?? {};
  let packageJsonUpdated = false;

  if (typeof dependencies.i18next !== 'string') {
    dependencies.i18next = 'latest';
    packageJsonUpdated = true;
  }

  if (typeof dependencies['react-i18next'] !== 'string') {
    dependencies['react-i18next'] = 'latest';
    packageJsonUpdated = true;
  }

  if (packageJsonUpdated) {
    packageJson.dependencies = dependencies;
    await writeTextFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`);
  }

  const i18nSetupPath = path.resolve(repoRoot, 'src/i18n.ts');
  if (!(await fileExists(i18nSetupPath))) {
    const i18nSetupContents = [
      "import i18next from 'i18next';",
      "import { initReactI18next } from 'react-i18next';",
      '',
      'void i18next.use(initReactI18next).init({',
      `  lng: '${sourceLanguage}',`,
      `  fallbackLng: '${sourceLanguage}',`,
      "  resources: {},",
      '  interpolation: {',
      '    escapeValue: false,',
      '  },',
      '});',
      '',
      'export default i18next;',
      '',
    ].join('\n');

    await writeTextFile(i18nSetupPath, i18nSetupContents);
    createdFiles.push(path.relative(repoRoot, i18nSetupPath));
  }

  const localeOutputPath = applySourceLanguageToLocalePath(
    cliConfig.localeOutputPath ?? DEFAULT_LOCALE_OUTPUT,
    sourceLanguage,
  );
  const defaultLocalePath = path.resolve(repoRoot, localeOutputPath);
  if (!(await fileExists(defaultLocalePath))) {
    await writeTextFile(defaultLocalePath, '{}\n');
    createdFiles.push(path.relative(repoRoot, defaultLocalePath));
  }

  return {
    packageJsonUpdated,
    createdFiles,
  };
}
