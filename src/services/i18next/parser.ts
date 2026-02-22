import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { globby } from 'globby';
import { DEFAULT_LOCALE_OUTPUT } from '../../config/paths';
import { readCliConfig } from '../fs/config';
import { readTextFile, writeTextFile } from '../fs/workspace';

type ExtractI18nextResourcesOptions = {
  repoRoot: string;
  outputPath?: string;
  sourcePatterns?: string[];
  sourceLanguage?: string | undefined;
  useKeyMap?: boolean;
};

type ExtractionResult = {
  outputPath: string;
  scannedFileCount: number;
  keyCount: number;
  keys: string[];
  mapUsedCount: number;
};

type KeyMapEntry = {
  text?: string;
  file?: string;
  nodeType?: string;
};

function isInvalidExtractedKey(key: string) {
  const value = String(key ?? '').trim();
  if (!value) return true;
  if (/\$\{[^}]*\}/.test(value)) return true;
  return false;
}

function setNestedValue(target: Record<string, unknown>, dottedKey: string, value: string) {
  if (dottedKey.includes('|')) {
    target[dottedKey] = value;
    return;
  }
  const parts = dottedKey.split('.').filter(Boolean);
  if (!parts.length) return;

  let current: Record<string, unknown> = target;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index];
    const existing = current[part];
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      current[part] = {};
    }
    current = current[part] as Record<string, unknown>;
  }

  const leaf = parts[parts.length - 1];
  current[leaf] = value;
}

function hasNestedValue(target: Record<string, unknown>, dottedKey: string) {
  if (dottedKey.includes('|')) {
    return dottedKey in target;
  }
  const parts = dottedKey.split('.').filter(Boolean);
  if (!parts.length) return false;

  let current: unknown = target;
  for (const part of parts) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return false;
    if (!(part in (current as Record<string, unknown>))) return false;
    current = (current as Record<string, unknown>)[part];
  }

  return true;
}

function pruneInvalidKeysInObject(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }

  const output: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (isInvalidExtractedKey(key)) {
      continue;
    }
    output[key] = pruneInvalidKeysInObject(child);
  }

  return output;
}


function shortenedDefaultValue(key: string) {
  if (key.includes('|')) {
    const parts = key.split('|');
    const contentPart = decodeURIComponent(String(parts[1] ?? '').trim());
    if (contentPart) return contentPart.slice(0, 8);
  }

  const lastSegment = (key.split('.').filter(Boolean).pop() ?? key)
    .replace(/[_-]+/g, ' ')
    .trim();
  const firstWord = lastSegment.split(/\s+/).filter(Boolean)[0] ?? '';
  return firstWord.slice(0, 8) || 'text';
}

function extractKeysFromText(content: string): string[] {
  const keys = new Set<string>();
  const tCallRegex = /(?:^|\W)(?:t|i18next\.t)\(\s*['"`]([^'"`]+)['"`]/g;
  const i18nKeyRegex = /i18nKey\s*=\s*['"]([^'"]+)['"]/g;

  for (const regex of [tCallRegex, i18nKeyRegex]) {
    let match: RegExpExecArray | null = regex.exec(content);
    while (match) {
      const key = String(match[1] ?? '').trim();
      if (key && !isInvalidExtractedKey(key)) keys.add(key);
      match = regex.exec(content);
    }
  }

  return Array.from(keys);
}

export async function extractI18nextResources(
  options: ExtractI18nextResourcesOptions,
): Promise<ExtractionResult> {
  const root = path.resolve(options.repoRoot);
  const config = await readCliConfig(root);
  let outputRelativePath = options.outputPath ?? config.localeOutputPath ?? DEFAULT_LOCALE_OUTPUT;
  if (options.sourceLanguage) {
    try {
      const lang = String(options.sourceLanguage || '').trim();
      if (lang) {
        outputRelativePath = outputRelativePath.replace(/([/\\])en([/\\])/, `$1${lang}$2`);
        outputRelativePath = outputRelativePath.replace(/(^|[\\/])en([\\/]|$)/, `$1${lang}$2`);
      }
    } catch (e) {}
  }
  const sourcePatterns = options.sourcePatterns ?? config.sourcePatterns;
  const keyMapPath = path.resolve(root, '.locin', 'key-map.json');
  const useKeyMap = Boolean(options.useKeyMap);

  const sourceFiles = await globby(sourcePatterns, {
    cwd: root,
    onlyFiles: true,
    gitignore: true,
    absolute: true,
    followSymbolicLinks: false,
  });

  const keySet = new Set<string>();
  const mapDefaults = new Map<string, string>();

  for (const sourceFile of sourceFiles) {
    const content = await readTextFile(sourceFile);
    for (const key of extractKeysFromText(content)) {
      keySet.add(key);
    }
  }

  let mapExists = false;
  if (useKeyMap) {
    try {
      const mapContent = await readTextFile(keyMapPath);
      const parsed = JSON.parse(mapContent) as Record<string, KeyMapEntry>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        mapExists = true;
        for (const [key, meta] of Object.entries(parsed)) {
          const normalizedKey = String(key ?? '').trim();
          if (!normalizedKey || isInvalidExtractedKey(normalizedKey)) continue;
          keySet.add(normalizedKey);
          const textValue = String(meta?.text ?? '').trim();
          if (textValue) mapDefaults.set(normalizedKey, textValue);
        }
      }
    } catch (e) {}
  }

  const orderedKeys = Array.from(keySet).sort((a, b) => a.localeCompare(b));
  const outputAbsolutePath = path.resolve(root, outputRelativePath);

  let dictionary: Record<string, unknown> = {};
  try {
    const existing = await readTextFile(outputAbsolutePath);
    const parsed = JSON.parse(existing);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      dictionary = pruneInvalidKeysInObject(parsed) as Record<string, unknown>;
    }
  } catch (e) {
    dictionary = {};
  }

  let addedCount = 0;
  const addedKeys: string[] = [];
  let mapUsedCount = 0;

  for (const key of orderedKeys) {
    if (hasNestedValue(dictionary, key)) continue;
    const mapDefault = mapDefaults.get(key);
    if (mapDefault) {
      setNestedValue(dictionary, key, mapDefault);
      mapUsedCount += 1;
    } else {
      setNestedValue(dictionary, key, shortenedDefaultValue(key));
    }
    addedCount += 1;
    addedKeys.push(key);
  }

  await writeTextFile(outputAbsolutePath, `${JSON.stringify(dictionary, null, 2)}\n`);

  if (useKeyMap && mapExists) {
    try {
      await fs.unlink(keyMapPath);
    } catch (e) {}
  }

  return {
    outputPath: outputAbsolutePath,
    scannedFileCount: sourceFiles.length,
    keyCount: addedCount,
    keys: addedKeys,
    mapUsedCount,
  };
}
