import { logHuman, logError } from '../cli/output';

const COMMANDS = [
  'help', 'flow', 'init', 'scan', 'analyze', 'extract',
  'auth', 'project', 'projects', 'upload', 'translate', 'export', 'validate', 'agent', 'pseudo', 'check', 'store', 'improve', 'style', 'documents', 'completion', 'completions',
];

const GLOBAL_FLAGS = [
  '--version', '--interactive', '--json', '--ci',
  '--token', '--api-base-url', '--scope', '--help',
];

const SUPPORTED_SHELLS = ['bash', 'zsh', 'fish'] as const;

function resolveShellArg(args: Record<string, unknown>): string {
  const shellFlag = typeof args.shell === 'string' ? args.shell.trim().toLowerCase() : '';
  if (shellFlag) return shellFlag;

  const positional = Array.isArray(args._) ? args._[1] : undefined;
  return typeof positional === 'string' ? positional.trim().toLowerCase() : '';
}

function bashCompletion(name: string): string {
  return `# bash completion for ${name}
_${name}_completions() {
  local cur="\${COMP_WORDS[COMP_CWORD]}"
  local commands="${COMMANDS.join(' ')}"
  local global_flags="${GLOBAL_FLAGS.join(' ')}"

  if [[ \${COMP_CWORD} -eq 1 ]]; then
    COMPREPLY=( $(compgen -W "\${commands} \${global_flags}" -- "\${cur}") )
  fi
}
complete -F _${name}_completions ${name}
`;
}

function zshCompletion(name: string): string {
  const cmdList = COMMANDS.map((c) => `'${c}:Run ${c} command'`).join('\n    ');
  return `#compdef ${name}
_${name}() {
  local -a commands
  commands=(
    ${cmdList}
  )
  _arguments '1: :->command' '*::arg:->args'
  case $state in
    command)
      _describe 'command' commands
      ;;
  esac
}
_${name} "$@"
`;
}

function fishCompletion(name: string): string {
  return COMMANDS.map((c) => `complete -c ${name} -n '__fish_use_subcommand' -a '${c}' -d 'Run ${c}'`).join('\n') + '\n';
}

export async function completionCommand(args: Record<string, unknown> = {}) {
  const shell = resolveShellArg(args);
  const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : 'locin';

  switch (shell) {
    case 'bash':
      process.stdout.write(bashCompletion(name));
      break;
    case 'zsh':
      process.stdout.write(zshCompletion(name));
      break;
    case 'fish':
      process.stdout.write(fishCompletion(name));
      break;
    default:
      if (shell) {
        logError(`Unknown shell: ${shell}. Supported: ${SUPPORTED_SHELLS.join(', ')}`);
      } else {
        logHuman('Generate shell completions:');
        logHuman(`  ${name} completion bash                 # Positional shell argument`);
        logHuman(`  ${name} completion --shell bash         # Flag-based shell argument`);
        logHuman(`  ${name} completion --shell zsh --name l # Custom completion command name`);
        logHuman(`  ${name} completion --shell fish         # Add to ~/.config/fish/completions/`);
      }
      break;
  }
}
