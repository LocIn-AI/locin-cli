import minimist from 'minimist';
import { intro, outro, confirm, isCancel } from '@clack/prompts';
import pc from 'picocolors';
import * as path from 'node:path';
import { routeCommand } from './router';
import { helpCommand } from '../commands/help';
import { chooseCommandInteractively } from './interactive';
import { runWithLoadingBar } from './loadingBar';
import { findProjectRoot, resolveScopedWorkspaceRoot } from '../services/fs/project';
import { toErrorMessage } from '../utils/errors';
import { EXIT_SUCCESS, EXIT_ERROR, EXIT_AUTH_FAILURE, EXIT_VALIDATION } from './exitCodes';
import { setJsonMode, outputJson, logError, logHuman, resolveOutcome, CommandFailure, type CliResult } from './output';
import { enableDebug, debugLog } from './debug';

function shouldShowLoader(command: string) {
  const normalized = String(command || '').toLowerCase();
  if (['help', '--help', '-h'].includes(normalized)) return false;
  if (['upload', 'export', 'auth', 'analyze', 'flow', 'translate', 'projects', 'project', 'agent', 'check', 'pseudo', 'store', 'improve', 'style', 'document', 'documents'].includes(normalized)) return false;
  return true;
}

function requiresProjectRoot(command: string) {
  return !['help', '--help', '-h'].includes(command);
}

/**
 * `agent` is run by coding agents in any repo, `check` only needs a URL, `store` runs in
 * iOS/Android app folders without package.json, and `improve`, `style` and `documents` only
 * talk to the API: they use the project root when there is one, without prompts.
 */
function projectRootIsOptional(command: string) {
  return ['agent', 'check', 'store', 'improve', 'style', 'document', 'documents'].includes(command);
}

function isCiMode(args: Record<string, unknown>): boolean {
  return Boolean(args.ci) || Boolean(process.env.CI);
}

function getScopeFlagValue(args: Record<string, unknown>): string | undefined {
  const raw = args.scope;
  if (raw == null) return undefined;

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new Error('Flag --scope requires a non-empty path value.');
    }
    return trimmed;
  }

  if (Array.isArray(raw)) {
    const last = raw[raw.length - 1];
    if (typeof last === 'string' && last.trim()) {
      return last.trim();
    }
  }

  throw new Error('Flag --scope must be provided as --scope <path>.');
}

export async function runCli(argv = process.argv.slice(2)) {
  const args = minimist(argv);

  if (args.version || args.V) {
    const pkg = await import('../../package.json');
    const version = (pkg as { version?: string }).version ?? 'unknown';
    process.stdout.write(`locin v${version}\n`);
    process.exit(EXIT_SUCCESS);
  }

  // --help / -h are minimist flags, so they never arrive as a positional
  // command. Handle them up front (mirroring --version) instead of falling
  // through to the interactive picker.
  if (args.help || args.h) {
    await helpCommand();
    process.exit(EXIT_SUCCESS);
  }

  const ci = isCiMode(args);
  const json = Boolean(args.json) || ci;

  if (json) {
    setJsonMode(true);
  }

  if (Boolean(args.debug)) {
    enableDebug(true);
  }
  debugLog('cli', 'parsed argv', { argv, ci, json, debug: Boolean(args.debug) });

  // `agent` prints machine-readable output to stdout, so no banner there.
  if (!json && String(args._?.[0] ?? '') !== 'agent') {
    intro(pc.cyan('locin'));
  }

  const hasCommand = Array.isArray(args._) && args._[0] != null;
  const interactiveMode = !ci && (!hasCommand || Boolean(args.interactive) || Boolean(args.i));

  if (ci && !hasCommand) {
    logError(pc.red('No command specified. CI mode requires an explicit command.'));
    if (json) outputJson({ ok: false, command: '', error: 'No command specified' } satisfies CliResult);
    process.exit(EXIT_VALIDATION);
  }

  const execute = async (command: string, commandArgs: Record<string, unknown>) => {
    let repoRoot = process.cwd();
    let workspaceRoot = repoRoot;
    if (requiresProjectRoot(command)) {
      const project = await findProjectRoot(repoRoot);
      if (!project && projectRootIsOptional(command)) {
        return routeCommand(command, commandArgs, repoRoot, workspaceRoot);
      }
      if (!project) {
        logError(pc.red('No package.json found in current directory or parent directories.'));
        logError(pc.dim('Run this command inside a project with package.json (searched up to 5 levels up).'));
        return new CommandFailure(EXIT_ERROR, 'No package.json found in current directory or parent directories.');
      }

      let useTraversedScope = false;
      if (project.traversed && projectRootIsOptional(command)) {
        useTraversedScope = false;
      } else if (project.traversed) {
        const relStart = path.relative(project.repoRoot, project.startDir) || '.';
        const canPrompt = !ci && !json && process.stdin.isTTY;
        if (canPrompt) {
          const accepted = await confirm({
            message: `No package.json here — found one ${project.levelsUp} level(s) up at ${project.repoRoot}. Use it as project root and limit analysis to "${relStart}"?`,
            initialValue: true,
          });
          if (isCancel(accepted)) {
            logError(pc.yellow('Cancelled.'));
            return new CommandFailure(EXIT_ERROR, 'Cancelled.');
          }
          if (!accepted) {
            logError(pc.red('Aborted: no package.json in the current directory.'));
            return new CommandFailure(EXIT_ERROR, 'Aborted: no package.json in the current directory.');
          }
          useTraversedScope = true;
        } else {
          logHuman(pc.dim(`Using ${project.repoRoot} as project root; analyzing "${relStart}".`));
          useTraversedScope = true;
        }
      }

      repoRoot = project.repoRoot;

      try {
        const scopeValue = getScopeFlagValue(commandArgs);
        if (scopeValue) {
          workspaceRoot = resolveScopedWorkspaceRoot(repoRoot, scopeValue);
        } else if (useTraversedScope) {
          workspaceRoot = project.startDir;
        } else {
          workspaceRoot = repoRoot;
        }
      } catch (error) {
        logError(pc.red(`Invalid scope: ${toErrorMessage(error)}`));
        return new CommandFailure(EXIT_VALIDATION, `Invalid scope: ${toErrorMessage(error)}`);
      }
    }

    if (shouldShowLoader(command) && !json) {
      let result: unknown;
      await runWithLoadingBar(`Running ${command}`, async () => {
        result = await routeCommand(command, commandArgs, repoRoot, workspaceRoot);
      });
      outro(pc.green('Done'));
      return result;
    }

    return routeCommand(command, commandArgs, repoRoot, workspaceRoot);
  };

  try {
    if (!interactiveMode) {
      const command = hasCommand ? String(args._?.[0]) : '';
      const result = await execute(command, args);
      const outcome = resolveOutcome(command, result);
      if (json) outputJson(outcome.json);
      process.exit(outcome.exitCode);
      return;
    }

    const projectInfo = await findProjectRoot(process.cwd());
    const interactiveRepoRoot = projectInfo?.repoRoot;

    while (true) {
      const iterationArgs = { ...args, _: [] as Array<string | number> };
      const selected = await chooseCommandInteractively(iterationArgs, interactiveRepoRoot);
      const result = await execute(selected.command, iterationArgs);

      if (selected.command === 'auth' && result === true) {
        continue;
      }

      process.exit(resolveOutcome(selected.command, result).exitCode);
      return;
    }
  } catch (error) {
    const message = toErrorMessage(error);
    const isAuth = message.includes('auth') || message.includes('401') || message.includes('403');
    const code = isAuth ? EXIT_AUTH_FAILURE : EXIT_ERROR;

    logError(pc.red(message));
    if (json) {
      outputJson({ ok: false, command: hasCommand ? String(args._?.[0]) : '', error: message } satisfies CliResult);
    }
    process.exit(code);
  }
}
