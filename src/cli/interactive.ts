import { cancel, isCancel, select, text } from '@clack/prompts';
import type { ParsedArgs } from './types';

const BACK_VALUE = '__back__' as const;

type InteractiveSelection = {
  command: string;
};

function onCancel(): never {
  cancel('Operation cancelled.');
  process.exit(0);
}

const backOption = { value: BACK_VALUE, label: '← Back to menu' };

async function maybePromptScope(args: ParsedArgs): Promise<typeof BACK_VALUE | void> {
  const useCustomSection = await select({
    message: 'Use a custom section (subfolder) in this project?',
    options: [
      { value: 'no', label: 'No' },
      { value: 'yes', label: 'Yes' },
      backOption,
    ],
  });
  if (isCancel(useCustomSection)) onCancel();
  if (useCustomSection === BACK_VALUE) return BACK_VALUE;
  if (useCustomSection !== 'yes') return;

  const scope = await text({
    message: 'Section path relative to project root',
    placeholder: 'apps/web/src',
  });
  if (isCancel(scope)) onCancel();

  const trimmed = String(scope ?? '').trim();
  if (trimmed.length > 0) {
    args.scope = trimmed;
  }
}

export async function chooseCommandInteractively(args: ParsedArgs): Promise<InteractiveSelection> {
  const serviceOptions = [
    {
      value: 'flow',
      label: 'Run full translation flow',
      hint: 'Detect i18next, setup if needed, send and recieve files for translation',
    },
    { value: 'scan', label: 'Scan workspace', hint: 'List files in the current project' },
    { value: 'analyze', label: 'Analyze i18n readiness', hint: 'Detect setup and find raw strings' },
    { value: 'extract', label: 'Extract locale keys', hint: 'Generate resource file from keys' },
    { value: 'auth', label: 'Authenticate CLI', hint: 'Login/logout/status for API access' },
    { value: 'project', label: 'Manage project', hint: 'List/create/delete/switch/info projects' },
    { value: 'upload', label: 'Upload for translation', hint: 'Send source files to API' },
    { value: 'translate', label: 'Translate project', hint: 'Start project translation job' },
    { value: 'export', label: 'Export translations', hint: 'Fetch translated files and write them' },
    { value: 'init', label: 'Initialize config', hint: 'Create .locin-cli.json' },
    { value: 'help', label: 'Show command help', hint: 'Usage, examples, and flags' },
  ];

  while (true) {
    const picked = await select({
      message: 'Choose a service to run',
      options: serviceOptions,
    });

    if (isCancel(picked)) onCancel();

    if (picked === 'analyze') {
      const scopeResult = await maybePromptScope(args);
      if (scopeResult === BACK_VALUE) continue;

      const fix = await select({
        message: 'Enable autofix for safe raw-string replacements?',
        options: [
          { value: 'no', label: 'No' },
          { value: 'yes', label: 'Yes' },
          backOption,
        ],
      });
      if (isCancel(fix)) onCancel();
      if (fix === BACK_VALUE) continue;
      if (fix === 'yes') args.fix = true;
    }

    if (picked === 'scan') {
      const scopeResult = await maybePromptScope(args);
      if (scopeResult === BACK_VALUE) continue;
    }

    if (picked === 'flow') {
      const proceed = await select({
        message: 'If i18next is missing, allow setup + translation file generation?',
        options: [
          { value: 'yes', label: 'Yes' },
          { value: 'no', label: 'No' },
          backOption,
        ],
      });
      if (isCancel(proceed)) onCancel();
      if (proceed === BACK_VALUE) continue;
      if (proceed === 'yes') args.yes = true;
    }

    if (picked === 'extract') {
      const customOut = await select({
        message: 'Set a custom output path?',
        options: [
          { value: 'no', label: 'No' },
          { value: 'yes', label: 'Yes' },
          backOption,
        ],
      });
      if (isCancel(customOut)) onCancel();
      if (customOut === BACK_VALUE) continue;

      if (customOut === 'yes') {
        const outputPath = await text({
          message: 'Output path (relative or absolute)',
          placeholder: 'locales/en/translation.json',
        });
        if (isCancel(outputPath)) onCancel();
        if (String(outputPath ?? '').trim().length > 0) {
          args.out = String(outputPath).trim();
        }
      }
    }

    return { command: picked };
  }
}
