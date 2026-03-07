import * as path from 'node:path';
import { cancel, confirm, isCancel } from '@clack/prompts';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { getDefaultCliConfig, syncCliConfigWithDefaults, writeCliConfig } from '../services/fs/config';
import { toErrorMessage } from '../utils/errors';
import { isJsonMode, logHuman, logError } from '../cli/output';

function onCancel(): never {
  cancel('Operation cancelled.');
  process.exit(0);
}

function hasFlag(args: ParsedArgs, ...names: string[]) {
  return names.some((name) => Boolean(args[name]));
}

export async function initCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const root = path.resolve(repoRoot);
  try {
    const syncResult = await syncCliConfigWithDefaults(root);

    if (!syncResult.existed) {
      logHuman(pc.green(`Created config: ${syncResult.configPath}`));
      return;
    }

    logHuman(pc.green(`Existing config found: ${syncResult.configPath}`));

    if (syncResult.updated) {
      logHuman(pc.green(`Updated config with new fields/defaults: ${syncResult.configPath}`));
    } else {
      logHuman(pc.dim(`Config already up to date: ${syncResult.configPath}`));
    }

    let shouldReset = hasFlag(args, 'reset');
    if (!shouldReset && process.stdout.isTTY && !isJsonMode()) {
      const answer = await confirm({
        message: 'Reset it to fresh defaults?',
        initialValue: false,
      });
      if (isCancel(answer)) onCancel();
      shouldReset = Boolean(answer);
    }

    if (shouldReset) {
      const configPath = await writeCliConfig(root, getDefaultCliConfig());
      logHuman(pc.yellow(`Config reset to defaults: ${configPath}`));
      return;
    }

    logHuman(pc.dim('Kept existing config values.'));
  } catch (error) {
    logError(pc.red(`Init failed: ${toErrorMessage(error)}`));
  }
}
