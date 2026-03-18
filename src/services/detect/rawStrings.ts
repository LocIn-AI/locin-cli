import { ESLint } from 'eslint';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as tsParser from '@typescript-eslint/parser';
import i18nextPlugin from 'eslint-plugin-i18next';
import { noRawStringsRule } from '../../reports/noRawStrings';

export type RawStringIssue = {
  filePath: string;
  line: number;
  column: number;
  message: string;
};

export type RawStringScanResult = {
  filesScanned: number;
  initialIssueCount: number;
  issueCount: number;
  fixedCount: number;
  initialFilesWithIssues: number;
  finalFilesWithIssues: number;
  issues: RawStringIssue[];
  keyMapPath?: string;
};

const JS_TS_PATTERNS = ['**/*.{js,jsx,ts,tsx}'];
const DEFAULT_IGNORES = ['**/node_modules/**', '**/dist/**', '**/.git/**', '**/*.d.ts'];

const I18NEXT_RULE_ID = 'i18next/no-literal-string';

type LintMessageLike = ESLint.LintResult['messages'][number];

function toIssue(result: ESLint.LintResult, message: LintMessageLike): RawStringIssue {
  return {
    filePath: result.filePath,
    line: message.line,
    column: message.column,
    message: message.message,
  };
}

function createPluginEslint(repoRoot: string) {
  return new ESLint({
    cwd: repoRoot,
    fix: false,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: JS_TS_PATTERNS,
        ignores: DEFAULT_IGNORES,
        languageOptions: {
          parser: tsParser as never,
          parserOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            ecmaFeatures: {
              jsx: true,
            },
          },
        },
        plugins: {
          i18next: i18nextPlugin as never,
        },
        rules: {
          [I18NEXT_RULE_ID]: 'warn',
        },
      },
    ],
  });
}

function createFixEslint(repoRoot: string, allowedIssueKeys: string[]) {
  return new ESLint({
    cwd: repoRoot,
    fix: true,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: JS_TS_PATTERNS,
        ignores: DEFAULT_IGNORES,
        languageOptions: {
          parser: tsParser as never,
          parserOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            ecmaFeatures: {
              jsx: true,
            },
          },
        },
        plugins: {
          internalization: {
            rules: {
              'no-raw-strings': noRawStringsRule,
            },
          },
        },
        rules: {
          'internalization/no-raw-strings': ['warn', { allowedIssueKeys }],
        },
      },
    ],
  });
}

export async function scanRawStringsWithEslint(
  repoRoot: string,
  options: { fix?: boolean } = {},
): Promise<RawStringScanResult> {
  const fix = Boolean(options.fix);

  const pluginEslint = createPluginEslint(repoRoot);
  const initialResults = await pluginEslint.lintFiles(JS_TS_PATTERNS);

  const initialIssues: RawStringIssue[] = [];
  for (const result of initialResults) {
    for (const message of result.messages) {
      if (message.ruleId !== I18NEXT_RULE_ID) continue;
      initialIssues.push(toIssue(result, message));
    }
  }
  const initialFilesWithIssues = new Set(initialIssues.map((issue) => issue.filePath)).size;

  if (!fix || initialIssues.length === 0) {
    return {
      filesScanned: initialResults.length,
      initialIssueCount: initialIssues.length,
      issueCount: initialIssues.length,
      fixedCount: 0,
      initialFilesWithIssues,
      finalFilesWithIssues: initialFilesWithIssues,
      issues: initialIssues,
    };
  }

  const filesWithIssues = Array.from(new Set(initialIssues.map((issue) => issue.filePath)));
  if (filesWithIssues.length === 0) {
    return {
      filesScanned: initialResults.length,
      initialIssueCount: initialIssues.length,
      issueCount: initialIssues.length,
      fixedCount: 0,
      initialFilesWithIssues,
      finalFilesWithIssues: initialFilesWithIssues,
      issues: initialIssues,
    };
  }

  const fixEslint = createFixEslint(repoRoot, []);
  const fixResults = await fixEslint.lintFiles(filesWithIssues);
  await ESLint.outputFixes(fixResults);

  const finalResults = await pluginEslint.lintFiles(JS_TS_PATTERNS);
  const finalIssues: RawStringIssue[] = [];
  for (const result of finalResults) {
    for (const message of result.messages) {
      if (message.ruleId !== I18NEXT_RULE_ID) continue;
      finalIssues.push(toIssue(result, message));
    }
  }

  const fixedCount = Math.max(0, initialIssues.length - finalIssues.length);
  const finalFilesWithIssues = new Set(finalIssues.map((issue) => issue.filePath)).size;

  const keyMapPath = path.resolve(repoRoot, '.locin', 'key-map.json');
  return {
    filesScanned: initialResults.length,
    initialIssueCount: initialIssues.length,
    issueCount: finalIssues.length,
    fixedCount,
    initialFilesWithIssues,
    finalFilesWithIssues,
    issues: finalIssues,
    keyMapPath: fs.existsSync(keyMapPath) ? keyMapPath : undefined,
  };
}
