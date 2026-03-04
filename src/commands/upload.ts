import * as path from 'node:path';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { detectI18next } from '../services/detect/i18next';
import { withAuthenticatedApiClient } from '../services/api/session';
import { DeviceAuthorizationError } from '../services/api/auth';
import { toErrorMessage } from '../utils/errors';
import { fetchProjects, uploadProjectStringsFromFiles } from '../services/api/projects';
import { select, isCancel, cancel, text } from '@clack/prompts';
import { readCliConfig, writeCliConfig } from '../services/fs/config';
import { DEFAULT_SOURCE_LANGUAGE } from '../config/paths';

export async function uploadCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const root = path.resolve(repoRoot);
  try {
    const detection = await detectI18next(root);
    const localeFiles = detection.foundLocaleFiles;

    if (localeFiles.length === 0) {
      // eslint-disable-next-line no-console
      console.log(pc.yellow('No translation files found to upload. Run extract first.'));
      return;
    }

    // eslint-disable-next-line no-console
    console.log(pc.green(`Detected ${localeFiles.length} translation files.`));

    const baseUrl = typeof args['api-base-url'] === 'string' ? String(args['api-base-url']) : undefined;
    const token = typeof args.token === 'string' ? String(args.token) : undefined;
    const cfg = await readCliConfig(root);
    let sourceLanguage = typeof args.source === 'string' ? String(args.source).trim() : '';
    if (!sourceLanguage) {
      sourceLanguage = String(cfg.sourceLanguage || '').trim();
    }

    if (!sourceLanguage) {
      if (process.stdin.isTTY) {
        const input = await text({
          message: 'Source language',
          placeholder: DEFAULT_SOURCE_LANGUAGE,
          defaultValue: String(cfg.sourceLanguage || DEFAULT_SOURCE_LANGUAGE),
        });
        if (isCancel(input)) {
          cancel('Operation cancelled.');
          process.exit(0);
        }
        sourceLanguage = String(input ?? DEFAULT_SOURCE_LANGUAGE).trim() || DEFAULT_SOURCE_LANGUAGE;
      } else {
        sourceLanguage = DEFAULT_SOURCE_LANGUAGE;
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
        interactive: process.stdin.isTTY,
        onInfo: (message) => {
          // eslint-disable-next-line no-console
          console.log(pc.dim(message));
        },
      },
      async (client) => {
        let projectId = cfg.projectId ?? undefined;

        if (!projectId) {
          const projects = await fetchProjects(client);
          if (projects.length === 0) {
            throw new Error('No projects available in the API.');
          }

          const picked = await select({
            message: 'Select a project to upload strings to',
            options: projects.map((p) => ({ value: String(p.id), label: `${p.name} (${p.id})` })),
          });
          if (isCancel(picked)) {
            cancel('Operation cancelled.');
            process.exit(0);
          }
          projectId = Number(picked);
          cfg.projectId = projectId;
          await writeCliConfig(root, cfg);
        }

        return uploadProjectStringsFromFiles(root, client, Number(projectId), localeFiles, sourceLanguage);
      },
    );

    // eslint-disable-next-line no-console
    console.log(pc.green(`Uploaded ${result.uploadedFiles} files.`));
  } catch (error) {
    if (error instanceof DeviceAuthorizationError) {
      // eslint-disable-next-line no-console
      console.error(pc.red('Authentication failed. Please run authentication again and retry.'));
      return;
    }
    // eslint-disable-next-line no-console
    console.error(pc.red(`Upload failed: ${toErrorMessage(error)}`));
  }
}
