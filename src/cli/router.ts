import type { ParsedArgs } from './types';
import { CommandFailure } from './output';
import { EXIT_VALIDATION } from './exitCodes';
import { helpCommand } from '../commands/help';
import { scanCommand } from '../commands/scan';
import { analyzeCommand } from '../commands/analyze';
import { extractCommand } from '../commands/extract';
import { initCommand } from '../commands/init';
import { uploadCommand } from '../commands/upload';
import { exportCommand } from '../commands/export';
import { translateCommand } from '../commands/translate';
import { flowCommand } from '../commands/flow';
import { projectsCommand } from '../commands/projects';
import { authCommand } from '../commands/auth';
import { completionCommand } from '../commands/completion';
import { validateCommand } from '../commands/validate';
import { agentCommand } from '../commands/agent';
import { pseudoCommand } from '../commands/pseudo';
import { checkCommand } from '../commands/check';
import { storeCommand } from '../commands/store';
import { improveCommand } from '../commands/improve';
import { styleCommand } from '../commands/style';
import { documentsCommand } from '../commands/documents';

export async function routeCommand(
  command: string,
  args: ParsedArgs,
  repoRoot = process.cwd(),
  workspaceRoot = repoRoot,
) {
  switch (command) {
    case 'help':
    case '--help':
    case '-h':
      return helpCommand();

    case '--version':
    case '-V':
      return;

    case 'scan':
      return scanCommand(workspaceRoot);

    case 'analyze':
      return analyzeCommand(args, workspaceRoot);

    case 'extract':
      return extractCommand(args, repoRoot);

    case 'init':
      return initCommand(args, repoRoot);

    case 'upload':
      return uploadCommand(args, repoRoot);

    case 'translate':
      return translateCommand(args, repoRoot);

    case 'export':
      return exportCommand(args, repoRoot);

    case 'auth':
      return authCommand(args, repoRoot);

    case 'flow':
      return flowCommand(args, repoRoot);
    case 'project':
    case 'projects':
      return projectsCommand(args, repoRoot);

    case 'validate':
      return validateCommand(args, repoRoot);

    case 'agent':
      return agentCommand(args, repoRoot);

    case 'pseudo':
      return pseudoCommand(args, repoRoot);

    case 'check':
      return checkCommand(args, repoRoot);

    case 'store':
      return storeCommand(args, repoRoot);

    case 'improve':
      return improveCommand(args, repoRoot);

    case 'style':
      return styleCommand(args, repoRoot);

    case 'document':
    case 'documents':
      return documentsCommand(args, repoRoot);

    case 'completion':
    case 'completions':
      return completionCommand(args);

    default:
      await helpCommand(`Unknown command: ${command}`);
      return new CommandFailure(EXIT_VALIDATION, `Unknown command: ${command}`);
  }
}
