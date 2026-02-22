import { DEFAULT_LOCALE_OUTPUT, resolveCliConfigPath } from '../../config/paths';
import { CliConfigSchema, type CliConfig } from '../../types/config';
import { fileExists, readTextFile, writeTextFile } from './workspace';

const DEFAULT_SOURCE_PATTERNS = [
  'src/**/*.{ts,tsx,js,jsx}',
  '!**/*.d.ts',
  '!**/node_modules/**',
  '!**/dist/**',
]; 

const DEFAULT_CONFIG: CliConfig = {
  localeOutputPath: DEFAULT_LOCALE_OUTPUT,
  sourcePatterns: DEFAULT_SOURCE_PATTERNS,
  targetLanguages: [],
};

export function getDefaultCliConfig(): CliConfig {
  return {
    ...DEFAULT_CONFIG,
    sourcePatterns: [...DEFAULT_SOURCE_PATTERNS],
    apiBaseUrl: undefined,
    token: undefined,
    projectId: undefined,
    targetLanguages: [],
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
