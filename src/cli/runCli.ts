import minimist from 'minimist';
import { intro, outro } from '@clack/prompts';
import pc from 'picocolors';
import { routeCommand } from './router';
import { chooseCommandInteractively } from './interactive';
import { runWithLoadingBar } from './loadingBar';
import { findProjectRoot, resolveScopedWorkspaceRoot } from '../services/fs/project';
import { toErrorMessage } from '../utils/errors';

function shouldShowLoader(command: string) {
  const normalized = String(command || '').toLowerCase();
  if (['help', '--help', '-h'].includes(normalized)) return false;

  // Commands that prompt users (auth/project selection/confirmations) should not be wrapped with the global spinner.
  if (['upload', 'export', 'auth', 'analyze', 'flow', 'translate', 'projects', 'project'].includes(normalized)) return false;

  return true;
}

function requiresProjectRoot(command: string) {
  return !['help', '--help', '-h'].includes(command);
}

export async function runCli(argv = process.argv.slice(2)) {
  intro(pc.cyan('locin'));

  const args = minimist(argv);
  const hasCommand = Array.isArray(args._) && args._[0] != null;
  const interactiveMode = !hasCommand || Boolean(args.interactive) || Boolean(args.i);

  const execute = async (command: string, commandArgs: Record<string, unknown>) => {
    let repoRoot = process.cwd();
    let workspaceRoot = repoRoot;
    if (requiresProjectRoot(command)) {
      const project = await findProjectRoot(repoRoot);
      if (!project) {
        // eslint-disable-next-line no-console
        console.error(pc.red('No package.json found in current directory or parent directories.'));
        // eslint-disable-next-line no-console
        console.error(pc.dim('Run this command inside a project with package.json.'));
        return undefined;
      }
      repoRoot = project.repoRoot;

      try {
        const scopeValue = typeof commandArgs.scope === 'string' ? String(commandArgs.scope) : undefined;
        workspaceRoot = resolveScopedWorkspaceRoot(repoRoot, scopeValue);
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error(pc.red(`Invalid scope: ${toErrorMessage(error)}`));
        return undefined;
      }
    }

    if (shouldShowLoader(command)) {
      let result: unknown;
      await runWithLoadingBar(`Running ${command}`, async () => {
        result = await routeCommand(command, commandArgs, repoRoot, workspaceRoot);
      });
      outro(pc.green('Done'));
      return result;
    }

    return routeCommand(command, commandArgs, repoRoot, workspaceRoot);
  };

  if (!interactiveMode) {
    const command = hasCommand ? String(args._?.[0]) : '';
    await execute(command, args);
    return;
  }

  while (true) {
    const iterationArgs = { ...args, _: [] as Array<string | number> };
    const selected = await chooseCommandInteractively(iterationArgs);
    const result = await execute(selected.command, iterationArgs);

    if (selected.command === 'auth' && result === true) {
      continue;
    }

    return;
  }
}
