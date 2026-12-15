import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { withAuthenticatedApiClient } from '../services/api/session';
import { DeviceAuthorizationError } from '../services/api/auth';
import { toErrorMessage } from '../utils/errors';
import { fetchProjectById, translateProjectBatch } from '../services/api/projects';
import { pollJobUntilDone } from '../services/api/jobs';
import { select, multiselect, isCancel, cancel } from '@clack/prompts';
import { readCliConfig, writeCliConfig } from '../services/fs/config';
import { isJsonMode, logHuman, logError, CommandFailure } from '../cli/output';
import { EXIT_AUTH_FAILURE, EXIT_ERROR, EXIT_VALIDATION } from '../cli/exitCodes';
import { TARGET_LANGUAGES } from '../config/languages';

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

export async function translateCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  try {
    const baseUrl = getStringArg(args, 'api-base-url');
    const token = getStringArg(args, 'token');
    const isTTY = process.stdin.isTTY && !isJsonMode();

    return await withAuthenticatedApiClient(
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
          return new CommandFailure(EXIT_VALIDATION, 'No project specified. Use --project-id <id> or set LOCIN_PROJECT_ID.');
        }

        const project = await fetchProjectById(client, Number(projectId));
        const projectFiles = Array.isArray(project.files) ? project.files.filter((f) => typeof f === 'string' && f.trim().length > 0) : [];

        let fileNames = getListArg(args, 'files', 'file');
        if (!fileNames && isTTY) {
          const scope = await select({
            message: 'Translate whole project or specific files?',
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
              message: 'Select files to translate',
              options: projectFiles.map((f) => ({ value: f, label: f })),
              required: true,
            });
            if (isCancel(pickedFiles)) { cancel('Operation cancelled.'); process.exit(0); }
            fileNames = (pickedFiles as string[]).map((v) => String(v));
            if (fileNames.length === 0) throw new Error('No files selected for translation.');
          }
        }

        let languages = getListArg(args, 'languages', 'lang', 'l');
        if (!languages) {
          const envLangs = (process.env.LOCIN_LANGUAGES ?? '').trim();
          if (envLangs) languages = envLangs.split(',').map((s) => s.trim()).filter(Boolean);
        }

        if (!languages && isTTY) {
          const configuredTargets = Array.isArray(cfg.targetLanguages) ? cfg.targetLanguages : [];
          const initialTargets = configuredTargets.filter((lang) => TARGET_LANGUAGES.includes(lang as (typeof TARGET_LANGUAGES)[number]));

          const pickedLanguages = await multiselect({
            message: 'Select target languages',
            options: TARGET_LANGUAGES.map((code): { value: string; label: string } => ({ value: code, label: code })),
            required: true,
            initialValues: initialTargets,
          });
          if (isCancel(pickedLanguages)) { cancel('Operation cancelled.'); process.exit(0); }
          languages = (pickedLanguages as string[]).map((code) => String(code).trim()).filter(Boolean);
        }

        if (!languages || languages.length === 0) {
          logError(pc.red('No target languages specified. Use --languages en,fr,de or set LOCIN_LANGUAGES.'));
          return new CommandFailure(EXIT_VALIDATION, 'No target languages specified. Use --languages en,fr,de or set LOCIN_LANGUAGES.');
        }

        cfg.targetLanguages = languages;
        await writeCliConfig(repoRoot, cfg);

        const response = await translateProjectBatch(client, Number(projectId), { languages, fileNames });
        logHuman(pc.green(`Translation started for project ${projectId}.`));

        const wait = Boolean(args.wait) || Boolean(args.w);
        if (wait) {
          const jobId = extractJobId(response);
          if (!jobId) {
            logHuman(pc.yellow('--wait specified but no job ID returned from API. Translation may be inline.'));
            return { projectId, languages, fileNames, status: 'started', response };
          }

          const timeoutMs = getNumberArg(args, 'timeout') ? getNumberArg(args, 'timeout')! * 1000 : 0;
          logHuman(pc.dim(`Waiting for job ${jobId}...`));

          const job = await pollJobUntilDone(client, jobId, {
            timeoutMs,
            onProgress: (j) => logHuman(pc.dim(`  status: ${j.status}`)),
          });

          if (job.status === 'failed') {
            logError(pc.red(`Translation job failed: ${JSON.stringify(job)}`));
            return new CommandFailure(EXIT_ERROR, `Translation job ${jobId} failed`, { projectId, languages, fileNames, status: 'failed', job });
          }

          logHuman(pc.green(`Translation completed for project ${projectId}.`));
          return { projectId, languages, fileNames, status: 'completed', job };
        }

        return { projectId, languages, fileNames, status: 'started', response };
      },
    );
  } catch (error) {
    if (error instanceof DeviceAuthorizationError) {
      const message = error.code === 'auth_failed' && error.message ? error.message : 'Authentication failed. Run: locin auth login';
      logError(pc.red(message));
      return new CommandFailure(EXIT_AUTH_FAILURE, message);
    }
    logError(pc.red(`Translate failed: ${toErrorMessage(error)}`));
    throw error;
  }
}

function extractJobId(response: Record<string, unknown>): string | undefined {
  if (typeof response.jobId === 'string') return response.jobId;
  if (typeof response.id === 'string') return response.id;
  if (Array.isArray(response.jobs) && response.jobs.length > 0) {
    const first = response.jobs[0] as Record<string, unknown>;
    if (typeof first?.id === 'string') return first.id;
    if (typeof first?.jobId === 'string') return first.jobId;
  }
  return undefined;
}

export default translateCommand;
