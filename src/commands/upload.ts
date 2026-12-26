import * as path from 'node:path';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { detectI18next } from '../services/detect/i18next';
import { resolveVueLocaleSource, usesVueI18n } from '../services/detect/vueI18n';
import { withAuthenticatedApiClient } from '../services/api/session';
import { DeviceAuthorizationError } from '../services/api/auth';
import { toErrorMessage } from '../utils/errors';
import { uploadProjectStringsFromFiles } from '../services/api/projects';
import { isCancel, cancel, text } from '@clack/prompts';
import { readCliConfig, writeCliConfig } from '../services/fs/config';
import { DEFAULT_SOURCE_LANGUAGE } from '../config/paths';
import { isJsonMode, logHuman, logError } from '../cli/output';
import { EXIT_AUTH_FAILURE, EXIT_VALIDATION } from '../cli/exitCodes';

function getStringArg(args: ParsedArgs, ...names: string[]): string | undefined {
  for (const name of names) {
    const val = args[name];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

function getNumberArg(args: ParsedArgs, ...names: string[]): number | undefined {
  for (const name of names) {
    const val = args[name];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && /^\d+$/.test(val.trim())) return Number(val.trim());
  }
  return undefined;
}

export async function uploadCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const root = path.resolve(repoRoot);
  try {
    const detection = await detectI18next(root);
    let localeFiles = detection.foundLocaleFiles;
    const vue = usesVueI18n(detection);

    if (!vue && localeFiles.length === 0) {
      logHuman(pc.yellow('No translation files found to upload. Run extract first.'));
      return { uploadedFiles: 0 };
    }


    const baseUrl = getStringArg(args, 'api-base-url');
    const token = getStringArg(args, 'token');
    const isTTY = process.stdin.isTTY && !isJsonMode();
    const cfg = await readCliConfig(root);

    let sourceLanguage = getStringArg(args, 'source', 'source-language') ?? '';
    if (!sourceLanguage) {
      sourceLanguage = String(cfg.sourceLanguage || '').trim();
    }
    if (!sourceLanguage) {
      const envSource = (process.env.LOCIN_SOURCE_LANGUAGE ?? '').trim();
      if (envSource) sourceLanguage = envSource;
    }

    if (!sourceLanguage) {
      if (isTTY) {
        const input = await text({
          message: 'Source language',
          placeholder: DEFAULT_SOURCE_LANGUAGE,
          defaultValue: String(cfg.sourceLanguage || DEFAULT_SOURCE_LANGUAGE),
        });
        if (isCancel(input)) { cancel('Operation cancelled.'); process.exit(0); }
        sourceLanguage = String(input ?? DEFAULT_SOURCE_LANGUAGE).trim() || DEFAULT_SOURCE_LANGUAGE;
      } else {
        sourceLanguage = DEFAULT_SOURCE_LANGUAGE;
      }
    }

    if (vue) {
      // A locale-named JSON file represents one language, not an i18next namespace.
      // Upload the source file only; importing targets as source would corrupt the translation set.
      localeFiles = [resolveVueLocaleSource(localeFiles, sourceLanguage, cfg.localeOutputPath)];
    }
    logHuman(pc.green(`Detected ${localeFiles.length} translation files.`));

    if (sourceLanguage !== cfg.sourceLanguage) {
      cfg.sourceLanguage = sourceLanguage;
      await writeCliConfig(root, cfg);
    }

    const result = await withAuthenticatedApiClient(
      {
        baseUrl,
        token,
        interactive: isTTY,
        onInfo: (message) => logHuman(pc.dim(message)),
      },
      async (client) => {
        const projectId = getNumberArg(args, 'project-id', 'project')
          ?? cfg.projectId
          ?? (process.env.LOCIN_PROJECT_ID ? Number(process.env.LOCIN_PROJECT_ID) : undefined);

        if (!projectId) {
          logError(pc.red('No project specified. Use --project-id <id> or set LOCIN_PROJECT_ID.'));
          process.exit(EXIT_VALIDATION);
        }

        return uploadProjectStringsFromFiles(root, client, Number(projectId), localeFiles, sourceLanguage);
      },
    );

    logHuman(pc.green(`Uploaded ${result.uploadedFiles} files.`));
    return result;
  } catch (error) {
    if (error instanceof DeviceAuthorizationError) {
      logError(pc.red('Authentication failed. Run: locin auth login'));
      process.exit(EXIT_AUTH_FAILURE);
    }
    logError(pc.red(`Upload failed: ${toErrorMessage(error)}`));
    throw error;
  }
}
