import * as path from 'node:path';
import pc from 'picocolors';
import { listWorkspaceFiles } from '../services/fs/workspace';

export async function scanCommand(repoRoot = process.cwd()) {
  const files = await listWorkspaceFiles(repoRoot);

  // eslint-disable-next-line no-console
  console.log(pc.green(`Found ${files.length} files under ${path.resolve(repoRoot)}`));
}
