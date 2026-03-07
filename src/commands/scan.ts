import * as path from 'node:path';
import pc from 'picocolors';
import { listWorkspaceFiles } from '../services/fs/workspace';
import { logHuman } from '../cli/output';

export async function scanCommand(repoRoot = process.cwd()) {
  const files = await listWorkspaceFiles(repoRoot);
  logHuman(pc.green(`Found ${files.length} files under ${path.resolve(repoRoot)}`));
  return { fileCount: files.length, root: path.resolve(repoRoot) };
}
