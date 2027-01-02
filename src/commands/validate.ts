import * as path from 'node:path';
import * as fs from 'node:fs';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { extractPlaceholders } from '../services/l10n/placeholders';
import { readCliConfig } from '../services/fs/config';
import { detectI18next } from '../services/detect/i18next';
import { resolveJsonLocaleSource, jsonLocaleFramework, jsonLocaleCode, jsonLocalePath, jsonSourceLanguage, isReactIntlMessageMap } from '../services/detect/jsonLocales';
import { resolveSourceFile } from '../services/i18next/sourceFiles';
import { isJsonMode, logHuman, logError, CommandFailure } from '../cli/output';
import { EXIT_VALIDATION } from '../cli/exitCodes';

/** "1 error", "2 errors". */
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ─── Types ───

type ValidationIssue = {
  type: 'missing_key' | 'invalid_file' | 'empty_value' | 'placeholder_mismatch' | 'html_mismatch' | 'untranslated' | 'length_anomaly';
  severity: 'error' | 'warning';
  language: string;
  key: string;
  message: string;
  sourceValue?: string;
  targetValue?: string;
};

type ValidationResult = {
  sourceLanguage: string;
  sourceKeyCount: number;
  languages: {
    code: string;
    keyCount: number;
    coverage: number;
    errors: number;
    warnings: number;
  }[];
  issues: ValidationIssue[];
  passed: boolean;
};

// ─── Helpers ───

/** Flatten nested JSON object into dot-separated keys */
function flattenJson(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      Object.assign(result, flattenJson(value as Record<string, unknown>, fullKey));
    } else {
      result[fullKey] = String(value ?? '');
    }
  }
  return result;
}

/** Named placeholders need only be present. Each unnumbered printf token consumes an argument. */
function placeholderCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const name of text.match(/\{\{(\w+)\}\}/g) ?? []) counts.set(name, 1);
  if (text.includes('%')) {
    for (const token of extractPlaceholders(text)) {
      if (token.kind !== 'printf' || /^%\d+\$/.test(token.text)) continue;
      counts.set(token.text, (counts.get(token.text) ?? 0) + 1);
    }
  }
  return counts;
}

/** Extract HTML-like tags from a string */
function extractHtmlTags(text: string): string[] {
  return (text.match(/<\/?[a-zA-Z][^>]*>/g) ?? []).sort();
}

/** Detect length anomalies (translation much longer/shorter than expected) */
function isLengthAnomaly(source: string, target: string): boolean {
  if (source.length < 5 || target.length < 5) return false;
  const ratio = target.length / source.length;
  // Translations can be 3x longer (e.g., German) but 5x is suspicious. 0.2x is extremely short.
  return ratio > 5 || ratio < 0.2;
}

function readJsonFile(filePath: string): Record<string, unknown> | null {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(content);
  } catch {
    return null;
  }
}

// ─── Core validation ───

function validateTranslations(
  sourceFlat: Record<string, string>,
  targetFlat: Record<string, string>,
  langCode: string,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const sourceKeys = Object.keys(sourceFlat);

  for (const key of sourceKeys) {
    const sourceValue = sourceFlat[key];

    // Missing key entirely
    if (!(key in targetFlat)) {
      issues.push({
        type: 'missing_key',
        severity: 'error',
        language: langCode,
        key,
        message: `Key "${key}" is missing in ${langCode}`,
        sourceValue,
      });
      continue;
    }

    const targetValue = targetFlat[key];

    // Empty translation
    if (!targetValue.trim()) {
      issues.push({
        type: 'empty_value',
        severity: 'error',
        language: langCode,
        key,
        message: `Key "${key}" has an empty translation in ${langCode}`,
        sourceValue,
        targetValue,
      });
      continue;
    }

    // Untranslated (value identical to source)
    if (targetValue === sourceValue && sourceValue.length > 3) {
      issues.push({
        type: 'untranslated',
        severity: 'warning',
        language: langCode,
        key,
        message: `Key "${key}" appears untranslated in ${langCode} (identical to source)`,
        sourceValue,
        targetValue,
      });
    }

    // Placeholder mismatch
    const sourcePlaceholders = placeholderCounts(sourceValue);
    const targetPlaceholders = placeholderCounts(targetValue);
    if (sourcePlaceholders.size > 0) {
      for (const [ph, required] of sourcePlaceholders) {
        if ((targetPlaceholders.get(ph) ?? 0) < required) {
          issues.push({
            type: 'placeholder_mismatch',
            severity: 'error',
            language: langCode,
            key,
            message: `Placeholder ${ph} from source is missing in ${langCode} translation`,
            sourceValue,
            targetValue,
          });
        }
      }
      // Extra placeholders in target that weren't in source
      for (const ph of targetPlaceholders.keys()) {
        if (!sourcePlaceholders.has(ph)) {
          issues.push({
            type: 'placeholder_mismatch',
            severity: 'warning',
            language: langCode,
            key,
            message: `Unexpected placeholder ${ph} in ${langCode} translation (not in source)`,
            sourceValue,
            targetValue,
          });
        }
      }
    }

    // HTML tag mismatch
    const sourceTags = extractHtmlTags(sourceValue);
    const targetTags = extractHtmlTags(targetValue);
    if (sourceTags.length > 0 && JSON.stringify(sourceTags) !== JSON.stringify(targetTags)) {
      issues.push({
        type: 'html_mismatch',
        severity: 'error',
        language: langCode,
        key,
        message: `HTML tags differ between source and ${langCode} translation for "${key}"`,
        sourceValue,
        targetValue,
      });
    }

    // Length anomaly
    if (isLengthAnomaly(sourceValue, targetValue)) {
      issues.push({
        type: 'length_anomaly',
        severity: 'warning',
        language: langCode,
        key,
        message: `Translation length is suspicious for "${key}" in ${langCode} (source: ${sourceValue.length} chars, target: ${targetValue.length} chars)`,
        sourceValue,
        targetValue,
      });
    }
  }

  return issues;
}

// ─── Command ───

export async function validateCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const root = path.resolve(repoRoot);
  const cliConfig = await readCliConfig(root);
  const json = isJsonMode();

  // Determine source locale path
  const detection = await detectI18next(root);
  const framework = jsonLocaleFramework(detection);
  const configuredSource = cliConfig?.sourceLanguage ?? 'en';
  const sourceLang = framework ? jsonSourceLanguage(args, configuredSource) : configuredSource;
  let localeOutputPath = cliConfig?.localeOutputPath;
  if (framework) {
    try {
      localeOutputPath = await resolveJsonLocaleSource(root, detection.foundLocaleFiles, sourceLang, localeOutputPath, framework);
    } catch (error) {
      return new CommandFailure(EXIT_VALIDATION, error instanceof Error ? error.message : String(error));
    }
  }
  if (!localeOutputPath) {
    logError(pc.red('No localeOutputPath configured. Run: locin init'));
    return new CommandFailure(EXIT_VALIDATION, 'No localeOutputPath configured');
  }

  // The default path names "en"; extract and upload use the source language's folder instead.
  if (!framework) localeOutputPath = await resolveSourceFile(root, localeOutputPath, sourceLang);
  const sourceFilePath = path.resolve(root, localeOutputPath);

  if (!fs.existsSync(sourceFilePath)) {
    logError(pc.red(`Source translation file not found: ${localeOutputPath}`));
    logError(pc.dim('Run: locin extract'));
    return new CommandFailure(EXIT_VALIDATION, `Source file not found: ${localeOutputPath}`);
  }

  const sourceJson = readJsonFile(sourceFilePath);
  if (!sourceJson) {
    logError(pc.red(`Failed to parse source translation file: ${localeOutputPath}`));
    return new CommandFailure(EXIT_VALIDATION, `Failed to parse: ${localeOutputPath}`);
  }

  const sourceFlat = flattenJson(sourceJson);
  const sourceKeyCount = Object.keys(sourceFlat).length;

  // Determine target languages
  let targetLanguages: string[] = [];
  const langArg = args.languages ?? args.l;
  if (typeof langArg === 'string') {
    targetLanguages = langArg.split(',').map(s => s.trim()).filter(Boolean);
  } else if (Array.isArray(cliConfig?.targetLanguages)) {
    // A one-run JSON locale source override can also be a saved target.
    targetLanguages = framework
      ? cliConfig.targetLanguages.filter((language) => language.toLowerCase() !== sourceLang.toLowerCase())
      : cliConfig.targetLanguages;
  }

  if (targetLanguages.length === 0 && framework) {
    targetLanguages = detection.foundLocaleFiles
      .filter((file) => path.dirname(file) === path.dirname(localeOutputPath) && file !== localeOutputPath)
      .map((file) => jsonLocaleCode(file)!);
  } else if (targetLanguages.length === 0) {
    // Auto-detect: look for sibling locale directories
    const localeDir = path.dirname(sourceFilePath);
    const parentDir = path.dirname(localeDir);
    const sourceLocaleFolder = path.basename(localeDir);
    try {
      const entries = fs.readdirSync(parentDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name !== sourceLocaleFolder) {
          targetLanguages.push(entry.name);
        }
      }
    } catch { /* ignore */ }
  }

  if (targetLanguages.length === 0) {
    logError(pc.red('No target languages found. Pass --languages tr,de,fr or configure targetLanguages in .locin-cli.json'));
    return new CommandFailure(EXIT_VALIDATION, 'No target languages found');
  }

  // Parse min-coverage threshold
  const minCoverage = typeof args['min-coverage'] === 'number' ? args['min-coverage'] :
                      typeof args['min-coverage'] === 'string' ? parseFloat(args['min-coverage']) : 100;

  if (!json) {
    logHuman('');
    logHuman(pc.bold('  Translation Validation'));
    logHuman(pc.dim(`  Source: ${sourceLang} (${sourceKeyCount} keys)`));
    logHuman(pc.dim(`  Target: ${targetLanguages.join(', ')}`));
    logHuman(pc.dim(`  Min coverage: ${minCoverage}%`));
    logHuman('');
  }

  // Resolve locale path pattern
  // e.g. locales/en/translation.json → locales/{lang}/translation.json
  const localeBasename = path.basename(sourceFilePath);
  const localeParentDir = path.dirname(path.dirname(sourceFilePath));

  const allIssues: ValidationIssue[] = [];
  const languageResults: ValidationResult['languages'] = [];

  for (const lang of targetLanguages) {
    const targetFilePath = framework
      ? path.resolve(root, jsonLocalePath(localeOutputPath, lang))
      : path.join(localeParentDir, lang, localeBasename);

    if (!fs.existsSync(targetFilePath)) {
      // Entire language file missing
      const missingIssues: ValidationIssue[] = Object.keys(sourceFlat).map(key => ({
        type: 'missing_key' as const,
        severity: 'error' as const,
        language: lang,
        key,
        message: `Translation file missing for ${lang}: ${path.relative(root, targetFilePath)}`,
        sourceValue: sourceFlat[key],
      }));
      allIssues.push(...missingIssues);
      languageResults.push({ code: lang, keyCount: 0, coverage: 0, errors: missingIssues.length, warnings: 0 });

      if (!json) {
        logHuman(`  ${pc.red('✗')} ${pc.bold(lang)} — file missing (${pc.red('0%')} coverage)`);
      }
      continue;
    }

    const targetJson = readJsonFile(targetFilePath);
    if (!targetJson || (framework === 'react-intl' && !isReactIntlMessageMap(targetJson))) {
      allIssues.push({
        type: 'invalid_file',
        severity: 'error',
        language: lang,
        key: '',
        message: framework === 'react-intl'
          ? `Translation file for ${lang} is not a flat react-intl JSON message map: ${path.relative(root, targetFilePath)}`
          : `Translation file for ${lang} is not valid JSON: ${path.relative(root, targetFilePath)}`,
      });
      languageResults.push({ code: lang, keyCount: 0, coverage: 0, errors: 1, warnings: 0 });
      if (!json) logHuman(`  ${pc.red('✗')} ${pc.bold(lang)} — failed to parse translation file`);
      continue;
    }

    const targetFlat = flattenJson(targetJson);
    const issues = validateTranslations(sourceFlat, targetFlat, lang);
    allIssues.push(...issues);

    const targetKeyCount = Object.keys(targetFlat).length;
    const missingCount = issues.filter(i => i.type === 'missing_key').length;
    const translatedCount = sourceKeyCount - missingCount;
    const coverage = sourceKeyCount > 0 ? Math.round((translatedCount / sourceKeyCount) * 100) : 100;
    const errorCount = issues.filter(i => i.severity === 'error').length;
    const warningCount = issues.filter(i => i.severity === 'warning').length;

    languageResults.push({ code: lang, keyCount: targetKeyCount, coverage, errors: errorCount, warnings: warningCount });

    if (!json) {
      const coverageColor = coverage >= minCoverage ? pc.green : coverage >= 80 ? pc.yellow : pc.red;
      const statusIcon = errorCount === 0 ? pc.green('✓') : pc.red('✗');
      const parts = [
        `  ${statusIcon} ${pc.bold(lang)} — ${coverageColor(`${coverage}%`)} coverage`,
        `(${targetKeyCount}/${sourceKeyCount} keys)`,
      ];
      if (errorCount > 0) parts.push(pc.red(count(errorCount, 'error')));
      if (warningCount > 0) parts.push(pc.yellow(count(warningCount, 'warning')));
      logHuman(parts.join('  '));
    }
  }

  const totalErrors = allIssues.filter(i => i.severity === 'error').length;
  const totalWarnings = allIssues.filter(i => i.severity === 'warning').length;
  const allAboveThreshold = languageResults.every(l => l.coverage >= minCoverage);
  const passed = totalErrors === 0 && allAboveThreshold;

  // Show top issues in human mode (deduplicated)
  if (!json && allIssues.length > 0) {
    // Deduplicate: group by unique message, show first of each type per language
    const seen = new Set<string>();
    const dedupedErrors: ValidationIssue[] = [];
    for (const issue of allIssues) {
      if (issue.severity !== 'error') continue;
      const dedup = `${issue.language}:${issue.type}`;
      // For missing file, only show once per language
      if (issue.type === 'missing_key' && issue.message.includes('file missing')) {
        if (seen.has(dedup)) continue;
        seen.add(dedup);
      }
      dedupedErrors.push(issue);
      if (dedupedErrors.length >= 10) break;
    }
    if (dedupedErrors.length > 0) {
      logHuman('');
      logHuman(pc.bold('  Top issues:'));
      for (const issue of dedupedErrors) {
        logHuman(`    ${pc.red('✗')} [${issue.language}] ${issue.message}`);
      }
      if (totalErrors > dedupedErrors.length) {
        logHuman(pc.dim(`    ... and ${count(totalErrors - dedupedErrors.length, 'more error')}`));
      }
    }
  }

  if (!json) {
    logHuman('');
    if (passed) {
      logHuman(pc.green(pc.bold('  ✓ Validation passed')));
    } else {
      logHuman(pc.red(pc.bold('  ✗ Validation failed')));
      if (totalErrors > 0) logHuman(pc.dim(`    ${count(totalErrors, 'error')}, ${count(totalWarnings, 'warning')}`));
      if (!allAboveThreshold) logHuman(pc.dim(`    Coverage below ${minCoverage}% threshold`));
    }
    logHuman('');
  }

  const result: ValidationResult = {
    sourceLanguage: sourceLang,
    sourceKeyCount,
    languages: languageResults,
    issues: allIssues,
    passed,
  };

  if (passed) return result;
  const reasons = [
    totalErrors > 0 ? count(totalErrors, 'error') : '',
    allAboveThreshold ? '' : `coverage below ${minCoverage}%`,
  ].filter(Boolean);
  return new CommandFailure(EXIT_VALIDATION, `Validation failed: ${reasons.join(', ')}`, result);
}
