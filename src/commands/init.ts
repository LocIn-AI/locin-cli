import * as path from 'node:path';
import pc from 'picocolors';
import { getDefaultCliConfig, writeCliConfig } from '../services/fs/config';
import { toErrorMessage } from '../utils/errors';

export async function initCommand(repoRoot = process.cwd()) {
  const root = path.resolve(repoRoot);
  try {
    const configPath = await writeCliConfig(root, getDefaultCliConfig());
    // eslint-disable-next-line no-console
    console.log(pc.green(`Created config: ${configPath}`));
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error(pc.red(`Init failed: ${toErrorMessage(error)}`));
  }
}
