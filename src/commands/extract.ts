import * as path from 'node:path';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { DEFAULT_SOURCE_LANGUAGE } from '../config/paths';
import { detectI18next } from '../services/detect/i18next';
import { usesVueI18n } from '../services/detect/vueI18n';
import { EXIT_VALIDATION } from '../cli/exitCodes';
import { readCliConfig, writeCliConfig } from '../services/fs/config';
import { extractI18nextResources } from '../services/i18next/parser';
import { legacySourceConflict } from '../services/i18next/sourceFiles';
import { updateI18nConfig } from '../services/i18next/setup';
import { fileExists } from '../services/fs/workspace';
import { toErrorMessage } from '../utils/errors';
import { text, isCancel } from '@clack/prompts';
import { isJsonMode, logHuman, logError, CommandFailure } from '../cli/output';

export async function extractCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const root = path.resolve(repoRoot);
  const i18next = await detectI18next(root);

  if (usesVueI18n(i18next)) {
    return new CommandFailure(EXIT_VALIDATION, 'Extraction is not supported for vue-i18n; use upload with existing JSON locale files.');
  }

  const hasSomeI18nSignals =
    i18next.hasI18nextDependency ||
    i18next.hasReactI18nextDependency ||
    i18next.foundInitFiles.length > 0;

  if (!hasSomeI18nSignals) {
    logError(pc.red('No obvious i18next setup found; refusing to run i18next-parser extraction.'));
    logError(pc.dim('Run: locin analyze (readiness scan)'));
    return;
  }

  try {
    const cliConfig = await readCliConfig(root);
    const outputPath = typeof args.out === 'string' ? String(args.out) : undefined;
    const keyMapPath = path.resolve(root, '.locin', 'key-map.json');
    const hasKeyMap = await fileExists(keyMapPath);
    let useKeyMap: boolean;
    if (typeof args.map === 'boolean') {
      useKeyMap = Boolean(args.map) && hasKeyMap;
    } else {
      useKeyMap = hasKeyMap;
    }

    let sourceLang =
      typeof args.source === 'string' && String(args.source).trim().length > 0
        ? String(args.source).trim()
        : String(cliConfig.sourceLanguage || '').trim() || undefined;
    if (!sourceLang) {
      if (!process.stdin.isTTY || isJsonMode()) {
        sourceLang = DEFAULT_SOURCE_LANGUAGE;
      } else {
        try {
          const answer = await text({
            message: 'Source language (e.g. en):',
            initialValue: String(cliConfig.sourceLanguage || DEFAULT_SOURCE_LANGUAGE),
          });
          if (!isCancel(answer)) {
            sourceLang = String(answer ?? DEFAULT_SOURCE_LANGUAGE).trim() || DEFAULT_SOURCE_LANGUAGE;
          } else {
            sourceLang = String(cliConfig.sourceLanguage || DEFAULT_SOURCE_LANGUAGE);
          }
        } catch (e) {
          sourceLang = String(cliConfig.sourceLanguage || DEFAULT_SOURCE_LANGUAGE);
        }
      }
    }

    // Without this, keys whose text is still in the "en" folder would get generated placeholders.
    const conflict = await legacySourceConflict(root, outputPath ?? cliConfig.localeOutputPath, sourceLang);
    if (conflict) {
      logError(pc.red(conflict));
      return new CommandFailure(EXIT_VALIDATION, conflict);
    }

    if (sourceLang && sourceLang !== cliConfig.sourceLanguage) {
      await writeCliConfig(root, {
        ...cliConfig,
        sourceLanguage: sourceLang,
      });
    }

    const result = await extractI18nextResources({
      repoRoot: root,
      outputPath,
      sourceLanguage: sourceLang,
      useKeyMap,
    });
    logHuman(pc.green('Extraction complete'));
    logHuman(`- scanned files: ${result.scannedFileCount}`);
    logHuman(`- detected keys in source: ${result.detectedKeyCount}`);
    logHuman(`- total candidate keys (with key-map): ${result.totalCandidateKeyCount}`);
    logHuman(`- newly added keys: ${result.keyCount}`);
    logHuman(`- key-map defaults applied: ${result.mapUsedCount}`);
    logHuman(`- output: ${result.outputPath}`);
    await updateI18nConfig(root);
    return result;
  } catch (err) {
    logError(pc.red(`Extraction failed: ${toErrorMessage(err)}`));
  }
}
