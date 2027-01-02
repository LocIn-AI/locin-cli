import * as path from 'node:path';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { detectI18next } from '../services/detect/i18next';
import { resolveJsonLocaleSource, jsonLocaleFramework } from '../services/detect/jsonLocales';
import { configuredSourceFile, legacySourceConflict, selectSourceFiles } from '../services/i18next/sourceFiles';
import { withAuthenticatedApiClient } from '../services/api/session';
import { DeviceAuthorizationError } from '../services/api/auth';
import { toErrorMessage } from '../utils/errors';
import { uploadProjectStringsFromFiles } from '../services/api/projects';
import { isCancel, cancel, text } from '@clack/prompts';
import { readCliConfig, writeCliConfig } from '../services/fs/config';
import { DEFAULT_SOURCE_LANGUAGE } from '../config/paths';
import { isJsonMode, logHuman, logError, CommandFailure } from '../cli/output';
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
    const framework = jsonLocaleFramework(detection);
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

    let localeFiles: string[];
    let skippedFiles: string[] = [];
    if (framework) {
      // A locale-named JSON file represents one language, not an i18next namespace.
      // Upload the source file only; importing targets as source would corrupt the translation set.
      localeFiles = [await resolveJsonLocaleSource(root, detection.foundLocaleFiles, sourceLanguage, cfg.localeOutputPath, framework)];
      skippedFiles = detection.foundLocaleFiles.filter((file) => !localeFiles.includes(file));
    } else {
      const configured = await configuredSourceFile(root, cfg.localeOutputPath, sourceLanguage);
      if (detection.foundLocaleFiles.length === 0 && !configured) {
        logHuman(pc.yellow('No translation files found to upload. Run extract first.'));
        return { uploadedFiles: 0 };
      }

      const conflict = await legacySourceConflict(root, cfg.localeOutputPath, sourceLanguage);
      if (conflict) {
        logError(pc.red(conflict));
        return new CommandFailure(EXIT_VALIDATION, conflict);
      }

      const selection = selectSourceFiles(detection.foundLocaleFiles, sourceLanguage, configured, cfg.targetLanguages);
      if (!selection.ok) {
        logError(pc.red(selection.message));
        return new CommandFailure(EXIT_VALIDATION, selection.message);
      }
      localeFiles = selection.files;
      skippedFiles = selection.skipped;
      logHuman(pc.green(`Detected ${localeFiles.length} source translation files (${sourceLanguage}).`));
      if (skippedFiles.length > 0) {
        logHuman(pc.dim(`Skipped ${skippedFiles.length} other locale files: ${skippedFiles.join(', ')}`));
      }
    }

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
    return { ...result, skippedFiles };
  } catch (error) {
    if (error instanceof DeviceAuthorizationError) {
      const message = error.code === 'auth_failed' && error.message ? error.message : 'Authentication failed. Run: locin auth login';
      logError(pc.red(message));
      // One result on stdout for --json/--ci. Otherwise stop here, so `flow` does not ask for a login at every step.
      if (isJsonMode()) return new CommandFailure(EXIT_AUTH_FAILURE, message);
      process.exit(EXIT_AUTH_FAILURE);
    }
    logError(pc.red(`Upload failed: ${toErrorMessage(error)}`));
    throw error;
  }
}
