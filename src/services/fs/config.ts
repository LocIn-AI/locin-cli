import { DEFAULT_LOCALE_OUTPUT, DEFAULT_SOURCE_LANGUAGE, resolveCliConfigPath } from '../../config/paths';
import { CliConfigSchema, type CliConfig } from '../../types/config';
import { fileExists, readTextFile, writeTextFile } from './workspace';

type JsonRecord = Record<string, unknown>;

const DEFAULT_SOURCE_PATTERNS = [
  'src/**/*.{ts,tsx,js,jsx}',
  '!**/*.d.ts',
  '!**/node_modules/**',
  '!**/dist/**',
]; 

const DEFAULT_CONFIG: CliConfig = {
  sourceLanguage: DEFAULT_SOURCE_LANGUAGE,
  localeOutputPath: DEFAULT_LOCALE_OUTPUT,
  sourcePatterns: DEFAULT_SOURCE_PATTERNS,
  targetLanguages: [],
  offerDeepScan: true,
};

export function getDefaultCliConfig(): CliConfig {
  return {
    ...DEFAULT_CONFIG,
    sourcePatterns: [...DEFAULT_SOURCE_PATTERNS],
    apiBaseUrl: undefined,
    token: undefined,
    projectId: undefined,
    sourceLanguage: DEFAULT_SOURCE_LANGUAGE,
    targetLanguages: [],
    offerDeepScan: true,
  };
}

export async function cliConfigExists(repoRoot: string): Promise<boolean> {
  const configPath = resolveCliConfigPath(repoRoot);
  return fileExists(configPath);
}

function hasKnownConfigDrift(rawObject: JsonRecord, parsed: CliConfig): boolean {
  const keys = Object.keys(parsed) as Array<keyof CliConfig>;
  return keys.some((key) => {
    if (!(key in rawObject)) {
      return true;
    }

    return JSON.stringify(rawObject[key]) !== JSON.stringify(parsed[key]);
  });
}

export async function syncCliConfigWithDefaults(repoRoot: string): Promise<{
  configPath: string;
  existed: boolean;
  updated: boolean;
}> {
  const configPath = resolveCliConfigPath(repoRoot);
  const existed = await fileExists(configPath);

  if (!existed) {
    const defaults = getDefaultCliConfig();
    await writeTextFile(configPath, `${JSON.stringify(defaults, null, 2)}\n`);
    return {
      configPath,
      existed: false,
      updated: true,
    };
  }

  const raw = await readTextFile(configPath);
  const json = JSON.parse(raw) as unknown;
  const rawObject = (json && typeof json === 'object' && !Array.isArray(json) ? json : {}) as JsonRecord;
  const parsed = CliConfigSchema.parse({ ...getDefaultCliConfig(), ...rawObject });
  const updated = hasKnownConfigDrift(rawObject, parsed);

  if (updated) {
    const merged: JsonRecord = {
      ...rawObject,
      ...parsed,
    };
    await writeTextFile(configPath, `${JSON.stringify(merged, null, 2)}\n`);
  }

  return {
    configPath,
    existed: true,
    updated,
  };
}

export async function readCliConfig(repoRoot: string): Promise<CliConfig> {
  const configPath = resolveCliConfigPath(repoRoot);
  const hasCurrentConfig = await fileExists(configPath);

  const effectiveConfigPath = hasCurrentConfig ? configPath : '';

  if (!effectiveConfigPath) {
    return getDefaultCliConfig();
  }

  const raw = await readTextFile(effectiveConfigPath);
  const json = JSON.parse(raw) as unknown;
  return CliConfigSchema.parse({ ...getDefaultCliConfig(), ...(json as object) });
}

export async function writeCliConfig(repoRoot: string, config: CliConfig): Promise<string> {
  const configPath = resolveCliConfigPath(repoRoot);
  const parsed = CliConfigSchema.parse(config);
  await writeTextFile(configPath, `${JSON.stringify(parsed, null, 2)}\n`);
  return configPath;
}
