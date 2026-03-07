import { logHuman, logError } from '../cli/output';

const COMMANDS = [
  'help', 'flow', 'init', 'scan', 'analyze', 'extract',
  'auth', 'project', 'upload', 'translate', 'export', 'completion',
];

const GLOBAL_FLAGS = [
  '--version', '--interactive', '--json', '--ci',
  '--token', '--api-base-url', '--help',
];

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
  const shell = typeof args.shell === 'string' ? args.shell : '';
  const name = typeof args.name === 'string' ? args.name : 'locin-cli';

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
        logError(`Unknown shell: ${shell}. Supported: bash, zsh, fish`);
      } else {
        logHuman('Generate shell completions:');
        logHuman(`  ${name} completion --shell bash   # Add to ~/.bashrc`);
        logHuman(`  ${name} completion --shell zsh    # Add to ~/.zshrc`);
        logHuman(`  ${name} completion --shell fish   # Add to ~/.config/fish/completions/`);
      }
      break;
  }
}
