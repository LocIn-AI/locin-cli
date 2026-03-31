import * as fs from 'node:fs';
import * as path from 'node:path';
import { cancel, isCancel, select, text } from '@clack/prompts';
import type { ParsedArgs } from './types';

const BACK_VALUE = '__back__' as const;
const SELECT_DIR = '__select__' as const;
const GO_UP = '__up__' as const;

type InteractiveSelection = {
  command: string;
};

function onCancel(): never {
  cancel('Operation cancelled.');
  process.exit(0);
}

const backOption = { value: BACK_VALUE, label: '← Back to menu' };

function listSubdirectories(dirPath: string): string[] {
  try {
    return fs.readdirSync(dirPath, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules' && e.name !== 'dist')
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

async function browsePath(repoRoot: string, message: string): Promise<typeof BACK_VALUE | string | undefined> {
  let currentDir = repoRoot;

  while (true) {
    const subdirs = listSubdirectories(currentDir);
    const relative = path.relative(repoRoot, currentDir) || '.';

    const options: Array<{ value: string; label: string; hint?: string }> = [
      { value: SELECT_DIR, label: `✓ Use: ${relative}`, hint: 'select this directory' },
    ];

    if (currentDir !== repoRoot) {
      options.push({ value: GO_UP, label: '↑ Parent directory' });
    }

    for (const dir of subdirs.slice(0, 15)) {
      const preview = path.join(relative, dir);
      options.push({ value: dir, label: `  ${dir}/`, hint: preview });
    }

    if (subdirs.length > 15) {
      options.push({ value: '__manual__', label: `  ... ${subdirs.length - 15} more (type manually)` });
    }

    options.push({ value: BACK_VALUE, label: '← Back to menu' });

    const picked = await select({ message: `${message} (browsing: ${relative})`, options });
    if (isCancel(picked)) onCancel();

    if (picked === BACK_VALUE) return BACK_VALUE;
    if (picked === SELECT_DIR) {
      const result = path.relative(repoRoot, currentDir);
      return result || undefined;
    }
    if (picked === GO_UP) {
      currentDir = path.dirname(currentDir);
      continue;
    }
    if (picked === '__manual__') {
      const manual = await text({
        message: 'Type path relative to project root',
        placeholder: 'src/components',
      });
      if (isCancel(manual)) onCancel();
      const trimmed = String(manual ?? '').trim();
      return trimmed || undefined;
    }

    currentDir = path.resolve(currentDir, picked);
  }
}

async function maybePromptScope(args: ParsedArgs, repoRoot?: string): Promise<typeof BACK_VALUE | void> {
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

  if (repoRoot) {
    const result = await browsePath(repoRoot, 'Select scope directory');
    if (result === BACK_VALUE) return BACK_VALUE;
    if (result) args.scope = result;
  } else {
    const scope = await text({
      message: 'Section path relative to project root',
      placeholder: 'apps/web/src',
    });
    if (isCancel(scope)) onCancel();
    const trimmed = String(scope ?? '').trim();
    if (trimmed.length > 0) args.scope = trimmed;
  }
}

async function browseForOutputPath(repoRoot: string | undefined, message: string): Promise<typeof BACK_VALUE | string | undefined> {
  if (!repoRoot) {
    const outputPath = await text({
      message,
      placeholder: 'locales/en/translation.json',
    });
    if (isCancel(outputPath)) onCancel();
    return String(outputPath ?? '').trim() || undefined;
  }

  const choice = await select({
    message: 'How do you want to specify the output path?',
    options: [
      { value: 'browse', label: 'Browse directories' },
      { value: 'type', label: 'Type it manually' },
      backOption,
    ],
  });
  if (isCancel(choice)) onCancel();
  if (choice === BACK_VALUE) return BACK_VALUE;

  if (choice === 'browse') {
    const dir = await browsePath(repoRoot, 'Select output directory');
    if (dir === BACK_VALUE) return BACK_VALUE;
    const filename = await text({
      message: 'Filename',
      placeholder: 'translation.json',
      initialValue: 'translation.json',
    });
    if (isCancel(filename)) onCancel();
    const fname = String(filename ?? 'translation.json').trim() || 'translation.json';
    return dir ? `${dir}/${fname}` : fname;
  }

  const outputPath = await text({
    message,
    placeholder: 'locales/en/translation.json',
  });
  if (isCancel(outputPath)) onCancel();
  return String(outputPath ?? '').trim() || undefined;
}

export async function chooseCommandInteractively(args: ParsedArgs, repoRoot?: string): Promise<InteractiveSelection> {
  const serviceOptions = [
    {
      value: 'flow',
      label: 'Run full translation flow',
      hint: 'Full pipeline',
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
      const scopeResult = await maybePromptScope(args, repoRoot);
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
      const scopeResult = await maybePromptScope(args, repoRoot);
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
        const result = await browseForOutputPath(repoRoot, 'Output path (relative or absolute)');
        if (result === BACK_VALUE) continue;
        if (result) args.out = result;
      }
    }

    return { command: picked };
  }
}
