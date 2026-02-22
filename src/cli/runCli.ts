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
  if (['upload', 'export', 'auth', 'analyze', 'flow', 'translate'].includes(normalized)) return false;

  return true;
}

function requiresProjectRoot(command: string) {
  return !['help', '--help', '-h'].includes(command);
}

export async function runCli(argv = process.argv.slice(2)) {
  intro(pc.cyan('locin'));

  const args = minimist(argv);
  const hasCommand = Array.isArray(args._) && args._[0] != null;
  let command = hasCommand ? String(args._[0]) : '';

  if (!hasCommand || Boolean(args.interactive) || Boolean(args.i)) {
    const selected = await chooseCommandInteractively(args);
    command = selected.command;
  }

  let repoRoot = process.cwd();
  let workspaceRoot = repoRoot;
  if (requiresProjectRoot(command)) {
    const project = await findProjectRoot(repoRoot);
    if (!project) {
      // eslint-disable-next-line no-console
      console.error(pc.red('No package.json found in current directory or parent directories.'));
      // eslint-disable-next-line no-console
      console.error(pc.dim('Run this command inside a project with package.json.'));
      return;
    }
    repoRoot = project.repoRoot;

    try {
      const scopeValue = typeof args.scope === 'string' ? String(args.scope) : undefined;
      workspaceRoot = resolveScopedWorkspaceRoot(repoRoot, scopeValue);
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error(pc.red(`Invalid scope: ${toErrorMessage(error)}`));
      return;
    }
  }

  if (shouldShowLoader(command)) {
    await runWithLoadingBar(`Running ${command}`, async () => {
      await routeCommand(command, args, repoRoot, workspaceRoot);
    });
    outro(pc.green('Done'));
    return;
  }

  await routeCommand(command, args, repoRoot, workspaceRoot);
}
