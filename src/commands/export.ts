import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { withAuthenticatedApiClient } from '../services/api/session';
import { DeviceAuthorizationError } from '../services/api/auth';
import { toErrorMessage } from '../utils/errors';
import { fetchProjectById, fetchProjects, exportProjectAndSync } from '../services/api/projects';
import { select, multiselect, isCancel, cancel } from '@clack/prompts';
import { readCliConfig, writeCliConfig } from '../services/fs/config';

const TARGET_LANGUAGES = ["en", "es", "fr", "de", "it", "pt", "ja", "ko", "zh", "ar", "ru", "nl"];

export async function exportCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  try {
    const baseUrl = typeof args['api-base-url'] === 'string' ? String(args['api-base-url']) : undefined;
    const token = typeof args.token === 'string' ? String(args.token) : undefined;

    const result = await withAuthenticatedApiClient(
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

          const picked = await select({
            message: 'Select a project to export strings from',
            options: projects.map((p) => ({ value: String(p.id), label: `${p.name} (id: ${p.id}, string count: ${p._count?.strings ?? 0})` })),
          });
          if (isCancel(picked)) {
            cancel('Operation cancelled.');
            process.exit(0);
          }
          projectId = Number(picked);
          cfg.projectId = projectId;
          await writeCliConfig(repoRoot, cfg);
        }

        const project = await fetchProjectById(client, Number(projectId));
        const projectFiles = Array.isArray(project.files)
          ? project.files.filter((f) => typeof f === 'string' && f.trim().length > 0)
          : [];

        const scope = await select({
          message: 'Export whole project or specific files?',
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
            message: 'Select files to export',
            options: projectFiles.map((f) => ({ value: f, label: f })),
            required: true,
          });
          if (isCancel(pickedFiles)) {
            cancel('Operation cancelled.');
            process.exit(0);
          }

          fileNames = (pickedFiles as string[]).map((v) => String(v));
          if (fileNames.length === 0) {
            throw new Error('No files selected for export.');
          }
        }

        const pickedLanguages = await multiselect({
          message: 'Select languages to export',
          options: TARGET_LANGUAGES.map((code) => ({ value: code, label: code })),
          required: true,
        });
        if (isCancel(pickedLanguages)) {
          cancel('Operation cancelled.');
          process.exit(0);
        }

        const languages = (pickedLanguages as string[]).map((code) => String(code).trim()).filter(Boolean);
        if (languages.length === 0) {
          throw new Error('No languages selected for export.');
        }

        return exportProjectAndSync(repoRoot, client, Number(projectId), {
          format: 'json',
          languages,
          fileNames,
        });
      },
    );

    // eslint-disable-next-line no-console
    console.log(pc.green(`Exported and wrote ${result.writtenFiles.length} files.`));
  } catch (error) {
    if (error instanceof DeviceAuthorizationError) {
      // eslint-disable-next-line no-console
      console.error(pc.red('Authentication failed. Please run authentication again and retry.'));
      return;
    }
    // eslint-disable-next-line no-console
    console.error(pc.red(`Export failed: ${toErrorMessage(error)}`));
  }
}

export default exportCommand;
