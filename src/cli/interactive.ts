import { cancel, confirm, isCancel, select, text } from '@clack/prompts';
import type { ParsedArgs } from './types';

type InteractiveSelection = {
  command: string;
};

function onCancel(): never {
  cancel('Operation cancelled.');
  process.exit(0);
}

async function maybePromptScope(args: ParsedArgs) {
  const useCustomSection = await confirm({
    message: 'Use a custom section (subfolder) in this project?',
    initialValue: false,
  });
  if (isCancel(useCustomSection)) onCancel();
  if (!useCustomSection) return;

  const scope = await text({
    message: 'Section path relative to project root',
    placeholder: 'apps/web/src',
  });
  if (isCancel(scope)) onCancel();

  const trimmed = scope.trim();
  if (trimmed.length > 0) {
    args.scope = trimmed;
  }
}

export async function chooseCommandInteractively(args: ParsedArgs): Promise<InteractiveSelection> {
  const picked = await select({
    message: 'Choose a service to run',
    options: [
      {
        value: 'flow',
        label: 'Run full translation flow',
        hint: 'Detect i18next, setup if needed, send and recieve files for translation',
      },
      { value: 'scan', label: 'Scan workspace', hint: 'List files in the current project' },
      { value: 'analyze', label: 'Analyze i18n readiness', hint: 'Detect setup and find raw strings' },
      { value: 'extract', label: 'Extract locale keys', hint: 'Generate resource file from keys' },
      { value: 'auth', label: 'Authenticate CLI', hint: 'Login/logout/status for API access' },
      { value: 'upload', label: 'Upload for translation', hint: 'Send source files to API' },
      { value: 'translate', label: 'Translate project', hint: 'Start project translation job' },
      { value: 'export', label: 'Export translations', hint: 'Fetch translated files and write them' },
      { value: 'init', label: 'Initialize config', hint: 'Create .locin-cli.json' },
      { value: 'help', label: 'Show command help', hint: 'Usage, examples, and flags' },
    ],
  });

  if (isCancel(picked)) onCancel();

  if (picked === 'analyze') {
    await maybePromptScope(args);

    const fix = await confirm({
      message: 'Enable autofix for safe raw-string replacements?',
      initialValue: false,
    });
    if (isCancel(fix)) onCancel();
    if (fix) args.fix = true;
  }

  if (picked === 'scan') {
    await maybePromptScope(args);
  }

  if (picked === 'flow') {
    const proceed = await confirm({
      message: 'If i18next is missing, allow setup + translation file generation?',
      initialValue: true,
    });
    if (isCancel(proceed)) onCancel();
    if (proceed) args.yes = true;
  }

  if (picked === 'extract') {
    const customOut = await confirm({
      message: 'Set a custom output path?',
      initialValue: false,
    });
    if (isCancel(customOut)) onCancel();

    if (customOut) {
      const outputPath = await text({
        message: 'Output path (relative or absolute)',
        placeholder: 'locales/en/translation.json',
      });
      if (isCancel(outputPath)) onCancel();
      if (outputPath.trim().length > 0) {
        args.out = outputPath.trim();
      }
    }
  }
  return { command: picked };
}
