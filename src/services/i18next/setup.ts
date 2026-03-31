import * as path from 'node:path';
import * as fs from 'node:fs';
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
  tsconfigUpdated: boolean;
};

function parsePackageJson(raw: string): PackageJsonShape {
  const parsed = JSON.parse(raw) as PackageJsonShape;
  return {
    ...parsed,
    dependencies: { ...(parsed.dependencies ?? {}) },
    devDependencies: { ...(parsed.devDependencies ?? {}) },
  };
}

function isTypeScriptProject(repoRoot: string): boolean {
  return fs.existsSync(path.resolve(repoRoot, 'tsconfig.json'));
}

function stripJsonComments(text: string): string {
  return text
    .replace(/\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/,\s*([}\]])/g, '$1');
}

function discoverLocaleLanguages(repoRoot: string, localeOutputPath: string): string[] {
  const localeDir = path.resolve(repoRoot, path.dirname(localeOutputPath));
  const parentDir = path.dirname(localeDir);

  if (!fs.existsSync(parentDir)) return [];

  try {
    const entries = fs.readdirSync(parentDir, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && /^[a-z]{2}(-[A-Za-z]{2,4})?$/.test(e.name))
      .map((e) => e.name.toLowerCase());
  } catch {
    return [];
  }
}

function buildImportName(lang: string): string {
  const safe = lang.replace(/-([a-zA-Z])/g, (_, c) => c.toUpperCase());
  return `${safe}Translation`;
}

function buildRelativeImportPath(repoRoot: string, localeOutputPath: string, lang: string): string {
  const localePath = applySourceLanguageToLocalePath(localeOutputPath, lang);
  const absoluteLocale = path.resolve(repoRoot, localePath);
  const i18nDir = path.resolve(repoRoot, 'src');
  let rel = path.relative(i18nDir, absoluteLocale).replace(/\\/g, '/');
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel;
}

function generateI18nConfig(options: {
  isTs: boolean;
  sourceLanguage: string;
  languages: string[];
  localeOutputPath: string;
  repoRoot: string;
}): string {
  const { isTs, sourceLanguage, languages, localeOutputPath, repoRoot } = options;

  const imports = languages.map((lang) => {
    const name = buildImportName(lang);
    const importPath = buildRelativeImportPath(repoRoot, localeOutputPath, lang);
    return `import ${name} from '${importPath}';`;
  });

  const langList = languages.map((l) => `'${l}'`).join(', ');
  const resourceEntries = languages
    .map((lang) => `    ${lang}: { translation: ${buildImportName(lang)} }`)
    .join(',\n');

  const lines: string[] = [
    "import i18next from 'i18next';",
    "import { initReactI18next } from 'react-i18next';",
    '',
    ...imports,
    '',
  ];

  if (isTs) {
    lines.push(`const supportedLanguages = [${langList}] as const;`);
    lines.push('');
    lines.push('type SupportedLanguage = (typeof supportedLanguages)[number];');
  } else {
    lines.push(`const supportedLanguages = [${langList}];`);
  }

  lines.push('');

  if (isTs) {
    lines.push(`function getInitialLanguage(): SupportedLanguage {`);
  } else {
    lines.push(`function getInitialLanguage() {`);
  }

  lines.push(`  if (typeof window !== 'undefined') {`);
  lines.push(`    const saved = window.localStorage.getItem('locin:language');`);

  if (isTs) {
    lines.push(`    if (saved && supportedLanguages.includes(saved as SupportedLanguage)) {`);
    lines.push(`      return saved as SupportedLanguage;`);
  } else {
    lines.push(`    if (saved && supportedLanguages.includes(saved)) {`);
    lines.push(`      return saved;`);
  }

  lines.push(`    }`);
  lines.push('');
  lines.push(`    const nav = navigator.language?.split('-')[0];`);

  if (isTs) {
    lines.push(`    if (nav && supportedLanguages.includes(nav as SupportedLanguage)) {`);
    lines.push(`      return nav as SupportedLanguage;`);
  } else {
    lines.push(`    if (nav && supportedLanguages.includes(nav)) {`);
    lines.push(`      return nav;`);
  }

  lines.push(`    }`);
  lines.push(`  }`);
  lines.push('');
  lines.push(`  return '${sourceLanguage}';`);
  lines.push(`}`);
  lines.push('');
  lines.push(`const initialLanguage = getInitialLanguage();`);
  lines.push('');
  lines.push(`void i18next.use(initReactI18next).init({`);
  lines.push(`  lng: initialLanguage,`);
  lines.push(`  fallbackLng: '${sourceLanguage}',`);
  lines.push(`  supportedLngs: supportedLanguages,`);
  lines.push(`  resources: {`);
  lines.push(resourceEntries);
  lines.push(`  },`);
  lines.push(`  interpolation: {`);
  lines.push(`    escapeValue: false,`);
  lines.push(`  },`);
  lines.push(`  react: {`);
  lines.push(`    useSuspense: false,`);
  lines.push(`  },`);
  lines.push(`});`);
  lines.push('');

  if (isTs) {
    lines.push(`export function setLanguage(lang: SupportedLanguage) {`);
  } else {
    lines.push(`export function setLanguage(lang) {`);
  }

  lines.push(`  i18next.changeLanguage(lang);`);
  lines.push(`  if (typeof window !== 'undefined') {`);
  lines.push(`    window.localStorage.setItem('locin:language', lang);`);
  lines.push(`  }`);
  lines.push(`}`);
  lines.push('');
  lines.push(`export { i18next };`);
  lines.push(`export default i18next;`);
  lines.push('');

  return lines.join('\n');
}

async function ensureTsconfigResolveJsonModule(repoRoot: string): Promise<boolean> {
  const tsconfigPath = path.resolve(repoRoot, 'tsconfig.json');
  if (!fs.existsSync(tsconfigPath)) return false;

  try {
    const raw = await readTextFile(tsconfigPath);
    const cleaned = stripJsonComments(raw);
    const tsconfig = JSON.parse(cleaned) as { compilerOptions?: Record<string, unknown> };

    if (tsconfig.compilerOptions?.resolveJsonModule === true) return false;

    if (!tsconfig.compilerOptions) tsconfig.compilerOptions = {};
    tsconfig.compilerOptions.resolveJsonModule = true;

    await writeTextFile(tsconfigPath, `${JSON.stringify(tsconfig, null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}

function findExistingI18nFile(repoRoot: string): string | null {
  for (const ext of ['.ts', '.js', '.tsx', '.jsx', '.mjs', '.cjs']) {
    const filePath = path.resolve(repoRoot, `src/i18n${ext}`);
    if (fs.existsSync(filePath)) return filePath;
  }
  return null;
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

  const localeOutputPath = applySourceLanguageToLocalePath(
    cliConfig.localeOutputPath ?? DEFAULT_LOCALE_OUTPUT,
    sourceLanguage,
  );
  const defaultLocalePath = path.resolve(repoRoot, localeOutputPath);
  if (!(await fileExists(defaultLocalePath))) {
    await writeTextFile(defaultLocalePath, '{}\n');
    createdFiles.push(path.relative(repoRoot, defaultLocalePath));
  }

  const isTs = isTypeScriptProject(repoRoot);
  const existingI18nFile = findExistingI18nFile(repoRoot);
  const ext = existingI18nFile ? path.extname(existingI18nFile) : (isTs ? '.ts' : '.js');
  const i18nSetupPath = existingI18nFile ?? path.resolve(repoRoot, `src/i18n${ext}`);

  const discoveredLangs = discoverLocaleLanguages(repoRoot, cliConfig.localeOutputPath ?? DEFAULT_LOCALE_OUTPUT);
  const targetLangs = (cliConfig.targetLanguages ?? []).map((l) => l.toLowerCase());
  const allLangs = Array.from(new Set([sourceLanguage, ...targetLangs, ...discoveredLangs])).sort();

  const i18nContent = generateI18nConfig({
    isTs: ext === '.ts' || ext === '.tsx',
    sourceLanguage,
    languages: allLangs,
    localeOutputPath: cliConfig.localeOutputPath ?? DEFAULT_LOCALE_OUTPUT,
    repoRoot,
  });

  const isNew = !existingI18nFile;
  await writeTextFile(i18nSetupPath, i18nContent);
  if (isNew) {
    createdFiles.push(path.relative(repoRoot, i18nSetupPath));
  }

  const tsconfigUpdated = isTs ? await ensureTsconfigResolveJsonModule(repoRoot) : false;

  return {
    packageJsonUpdated,
    createdFiles,
    tsconfigUpdated,
  };
}

export async function updateI18nConfig(repoRoot: string): Promise<void> {
  const cliConfig = await readCliConfig(repoRoot);
  const sourceLanguage = String(cliConfig.sourceLanguage || DEFAULT_SOURCE_LANGUAGE).trim() || DEFAULT_SOURCE_LANGUAGE;

  const existingFile = findExistingI18nFile(repoRoot);
  if (!existingFile) return;

  const ext = path.extname(existingFile);
  const isTs = ext === '.ts' || ext === '.tsx';

  const discoveredLangs = discoverLocaleLanguages(repoRoot, cliConfig.localeOutputPath ?? DEFAULT_LOCALE_OUTPUT);
  const targetLangs = (cliConfig.targetLanguages ?? []).map((l) => l.toLowerCase());
  const allLangs = Array.from(new Set([sourceLanguage, ...targetLangs, ...discoveredLangs])).sort();

  const content = generateI18nConfig({
    isTs,
    sourceLanguage,
    languages: allLangs,
    localeOutputPath: cliConfig.localeOutputPath ?? DEFAULT_LOCALE_OUTPUT,
    repoRoot,
  });

  await writeTextFile(existingFile, content);
}
