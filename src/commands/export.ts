import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { withAuthenticatedApiClient } from '../services/api/session';
import { DeviceAuthorizationError } from '../services/api/auth';
import { toErrorMessage } from '../utils/errors';
import { fetchProjectById, exportProjectAndSync } from '../services/api/projects';
import { select, multiselect, isCancel, cancel } from '@clack/prompts';
import { readCliConfig, writeCliConfig } from '../services/fs/config';
import { isJsonMode, logHuman, logError, CommandFailure } from '../cli/output';
import { EXIT_AUTH_FAILURE, EXIT_VALIDATION } from '../cli/exitCodes';
import { TARGET_LANGUAGES } from '../config/languages';
import { updateI18nConfig } from '../services/i18next/setup';
import { detectI18next } from '../services/detect/i18next';
import { checkReactIntlTargets, jsonLocaleFramework, resolveJsonLocaleSource } from '../services/detect/jsonLocales';

function getStringArg(args: ParsedArgs, ...names: string[]): string | undefined {
  for (const name of names) {
    const val = args[name];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

function getListArg(args: ParsedArgs, ...names: string[]): string[] | undefined {
  for (const name of names) {
    const val = args[name];
    if (typeof val === 'string' && val.trim()) {
      return val.split(',').map((s) => s.trim()).filter(Boolean);
    }
    if (Array.isArray(val)) {
      return val.map((s) => String(s).trim()).filter(Boolean);
    }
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

export function requestedExportLanguages(args: ParsedArgs): string[] | undefined {
  const explicit = getListArg(args, 'languages', 'lang', 'l', 'locale');
  if (explicit) return explicit;
  const env = (process.env.LOCIN_LANGUAGES ?? '').trim();
  return env ? env.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
}

export async function exportCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  try {
    const baseUrl = getStringArg(args, 'api-base-url');
    const token = getStringArg(args, 'token');
    const isTTY = process.stdin.isTTY && !isJsonMode();

    const detection = await detectI18next(repoRoot);
    if (jsonLocaleFramework(detection) === 'react-intl') {
      // Reject unsupported local sources before authenticating or fetching the project.
      const cfg = await readCliConfig(repoRoot);
      const source = await resolveJsonLocaleSource(repoRoot, detection.foundLocaleFiles,
        getStringArg(args, 'source', 'source-language') ?? cfg.sourceLanguage, cfg.localeOutputPath, 'react-intl');
      const languages = requestedExportLanguages(args) ?? [];
      await checkReactIntlTargets(repoRoot, source, languages);
    }

    const result = await withAuthenticatedApiClient(
      {
        baseUrl,
        token,
        interactive: isTTY,
        onInfo: (message) => logHuman(pc.dim(message)),
      },
      async (client) => {
        const cfg = await readCliConfig(repoRoot);

        const projectId = getNumberArg(args, 'project-id', 'project')
          ?? cfg.projectId
          ?? (process.env.LOCIN_PROJECT_ID ? Number(process.env.LOCIN_PROJECT_ID) : undefined);

        if (!projectId) {
          logError(pc.red('No project specified. Use --project-id <id> or set LOCIN_PROJECT_ID.'));
          process.exit(EXIT_VALIDATION);
        }

        const project = await fetchProjectById(client, Number(projectId));
        const projectFiles = Array.isArray(project.files)
          ? project.files.filter((f) => typeof f === 'string' && f.trim().length > 0)
          : [];

        let fileNames = getListArg(args, 'files', 'file');
        if (!fileNames && isTTY) {
          const scope = await select({
            message: 'Export whole project or specific files?',
            options: [
              { value: 'all', label: 'Whole project' },
              { value: 'files', label: 'Specific files' },
            ],
            initialValue: 'all',
          });
          if (isCancel(scope)) { cancel('Operation cancelled.'); process.exit(0); }

          if (scope === 'files') {
            if (projectFiles.length === 0) throw new Error('This project has no files to select.');
            const pickedFiles = await multiselect({
              message: 'Select files to export',
              options: projectFiles.map((f) => ({ value: f, label: f })),
              required: true,
            });
            if (isCancel(pickedFiles)) { cancel('Operation cancelled.'); process.exit(0); }
            fileNames = (pickedFiles as string[]).map((v) => String(v));
            if (fileNames.length === 0) throw new Error('No files selected for export.');
          }
        }

        let languages = requestedExportLanguages(args);

        if (!languages && isTTY) {
          const pickedLanguages = await multiselect({
            message: 'Select languages to export',
            options: TARGET_LANGUAGES.map((code): { value: string; label: string } => ({ value: code, label: code })),
            required: true,
          });
          if (isCancel(pickedLanguages)) { cancel('Operation cancelled.'); process.exit(0); }
          languages = (pickedLanguages as string[]).map((code) => String(code).trim()).filter(Boolean);
        }

        if (!languages || languages.length === 0) {
          logError(pc.red('No languages specified. Use --languages en,fr,de (or --locale en) or set LOCIN_LANGUAGES.'));
          process.exit(EXIT_VALIDATION);
        }

        return exportProjectAndSync(repoRoot, client, Number(projectId), {
          format: 'json',
          sourceLanguage: getStringArg(args, 'source', 'source-language'),
          languages,
          fileNames,
        });
      },
    );

    logHuman(pc.green(`Exported and wrote ${result.writtenFiles.length} files.`));
    await updateI18nConfig(repoRoot);
    return { writtenFiles: result.writtenFiles };
  } catch (error) {
    if (error instanceof DeviceAuthorizationError) {
      const message = error.code === 'auth_failed' && error.message ? error.message : 'Authentication failed. Run: locin auth login';
      logError(pc.red(message));
      // One result on stdout for --json/--ci. Otherwise stop here, so `flow` does not ask for a login at every step.
      if (isJsonMode()) return new CommandFailure(EXIT_AUTH_FAILURE, message);
      process.exit(EXIT_AUTH_FAILURE);
    }
    logError(pc.red(`Export failed: ${toErrorMessage(error)}`));
    throw error;
  }
}

export default exportCommand;
