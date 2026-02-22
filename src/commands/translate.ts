import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { withAuthenticatedApiClient } from '../services/api/session';
import { DeviceAuthorizationError } from '../services/api/auth';
import { toErrorMessage } from '../utils/errors';
import { fetchProjectById, fetchProjects, translateProjectBatch } from '../services/api/projects';
import { select, multiselect, isCancel, cancel } from '@clack/prompts';
import { readCliConfig, writeCliConfig } from '../services/fs/config';

const TARGET_LANGUAGES = ["en", "es", "fr", "de", "it", "pt", "ja", "ko", "zh", "ar", "ru", "nl"];

export async function translateCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  try {
    const baseUrl = typeof args['api-base-url'] === 'string' ? String(args['api-base-url']) : undefined;
    const token = typeof args.token === 'string' ? String(args.token) : undefined;

    await withAuthenticatedApiClient(
      {
        baseUrl,
        token,
        interactive: process.stdin.isTTY,
        onInfo: (message) => {
          // eslint-disable-next-line no-console
          console.log(pc.dim(message));
        },
      },
      async (client) => {
        const cfg = await readCliConfig(repoRoot);
        let projectId = cfg.projectId ?? undefined;

        if (!projectId) {
          const projects = await fetchProjects(client);
          if (projects.length === 0) {
            throw new Error('No projects available in the API.');
          }

          const pickedProject = await select({
            message: 'Select a project to translate',
            options: projects.map((p) => ({ value: String(p.id), label: `${p.name} (id: ${p.id}, string count: ${p._count?.strings ?? 0})` })),
          });
          if (isCancel(pickedProject)) {
            cancel('Operation cancelled.');
            process.exit(0);
          }

          projectId = Number(pickedProject);
          cfg.projectId = projectId;
          await writeCliConfig(repoRoot, cfg);
        }

        const project = await fetchProjectById(client, Number(projectId));
        const projectFiles = Array.isArray(project.files) ? project.files.filter((f) => typeof f === 'string' && f.trim().length > 0) : [];

        const scope = await select({
          message: 'Translate whole project or specific files?',
          options: [
            { value: 'all', label: 'Whole project' },
            { value: 'files', label: 'Specific files' },
          ],
          initialValue: 'all',
        });
        if (isCancel(scope)) {
          cancel('Operation cancelled.');
          process.exit(0);
        }

        let fileNames: string[] | undefined;
        if (scope === 'files') {
          if (projectFiles.length === 0) {
            throw new Error('This project has no files to select.');
          }

          const pickedFiles = await multiselect({
            message: 'Select files to translate',
            options: projectFiles.map((f) => ({ value: f, label: f })),
            required: true,
          });
          if (isCancel(pickedFiles)) {
            cancel('Operation cancelled.');
            process.exit(0);
          }

          fileNames = (pickedFiles as string[]).map((v) => String(v));
          if (fileNames.length === 0) {
            throw new Error('No files selected for translation.');
          }
        }

        const configuredTargets = Array.isArray(cfg.targetLanguages) ? cfg.targetLanguages : [];
        const initialTargets = configuredTargets.filter((lang) => TARGET_LANGUAGES.includes(lang as (typeof TARGET_LANGUAGES)[number]));

        const pickedLanguages = await multiselect({
          message: 'Select target languages',
          options: TARGET_LANGUAGES.map((code) => ({ value: code, label: code })),
          required: true,
          initialValues: initialTargets,
        });

        if (isCancel(pickedLanguages)) {
          cancel('Operation cancelled.');
          process.exit(0);
        }

        const languages = (pickedLanguages as string[]).map((code) => String(code).trim()).filter(Boolean);
        if (languages.length === 0) {
          throw new Error('No target languages selected.');
        }

        cfg.targetLanguages = languages;
        await writeCliConfig(repoRoot, cfg);

        await translateProjectBatch(client, Number(projectId), {
          languages,
          fileNames,
        });

        // eslint-disable-next-line no-console
        console.log(pc.green(`Translation started for project ${projectId}.`));
      },
    );
  } catch (error) {
    if (error instanceof DeviceAuthorizationError) {
      // eslint-disable-next-line no-console
      console.error(pc.red('Authentication failed. Please run authentication again and retry.'));
      return;
    }

    // eslint-disable-next-line no-console
    console.error(pc.red(`Translate failed: ${toErrorMessage(error)}`));
  }
}

export default translateCommand;
