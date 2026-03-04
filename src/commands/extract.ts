import * as path from 'node:path';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { DEFAULT_SOURCE_LANGUAGE } from '../config/paths';
import { detectI18next } from '../services/detect/i18next';
import { readCliConfig, writeCliConfig } from '../services/fs/config';
import { extractI18nextResources } from '../services/i18next/parser';
import { fileExists } from '../services/fs/workspace';
import { toErrorMessage } from '../utils/errors';
import { text, isCancel, confirm } from '@clack/prompts';

export async function extractCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const root = path.resolve(repoRoot);
  const i18next = await detectI18next(root);

  const hasSomeI18nSignals =
    i18next.hasI18nextDependency ||
    i18next.hasReactI18nextDependency ||
    i18next.foundInitFiles.length > 0;

  if (!hasSomeI18nSignals) {
    // eslint-disable-next-line no-console
    console.error(pc.red('No obvious i18next setup found; refusing to run i18next-parser extraction.'));
    // eslint-disable-next-line no-console
    console.error(pc.dim('Run: locin-cli analyze (readiness scan)'));
    return;
  }

  try {
    const cliConfig = await readCliConfig(root);
    const outputPath = typeof args.out === 'string' ? String(args.out) : undefined;
    const keyMapPath = path.resolve(root, '.locin', 'key-map.json');
    const hasKeyMap = await fileExists(keyMapPath);
    let useKeyMap = false;
    if (typeof args.map === 'boolean') {
      useKeyMap = Boolean(args.map) && hasKeyMap;
    } else if (hasKeyMap) {
      if (!process.stdin.isTTY) {
        useKeyMap = false;
      } else {
        const useMapAnswer = await confirm({
          message: 'Found .locin/key-map.json. Use it for extraction values?',
          initialValue: true,
        });
        useKeyMap = !isCancel(useMapAnswer) && Boolean(useMapAnswer);
      }
    }

    let sourceLang =
      typeof args.source === 'string' && String(args.source).trim().length > 0
        ? String(args.source).trim()
        : String(cliConfig.sourceLanguage || '').trim() || undefined;
    if (!sourceLang) {
      if (!process.stdin.isTTY) {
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
    // eslint-disable-next-line no-console
    console.log(pc.green('Extraction complete'));
    // eslint-disable-next-line no-console
    console.log(`- scanned files: ${result.scannedFileCount}`);
    // eslint-disable-next-line no-console
    console.log(`- extracted keys: ${result.keyCount}`);
    // eslint-disable-next-line no-console
    console.log(`- key-map defaults applied: ${result.mapUsedCount}`);
    // eslint-disable-next-line no-console
    console.log(`- output: ${result.outputPath}`);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(pc.red(`Extraction failed: ${toErrorMessage(err)}`));
  }
}
