import type { Rule } from 'eslint';
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { generateSemanticKey } from './keyGen';

// ─────────────────────────────────────────────────────────────────────────────
// candidateStrings
//
// Companion rule to:
//   - eslint-plugin-i18next's `no-literal-string` (catches direct JSX text
//     under default `jsx-text-only` mode)
//   - the existing internal `noRawStrings` rule (catches JSX attribute
//     literals, JSXExpressionContainer literals, and `Property` values
//     whose key is in UI_PROPERTY_NAMES)
//
// Two modes, switched by the `allowedHashes` option:
//
//   - Detection mode (default, `allowedHashes` empty/absent):
//     Visits every Literal / no-expression TemplateLiteral in non-JSX
//     positions. For each one that could plausibly be UI text, computes a
//     stable hash, accumulates a Candidate via the side-channel, and emits
//     a context.report so the orchestrator's message counter sees it. No
//     fixes applied.
//
//   - Fix mode (`allowedHashes` populated by the orchestrator after the
//     server confirms which candidates are user-facing):
//     Same visitors, but candidates whose hash is in the set are wrapped
//     with `t('key')` / `i18next.t('key')` and the import is injected if
//     needed. Candidates not in the set are silently skipped — no report,
//     no fix.
//
// Hard rule: this rule MUST NOT overlap with the i18next plugin or the
// existing internal rule. Anything inside JSX, or any Property whose key
// is a known UI name, is skipped.
// ─────────────────────────────────────────────────────────────────────────────

export type CandidateContext =
  | 'object-value'
  | 'array-element'
  | 'call-arg'
  | 'new-arg'
  | 'return'
  | 'variable-init'
  | 'default-param'
  | 'assignment';

export type Candidate = {
  hash: string;
  filePath: string;
  line: number;
  column: number;
  text: string;
  context: CandidateContext;
  enclosingFunction?: string;
  snippet: string;
};

// ─── Side-channel collection ─────────────────────────────────────────────────
const collectedByFile = new Map<string, Candidate[]>();

export function getCollectedCandidates(): Candidate[] {
  const all: Candidate[] = [];
  for (const list of collectedByFile.values()) all.push(...list);
  return all;
}

export function clearCollectedCandidates(): void {
  collectedByFile.clear();
}

// Stable hash matching the server's contract: sha256(text + snippet + context).
// Null-byte separators avoid ambiguity between e.g. text="ab" snippet="cd"
// and text="abcd" snippet="" — both would otherwise concatenate identically.
export function computeCandidateHash(
  text: string,
  snippet: string,
  context: CandidateContext,
): string {
  return crypto
    .createHash('sha256')
    .update(`${text}\0${snippet}\0${context}`)
    .digest('hex');
}

// ─── Skip-set duplicated from noRawStrings.ts:58 ─────────────────────────────
// Lift to src/reports/shared.ts when killing the duplication CLAUDE.md flags.
const UI_PROPERTY_NAMES = new Set([
  'label', 'title', 'heading', 'subtitle', 'caption',
  'description', 'text', 'message', 'content',
  'question', 'answer',
  'placeholder', 'tooltip', 'hint',
  'buttonText', 'linkText', 'cta',
  'error', 'warning', 'info', 'success',
  'summary', 'detail',
]);

// ─── Boundary checks ─────────────────────────────────────────────────────────

function isInsideJSX(node: any): boolean {
  let p = node?.parent;
  while (p) {
    if (
      p.type === 'JSXElement' ||
      p.type === 'JSXFragment' ||
      p.type === 'JSXAttribute' ||
      p.type === 'JSXExpressionContainer' ||
      p.type === 'JSXOpeningElement'
    ) {
      return true;
    }
    p = p.parent;
  }
  return false;
}

function isInsideTCall(node: any): boolean {
  let p = node?.parent;
  while (p) {
    if (p.type === 'CallExpression') {
      const c = p.callee;
      if (c?.type === 'Identifier' && c.name === 't') return true;
      if (c?.type === 'MemberExpression' && c.property?.name === 't') return true;
    }
    p = p.parent;
  }
  return false;
}

function isInImportLike(node: any): boolean {
  let p = node?.parent;
  while (p) {
    if (
      p.type === 'ImportDeclaration' ||
      p.type === 'ImportExpression' ||
      p.type === 'ExportAllDeclaration' ||
      p.type === 'ExportNamedDeclaration'
    ) {
      return true;
    }
    if (
      p.type === 'CallExpression' &&
      p.callee?.type === 'Identifier' &&
      p.callee.name === 'require'
    ) {
      return true;
    }
    p = p.parent;
  }
  return false;
}

function isInTypeOrAccessPosition(node: any): boolean {
  const p = node?.parent;
  if (!p) return false;
  if (p.type === 'MemberExpression' && p.computed && p.property === node) return true;
  if (p.type === 'SwitchCase' && p.test === node) return true;
  if (p.type === 'TSLiteralType') return true;
  if (p.type === 'TSEnumMember') return true;
  if (p.type === 'TSModuleDeclaration') return true;
  if (p.type === 'Property' && p.key === node) return true;
  return false;
}

// ─── Minimal text-shape filter ───────────────────────────────────────────────
function isObviouslyNotText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (trimmed.length <= 2) return true;
  if (!/\p{L}/u.test(trimmed)) return true;
  return false;
}

// ─── Context classification ──────────────────────────────────────────────────

function classifyContext(node: any): CandidateContext | null {
  const p = node.parent;
  if (!p) return null;

  if (p.type === 'Property' && p.value === node) return 'object-value';
  if (p.type === 'ArrayExpression') return 'array-element';
  if (p.type === 'CallExpression' && Array.isArray(p.arguments) && p.arguments.includes(node)) {
    return 'call-arg';
  }
  if (p.type === 'NewExpression' && Array.isArray(p.arguments) && p.arguments.includes(node)) {
    return 'new-arg';
  }
  if (p.type === 'ReturnStatement' && p.argument === node) return 'return';
  if (p.type === 'VariableDeclarator' && p.init === node) return 'variable-init';
  if (p.type === 'AssignmentPattern' && p.right === node) return 'default-param';
  if (p.type === 'AssignmentExpression' && p.right === node) return 'assignment';
  if (p.type === 'ArrowFunctionExpression' && p.body === node) return 'return';

  return null;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getStringValue(node: any): string | null {
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return String(node.value);
  }
  if (node.type === 'TemplateLiteral' && !node.expressions?.length) {
    const parts = Array.isArray(node.quasis) ? node.quasis : [];
    return parts.map((q: any) => q.value?.cooked ?? '').join('');
  }
  return null;
}

function getEnclosingFunctionName(node: any): string | undefined {
  let p = node?.parent;
  while (p) {
    if (p.type === 'FunctionDeclaration' && p.id?.name) return p.id.name;
    if (p.type === 'FunctionExpression' && p.id?.name) return p.id.name;
    if (p.type === 'ArrowFunctionExpression' || p.type === 'FunctionExpression') {
      const pp = p.parent;
      if (pp?.type === 'VariableDeclarator' && pp.id?.name) return pp.id.name;
      if (pp?.type === 'Property' && pp.key?.name) return pp.key.name;
      if (pp?.type === 'MethodDefinition' && pp.key?.name) return pp.key.name;
    }
    p = p.parent;
  }
  return undefined;
}

function buildSnippet(sourceLines: string[], line: number, before = 3, after = 3): string {
  const start = Math.max(0, line - 1 - before);
  const end = Math.min(sourceLines.length, line - 1 + after + 1);
  return sourceLines.slice(start, end).join('\n');
}

function getPropertyKeyName(propertyNode: any): string {
  const key = propertyNode?.key;
  if (!key) return '';
  if (key.type === 'Identifier') return String(key.name ?? '');
  if (key.type === 'Literal') return String(key.value ?? '');
  return '';
}

function escapeSingleQuotedString(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

// ─── Rule ────────────────────────────────────────────────────────────────────

export const candidateStringsRule: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    docs: {
      description:
        'Emit candidate string literals from non-JSX positions for off-server classification',
    },
    schema: [
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          allowedHashes: {
            type: 'array',
            items: { type: 'string' },
          },
        },
      },
    ],
  },
  create(context) {
    const sourceCode =
      (context as unknown as { sourceCode?: { getText: () => string; ast?: { body?: any[] } } }).sourceCode ??
      (context as unknown as { getSourceCode?: () => { getText: () => string; ast?: { body?: any[] } } }).getSourceCode?.();
    if (!sourceCode) return {};

    const filename =
      (context as unknown as { filename?: string }).filename ??
      (context as unknown as { getFilename?: () => string }).getFilename?.() ??
      '';
    const sourceText = String(sourceCode.getText() ?? '');
    const sourceLines = sourceText.split('\n');

    const option = (context.options?.[0] ?? {}) as { allowedHashes?: string[] };
    const allowedHashes = new Set(Array.isArray(option.allowedHashes) ? option.allowedHashes : []);
    const fixMode = allowedHashes.size > 0;

    const program = sourceCode.ast;
    const seenKeys = new Set<string>();
    const keyMap: Record<string, { text: string; file: string; nodeType: string }> = {};
    let importInsertionScheduled = false;

    function hasI18nextImport(): boolean {
      const body = Array.isArray(program?.body) ? program.body : [];
      return body.some((statement: any) => {
        if (statement?.type !== 'ImportDeclaration') return false;
        return statement.source?.value === 'i18next';
      });
    }

    function getI18nextImportInsertionOffset(): number {
      const body = Array.isArray(program?.body) ? program.body : [];
      const lastImport = [...body].reverse().find((statement: any) => statement?.type === 'ImportDeclaration');
      if (lastImport?.range?.[1] != null) {
        return Number(lastImport.range[1]);
      }
      return 0;
    }

    function hasTUsageInFile(): boolean {
      return /(^|\W)t\s*\(/.test(sourceText);
    }

    function createTranslationExpressionFromKey(key: string): string {
      const escaped = escapeSingleQuotedString(key);
      return hasTUsageInFile() ? `t('${escaped}')` : `i18next.t('${escaped}')`;
    }

    function createImportFixesIfNeeded(fixer: any): any[] {
      if (hasTUsageInFile() || hasI18nextImport()) return [];
      if (importInsertionScheduled) return [];
      importInsertionScheduled = true;
      const offset = getI18nextImportInsertionOffset();
      const importLine = offset > 0 ? "\nimport i18next from 'i18next';" : "import i18next from 'i18next';\n";
      return [fixer.insertTextAfterRange([offset, offset], importLine)];
    }

    function writeKeyMapIfNeeded(): void {
      try {
        const entries = Object.keys(keyMap);
        if (!entries.length) return;
        const outDir = path.resolve(process.cwd(), '.locin');
        if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
        const outPath = path.resolve(outDir, 'key-map.json');
        let existing: Record<string, any> = {};
        if (fs.existsSync(outPath)) {
          try {
            existing = JSON.parse(String(fs.readFileSync(outPath, 'utf8') ?? '{}')) as Record<string, any>;
          } catch {
            existing = {};
          }
        }
        const merged = { ...existing, ...keyMap };
        fs.writeFileSync(outPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
      } catch {
        // Non-fatal — orchestrator can still proceed without the map update.
      }
    }

    function visit(node: any): void {
      if (isInsideJSX(node)) return;
      if (isInsideTCall(node)) return;
      if (isInImportLike(node)) return;
      if (isInTypeOrAccessPosition(node)) return;

      const text = getStringValue(node);
      if (text == null) return;
      if (isObviouslyNotText(text)) return;

      const ctx = classifyContext(node);
      if (!ctx) return;

      if (ctx === 'object-value') {
        const keyName = getPropertyKeyName(node.parent);
        if (UI_PROPERTY_NAMES.has(keyName)) return;
      }

      const trimmedText = text.trim();
      const line = node.loc?.start?.line ?? 0;
      const column = node.loc?.start?.column ?? 0;
      const snippet = buildSnippet(sourceLines, node.loc?.start?.line ?? 1);
      const hash = computeCandidateHash(trimmedText, snippet, ctx);

      // ─── Fix mode: only act on server-confirmed candidates ───
      if (fixMode) {
        if (!allowedHashes.has(hash)) return;

        const semanticKey = generateSemanticKey(filename, trimmedText, seenKeys);
        keyMap[semanticKey] = {
          text: trimmedText,
          file: path.relative(process.cwd(), filename),
          nodeType: String(node?.type ?? 'Unknown'),
        };

        context.report({
          node,
          message: `candidate-string-fix:${ctx}`,
          fix: (fixer) => {
            const importFixes = createImportFixesIfNeeded(fixer);
            const replacement = createTranslationExpressionFromKey(semanticKey);
            return [...importFixes, fixer.replaceText(node, replacement)];
          },
        });
        return;
      }

      // ─── Detection mode: collect candidate, no fix ───
      const list = collectedByFile.get(filename) ?? [];
      list.push({
        hash,
        filePath: filename,
        line,
        column,
        text: trimmedText,
        context: ctx,
        enclosingFunction: getEnclosingFunctionName(node),
        snippet,
      });
      collectedByFile.set(filename, list);

      context.report({
        node,
        message: `candidate-string:${ctx}`,
      });
    }

    return {
      Literal: visit,
      TemplateLiteral(node: any) {
        if (node.expressions?.length) return;
        visit(node);
      },
      'Program:exit'() {
        if (fixMode) writeKeyMapIfNeeded();
      },
    };
  },
};
