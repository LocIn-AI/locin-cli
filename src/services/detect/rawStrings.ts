import { ESLint } from 'eslint';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as tsParser from '@typescript-eslint/parser';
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

const DETECTION_RULE_ID = 'internalization/no-raw-strings';

type LintMessageLike = ESLint.LintResult['messages'][number];

function toIssue(result: ESLint.LintResult, message: LintMessageLike): RawStringIssue {
  return {
    filePath: result.filePath,
    line: message.line,
    column: message.column,
    message: message.message,
  };
}

/**
 * Parse locin-disable / locin-enable comment directives from a file.
 * Returns a Set of 1-indexed line numbers that should be ignored.
 */
function parseDisabledLines(filePath: string): Set<number> {
  const disabled = new Set<number>();
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split('\n');
    let insideBlock = false;

    for (let i = 0; i < lines.length; i++) {
      const lineNum = i + 1;
      const line = lines[i];

      if (/locin-disable-line/.test(line)) {
        disabled.add(lineNum);
        continue;
      }
      if (/locin-disable-next-line/.test(line)) {
        disabled.add(lineNum + 1);
        continue;
      }
      if (/locin-disable(?!-)/.test(line)) {
        insideBlock = true;
        disabled.add(lineNum);
        continue;
      }
      if (/locin-enable/.test(line)) {
        insideBlock = false;
        disabled.add(lineNum);
        continue;
      }
      if (insideBlock) {
        disabled.add(lineNum);
      }
    }
  } catch {
    // If file can't be read, don't filter anything
  }
  return disabled;
}

/** Cache of disabled lines per file path */
const disabledLinesCache = new Map<string, Set<number>>();

function getDisabledLines(filePath: string): Set<number> {
  if (!disabledLinesCache.has(filePath)) {
    disabledLinesCache.set(filePath, parseDisabledLines(filePath));
  }
  return disabledLinesCache.get(filePath)!;
}

function filterByDisabledRanges(issues: RawStringIssue[]): RawStringIssue[] {
  return issues.filter((issue) => {
    const disabled = getDisabledLines(issue.filePath);
    return !disabled.has(issue.line);
  });
}

// ─── Composed text detection (for post-filtering third-party plugin results) ───
const INLINE_TAGS = new Set([
  'span', 'a', 'em', 'strong', 'b', 'i', 'u', 's',
  'mark', 'small', 'sub', 'sup', 'abbr', 'code',
  'label', 'cite', 'q',
]);

function getJSXTagName(node: any): string {
  const nameNode = node?.openingElement?.name;
  if (nameNode?.type === 'JSXIdentifier') return String(nameNode.name ?? '').toLowerCase();
  return '';
}

function nodeHasText(node: any): boolean {
  if (!node) return false;
  if (node.type === 'JSXText' && String(node.value ?? '').trim()) return true;
  const children = node.children || [];
  return children.some((child: any) => nodeHasText(child));
}

function walkForComposedText(node: any, composedLines: Set<number>, visited = new WeakSet()) {
  if (!node || typeof node !== 'object' || visited.has(node)) return;
  visited.add(node);

  if (node.type === 'JSXElement') {
    const children = node.children || [];
    let count = 0;
    for (const child of children) {
      if (child.type === 'JSXText' && String(child.value ?? '').trim()) {
        count++;
      } else if (child.type === 'JSXElement') {
        const tag = getJSXTagName(child);
        if (INLINE_TAGS.has(tag) && nodeHasText(child)) {
          count++;
        }
      }
    }
    if (count > 1 && node.loc) {
      for (let l = node.loc.start.line; l <= node.loc.end.line; l++) {
        composedLines.add(l);
      }
    }
  }

  for (const key of Object.keys(node)) {
    if (key === 'parent' || key === 'tokens' || key === 'comments') continue;
    const val = (node as any)[key];
    if (Array.isArray(val)) {
      for (const item of val) {
        if (item && typeof item === 'object' && item.type) {
          walkForComposedText(item, composedLines, visited);
        }
      }
    } else if (val && typeof val === 'object' && val.type) {
      walkForComposedText(val, composedLines, visited);
    }
  }
}

function findComposedTextLines(filePath: string): Set<number> {
  const result = new Set<number>();
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const parsed = (tsParser as any).parseForESLint(content, {
      ecmaVersion: 2024,
      sourceType: 'module',
      ecmaFeatures: { jsx: true },
      loc: true,
      range: true,
    });
    walkForComposedText(parsed.ast, result);
  } catch {
    // If parsing fails, don't filter
  }
  return result;
}

const composedTextCache = new Map<string, Set<number>>();

function getComposedTextLines(filePath: string): Set<number> {
  if (!composedTextCache.has(filePath)) {
    composedTextCache.set(filePath, findComposedTextLines(filePath));
  }
  return composedTextCache.get(filePath)!;
}

function filterByComposedText(issues: RawStringIssue[]): RawStringIssue[] {
  return issues.filter((issue) => {
    const composed = getComposedTextLines(issue.filePath);
    return !composed.has(issue.line);
  });
}
// ─── end composed text detection ───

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
          internalization: {
            rules: {
              'no-raw-strings': noRawStringsRule,
            },
          },
        },
        rules: {
          [DETECTION_RULE_ID]: 'warn',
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
  disabledLinesCache.clear();
  composedTextCache.clear();

  const pluginEslint = createPluginEslint(repoRoot);
  const initialResults = await pluginEslint.lintFiles(JS_TS_PATTERNS);

  const rawInitialIssues: RawStringIssue[] = [];
  for (const result of initialResults) {
    for (const message of result.messages) {
      if (message.ruleId !== DETECTION_RULE_ID) continue;
      rawInitialIssues.push(toIssue(result, message));
    }
  }
  const initialIssues = filterByComposedText(filterByDisabledRanges(rawInitialIssues));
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
  const rawFinalIssues: RawStringIssue[] = [];
  for (const result of finalResults) {
    for (const message of result.messages) {
      if (message.ruleId !== DETECTION_RULE_ID) continue;
      rawFinalIssues.push(toIssue(result, message));
    }
  }
  const finalIssues = filterByComposedText(filterByDisabledRanges(rawFinalIssues));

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
