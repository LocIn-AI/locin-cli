import { cancel, confirm, isCancel, select, text } from '@clack/prompts';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { DeviceAuthorizationError } from '../services/api/auth';
import {
  createProject,
  deleteProject,
  exportProjectAndSync,
  fetchProjectById,
  fetchProjects,
} from '../services/api/projects';
import { withAuthenticatedApiClient } from '../services/api/session';
import { readCliConfig, writeCliConfig } from '../services/fs/config';
import { toErrorMessage } from '../utils/errors';

type ProjectSummary = {
  id: number;
  name: string;
  files?: string[];
  _count?: { strings?: number };
  canEdit?: boolean;
  accessScope?: string;
};

const BACK_VALUE = '__back__' as const;
const BACK_TO_MENU_OPTION = { value: BACK_VALUE, label: '← Back to menu' };
const MIN_PROJECT_NAME_LENGTH = 4;

type AxiosErrorLike = {
  response?: {
    status?: number;
    data?: unknown;
  };
};

function onCancel(): never {
  cancel('Operation cancelled.');
  process.exit(0);
}

function getSubcommand(args: ParsedArgs): string {
  const list = Array.isArray(args._) ? args._ : [];
  const raw = list[1];
  return raw == null ? '' : String(raw).toLowerCase();
}

function hasExplicitSubcommand(args: ParsedArgs): boolean {
  const list = Array.isArray(args._) ? args._ : [];
  return list[1] != null;
}

function getPositionalValue(args: ParsedArgs, startIndex: number): string {
  const list = Array.isArray(args._) ? args._ : [];
  return list
    .slice(startIndex)
    .map((part) => String(part))
    .join(' ')
    .trim();
}

function getFlagValue(args: ParsedArgs, ...names: string[]): string {
  for (const name of names) {
    const value = args[name];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return '';
}

function hasFlag(args: ParsedArgs, ...names: string[]) {
  return names.some((name) => Boolean(args[name]));
}

function getStatusCode(error: unknown): number | undefined {
  const candidate = error as AxiosErrorLike;
  return candidate?.response?.status;
}

function getApiErrorMessage(error: unknown): string {
  const candidate = error as AxiosErrorLike;
  const data = candidate?.response?.data;

  if (typeof data === 'string' && data.trim().length > 0) {
    return data.trim();
  }

  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    const message = record.message;

    if (typeof message === 'string' && message.trim().length > 0) {
      return message.trim();
    }

    if (Array.isArray(message)) {
      const joined = message
        .map((item) => String(item ?? '').trim())
        .filter((item) => item.length > 0)
        .join(', ');
      if (joined.length > 0) {
        return joined;
      }
    }

    const errorText = record.error;
    if (typeof errorText === 'string' && errorText.trim().length > 0) {
      return errorText.trim();
    }
  }

  return toErrorMessage(error);
}

function validateProjectNameOrThrow(name: string) {
  const trimmed = String(name ?? '').trim();
  if (!trimmed) {
    throw new Error('Project name is required. Usage: locin-cli project create <name>');
  }

  if (trimmed.length < MIN_PROJECT_NAME_LENGTH) {
    throw new Error(`Project name must be at least ${MIN_PROJECT_NAME_LENGTH} characters.`);
  }
}

async function promptProjectName(): Promise<string> {
  while (true) {
    const entered = await text({
      message: `Project name (min ${MIN_PROJECT_NAME_LENGTH} characters)`,
      placeholder: 'my-app',
    });
    if (isCancel(entered)) onCancel();

    const name = String(entered ?? '').trim();
    try {
      validateProjectNameOrThrow(name);
      return name;
    } catch (error) {
      // eslint-disable-next-line no-console
      console.log(pc.yellow(toErrorMessage(error)));
    }
  }
}

function parseProjectId(input: string): number | null {
  if (!/^\d+$/.test(input)) return null;
  const id = Number(input);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

function findProjectByReference(projects: ProjectSummary[], reference: string): ProjectSummary | null {
  const trimmed = String(reference || '').trim();
  if (!trimmed) return null;

  const byId = parseProjectId(trimmed);
  if (byId != null) {
    return projects.find((project) => project.id === byId) ?? null;
  }

  const exactMatches = projects.filter((project) => project.name === trimmed);
  if (exactMatches.length === 1) {
    return exactMatches[0];
  }

  const folded = trimmed.toLowerCase();
  const caseInsensitiveMatches = projects.filter((project) => project.name.toLowerCase() === folded);
  if (caseInsensitiveMatches.length === 1) {
    return caseInsensitiveMatches[0];
  }
  if (caseInsensitiveMatches.length > 1 || exactMatches.length > 1) {
    throw new Error(`Project name "${trimmed}" is ambiguous. Use project id instead.`);
  }

  return null;
}

async function promptProject(projects: ProjectSummary[], message: string): Promise<ProjectSummary> {
  const picked = await select({
    message,
    options: projects.map((project) => ({
      value: String(project.id),
      label: `${project.name} (${project.id})`,
      hint: `strings: ${project._count?.strings ?? 0}`,
    })),
  });

  if (isCancel(picked)) onCancel();

  const target = projects.find((project) => project.id === Number(picked));
  if (!target) {
    throw new Error('Invalid project selection.');
  }
  return target;
}

async function promptProjectWithActive(
  projects: ProjectSummary[],
  activeProjectId: number | undefined,
): Promise<ProjectSummary | null> {
  const picked = await select({
    message: 'Select a project',
    initialValue: activeProjectId ? String(activeProjectId) : undefined,
    options: [
      ...projects.map((project) => ({
        value: String(project.id),
        label:
          project.id === activeProjectId
            ? `${project.name} (${project.id}) [active]`
            : `${project.name} (${project.id})`,
        hint: `strings: ${project._count?.strings ?? 0}`,
      })),
      BACK_TO_MENU_OPTION,
    ],
  });

  if (isCancel(picked)) onCancel();
  if (picked === BACK_VALUE) return null;

  const target = projects.find((project) => project.id === Number(picked));
  if (!target) {
    throw new Error('Invalid project selection.');
  }
  return target;
}

async function runInteractiveProjectActions(
  projects: ProjectSummary[],
  selected: ProjectSummary,
  repoRoot: string,
  cfg: Awaited<ReturnType<typeof readCliConfig>>,
  onDelete: (projectId: number) => Promise<void>,
  onPull: (projectId: number) => Promise<number>,
): Promise<'continue' | 'exit'> {
  const action = await select({
    message: `Project ${selected.name} (${selected.id})`,
    options: [
      { value: 'switch', label: 'Switch to this project' },
      { value: 'delete', label: 'Delete this project' },
      { value: 'back', label: '← Back to menu' },
    ],
  });

  if (isCancel(action)) onCancel();
  if (action === 'back') return 'continue';

  if (action === 'switch') {
    cfg.projectId = selected.id;
    await writeCliConfig(repoRoot, cfg);
    // eslint-disable-next-line no-console
    console.log(pc.green(`Active project: ${selected.name} (${selected.id})`));

    const shouldPull = await confirm({
      message: 'Pull locale files for this project now?',
      initialValue: false,
    });
    if (isCancel(shouldPull)) onCancel();

    if (shouldPull) {
      const written = await onPull(selected.id);
      // eslint-disable-next-line no-console
      console.log(pc.green(`Pulled and overwrote ${written} locale files.`));
    }
    return 'exit';
  }

  const shouldDelete = await confirm({
    message: `Delete project ${selected.name} (${selected.id})? This cannot be undone.`,
    initialValue: false,
  });
  if (isCancel(shouldDelete)) onCancel();
  if (!shouldDelete) return 'continue';

  await onDelete(selected.id);
  // eslint-disable-next-line no-console
  console.log(pc.green(`Deleted project ${selected.name} (${selected.id}).`));

  if (cfg.projectId === selected.id) {
    cfg.projectId = undefined;
    await writeCliConfig(repoRoot, cfg);
    // eslint-disable-next-line no-console
    console.log(pc.yellow('Cleared active project from config.'));
  }

  return 'continue';
}

async function runInteractiveProjectMenu(
  repoRoot: string,
  cfg: Awaited<ReturnType<typeof readCliConfig>>,
  hooks: {
    list: () => Promise<ProjectSummary[]>;
    deleteById: (projectId: number) => Promise<void>;
    pullById: (projectId: number) => Promise<number>;
  },
) {
  const projects = await hooks.list();
  if (projects.length === 0) {
    // eslint-disable-next-line no-console
    console.log(pc.yellow('No projects available. Create one with: locin-cli project create <name>'));
    return;
  }

  const selected = await promptProjectWithActive(projects, cfg.projectId);
  if (!selected) return;

  await runInteractiveProjectActions(projects, selected, repoRoot, cfg, hooks.deleteById, hooks.pullById);
}

function printProjects(projects: ProjectSummary[], activeProjectId?: number) {
  if (projects.length === 0) {
    // eslint-disable-next-line no-console
    console.log(pc.yellow('No projects available. Create one with: locin-cli project create <name>'));
    return;
  }

  // eslint-disable-next-line no-console
  console.log(pc.green(`Projects (${projects.length}):`));
  for (const project of projects) {
    const marker = project.id === activeProjectId ? pc.cyan('*') : ' ';
    const strings = project._count?.strings ?? 0;
    const access = project.accessScope ?? (project.canEdit === false ? 'view' : 'edit');
    // eslint-disable-next-line no-console
    console.log(`${marker} ${project.name} (id: ${project.id}, strings: ${strings}, access: ${access})`);
  }

  if (activeProjectId) {
    // eslint-disable-next-line no-console
    console.log(pc.dim(`* active project id from config: ${activeProjectId}`));
  }
}

function printUsage() {
  // eslint-disable-next-line no-console
  console.log(`
${pc.bold('Projects command usage')}
  locin-cli project list
  locin-cli project create <name> [--switch]
  locin-cli project switch <id|name>
  locin-cli project info [id|name]
  locin-cli project delete <id|name> [--yes]
`);
}

export async function projectsCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const subcommand = getSubcommand(args);
  const hasSubcommand = hasExplicitSubcommand(args);
  const baseUrl = typeof args['api-base-url'] === 'string' ? String(args['api-base-url']) : undefined;
  const token = typeof args.token === 'string' ? String(args.token) : undefined;

  try {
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

        if (!hasSubcommand && process.stdin.isTTY) {
          await runInteractiveProjectMenu(repoRoot, cfg, {
            list: async () => fetchProjects(client),
            deleteById: async (projectId) => {
              await deleteProject(client, projectId);
            },
            pullById: async (projectId) => {
              const result = await exportProjectAndSync(repoRoot, client, projectId, { format: 'json' });
              return result.writtenFiles.length;
            },
          });
          return;
        }

        const effectiveSubcommand = subcommand || 'list';

        if (effectiveSubcommand === 'list' || effectiveSubcommand === 'ls') {
          const projects = await fetchProjects(client);
          printProjects(projects, cfg.projectId);
          return;
        }

        if (effectiveSubcommand === 'create' || effectiveSubcommand === 'new') {
          let name = getFlagValue(args, 'name', 'n');
          if (!name) {
            name = getPositionalValue(args, 2);
          }

          if (!name && process.stdin.isTTY) {
            name = await promptProjectName();
          }

          validateProjectNameOrThrow(name);

          const created = await createProject(client, { name });
          // eslint-disable-next-line no-console
          console.log(pc.green(`Created project ${created.name} (${created.id}).`));

          let shouldSwitch = hasFlag(args, 'switch', 's');
          if (!shouldSwitch && process.stdin.isTTY) {
            const answer = await confirm({
              message: 'Switch to this project now?',
              initialValue: true,
            });
            if (isCancel(answer)) onCancel();
            shouldSwitch = Boolean(answer);
          }

          if (shouldSwitch) {
            cfg.projectId = created.id;
            await writeCliConfig(repoRoot, cfg);
            // eslint-disable-next-line no-console
            console.log(pc.green(`Active project set to ${created.id}.`));
          }
          return;
        }

        if (effectiveSubcommand === 'switch' || effectiveSubcommand === 'checkout' || effectiveSubcommand === 'use') {
          const projects = await fetchProjects(client);
          if (projects.length === 0) {
            throw new Error('No projects available in the API.');
          }

          const reference = getFlagValue(args, 'project', 'p') || getPositionalValue(args, 2);
          let target = reference ? findProjectByReference(projects, reference) : null;

          if (!target) {
            if (reference) {
              throw new Error(`Project not found: ${reference}`);
            }
            if (!process.stdin.isTTY) {
              throw new Error('Project id or name is required. Usage: locin-cli project switch <id|name>');
            }
            target = await promptProject(projects, 'Select a project to switch to');
          }

          cfg.projectId = target.id;
          await writeCliConfig(repoRoot, cfg);
          // eslint-disable-next-line no-console
          console.log(pc.green(`Active project: ${target.name} (${target.id})`));
          return;
        }

        if (effectiveSubcommand === 'info' || effectiveSubcommand === 'show') {
          const projects = await fetchProjects(client);
          if (projects.length === 0) {
            throw new Error('No projects available in the API.');
          }

          const reference = getFlagValue(args, 'project', 'p') || getPositionalValue(args, 2);
          let target: ProjectSummary | null = null;

          if (reference) {
            target = findProjectByReference(projects, reference);
            if (!target) {
              throw new Error(`Project not found: ${reference}`);
            }
          } else if (cfg.projectId) {
            target = projects.find((project) => project.id === cfg.projectId) ?? null;
          }

          if (!target) {
            if (!process.stdin.isTTY) {
              throw new Error('No active project configured. Use: locin-cli project switch <id|name>');
            }
            target = await promptProject(projects, 'Select a project to inspect');
          }

          const details = await fetchProjectById(client, target.id);
          const fileCount = Array.isArray(details.files) ? details.files.length : 0;
          const strings = target._count?.strings ?? 0;
          const access = target.accessScope ?? (target.canEdit === false ? 'view' : 'edit');

          // eslint-disable-next-line no-console
          console.log(pc.green(`Project ${details.name} (${details.id})`));
          // eslint-disable-next-line no-console
          console.log(`- strings: ${strings}`);
          // eslint-disable-next-line no-console
          console.log(`- files: ${fileCount}`);
          // eslint-disable-next-line no-console
          console.log(`- access: ${access}`);
          // eslint-disable-next-line no-console
          console.log(`- active: ${cfg.projectId === details.id ? 'yes' : 'no'}`);
          return;
        }

        if (effectiveSubcommand === 'delete' || effectiveSubcommand === 'rm' || effectiveSubcommand === 'remove') {
          const projects = await fetchProjects(client);
          if (projects.length === 0) {
            throw new Error('No projects available in the API.');
          }

          const reference = getFlagValue(args, 'project', 'p') || getPositionalValue(args, 2);
          let target = reference ? findProjectByReference(projects, reference) : null;

          if (!target) {
            if (reference) {
              throw new Error(`Project not found: ${reference}`);
            }
            if (!process.stdin.isTTY) {
              throw new Error('Project id or name is required. Usage: locin-cli project delete <id|name>');
            }
            target = await promptProject(projects, 'Select a project to delete');
          }

          let shouldDelete = hasFlag(args, 'yes', 'y', 'force', 'f');
          if (!shouldDelete) {
            if (!process.stdin.isTTY) {
              throw new Error('Deletion requires confirmation. Re-run with --yes.');
            }
            const answer = await confirm({
              message: `Delete project ${target.name} (${target.id})? This cannot be undone.`,
              initialValue: false,
            });
            if (isCancel(answer)) onCancel();
            shouldDelete = Boolean(answer);
          }

          if (!shouldDelete) {
            // eslint-disable-next-line no-console
            console.log(pc.dim('Delete skipped.'));
            return;
          }

          await deleteProject(client, target.id);
          // eslint-disable-next-line no-console
          console.log(pc.green(`Deleted project ${target.name} (${target.id}).`));

          if (cfg.projectId === target.id) {
            cfg.projectId = undefined;
            await writeCliConfig(repoRoot, cfg);
            // eslint-disable-next-line no-console
            console.log(pc.yellow('Cleared active project from config.'));
          }
          return;
        }

        printUsage();
      },
    );
  } catch (error) {
    if (error instanceof DeviceAuthorizationError) {
      // eslint-disable-next-line no-console
      console.error(pc.red('Authentication failed. Please run authentication again and retry.'));
      return;
    }

    const status = getStatusCode(error);
    if (status === 400) {
      // eslint-disable-next-line no-console
      console.error(pc.red(`Project command failed: ${getApiErrorMessage(error)}`));
      return;
    }

    // eslint-disable-next-line no-console
    console.error(pc.red(`Project command failed: ${toErrorMessage(error)}`));
  }
}

export default projectsCommand; 