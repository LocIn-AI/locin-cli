import type { Rule } from 'eslint';
import * as path from 'node:path';
import * as fs from 'node:fs';


export const noRawStringsRule: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    docs: {
      description: 'Detect likely user-facing raw strings that are not wrapped in i18n helpers',
    },
    schema: [
      {
        type: 'object',
        properties: {
          allowedIssueKeys: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const sourceCode =
      (context as unknown as { sourceCode?: { getText: () => string } }).sourceCode ??
      (context as unknown as { getSourceCode?: () => { getText: () => string } }).getSourceCode?.();
    if (!sourceCode) {
      return {};
    }
    const sourceText = sourceCode.getText();
    const filename =
      (context as unknown as { filename?: string }).filename ??
      (context as unknown as { getFilename?: () => string }).getFilename?.() ??
      '';
    const option = (context.options?.[0] ?? {}) as { allowedIssueKeys?: string[] };
    const allowedIssueKeys = new Set(Array.isArray(option.allowedIssueKeys) ? option.allowedIssueKeys : []);
    let importInsertionScheduled = false;
    const keyMap: Record<string, { text: string; file: string; nodeType: string }> = {};

    const program = (sourceCode as unknown as { ast?: { body?: any[] } }).ast;

    function hasI18nextImport() {
      const body = Array.isArray(program?.body) ? program.body : [];
      return body.some((statement) => {
        if (statement?.type !== 'ImportDeclaration') return false;
        return statement.source?.value === 'i18next';
      });
    }

    function getI18nextImportInsertionOffset() {
      const body = Array.isArray(program?.body) ? program.body : [];
      const lastImport = [...body].reverse().find((statement) => statement?.type === 'ImportDeclaration');
      if (lastImport?.range?.[1] != null) {
        return Number(lastImport.range[1]);
      }
      return 0;
    }

    function isAllowedNode(node: any) {
      if (allowedIssueKeys.size === 0) return true;
      const keys = issueKeysFromNode(node);
      if (keys.length === 0) return false;
      return keys.some((key) => allowedIssueKeys.has(key));
    }

    function toFirstToken(value: string) {
      const cleaned = value.trim().replace(/^["'`{(<\[]+/, '');
      if (!cleaned) return '';
      return cleaned.split(/\s+/)[0].slice(0, 10).toLowerCase();
    }

    const seenKeys = new Set<string>();

    function deriveComponentName(filePath: string): string {
      let rel = filePath.replace(/\\/g, '/');
      // Strip everything up to and including src/
      const srcIdx = rel.lastIndexOf('/src/');
      if (srcIdx >= 0) rel = rel.slice(srcIdx + 5);
      // Remove common prefixes
      rel = rel.replace(/^(components|pages|views|screens)\//, '');
      // Remove file extension
      rel = rel.replace(/\.(page|component)?\.(tsx?|jsx?)$/, '').replace(/\.(tsx?|jsx?)$/, '');
      // Split into parts
      const parts = rel.split('/').filter(Boolean);
      if (!parts.length) return 'app';
      // If last part is generic, use parent folder
      const generic = new Set(['index', 'route', 'page', 'layout', 'component']);
      let lastPart = parts[parts.length - 1];
      if (generic.has(lastPart.toLowerCase()) && parts.length > 1) {
        parts.pop();
        lastPart = parts[parts.length - 1];
      }
      // Use the last meaningful part, camelCased
      const name = lastPart
        .replace(/[-_]+(.)/g, (_, c) => c.toUpperCase())
        .replace(/^./, (c) => c.toLowerCase());
      return name;
    }

    function deriveTextSlug(text: string): string {
      let cleaned = text.trim().replace(/^[^\p{L}\p{N}]+/u, '').trim();
      if (!cleaned) cleaned = 'text';
      const words = cleaned
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length > 0)
        .slice(0, 4);
      if (!words.length) return 'text';
      const camel = words
        .map((w, i) =>
          i === 0
            ? w.toLowerCase()
            : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(),
        )
        .join('');
      return camel.slice(0, 30) || 'text';
    }

    function generateSemanticKey(filePath: string, text: string): string {
      const component = deriveComponentName(filePath);
      const slug = deriveTextSlug(text);
      let key = `${component}.${slug}`;
      if (seenKeys.has(key)) {
        let counter = 2;
        while (seenKeys.has(`${key}${counter}`)) counter++;
        key = `${key}${counter}`;
      }
      seenKeys.add(key);
      return key;
    }

    function getNodeTextToken(node: any) {
      if (node?.type === 'JSXText') {
        return toFirstToken(String(node.value ?? ''));
      }

      if (node?.type === 'Literal' && typeof node.value === 'string') {
        return toFirstToken(String(node.value));
      }

      if (node?.type === 'TemplateLiteral' && !node.expressions?.length) {
        const cooked = String(node.quasis?.map((q: any) => q.value?.cooked ?? '').join('') ?? '');
        return toFirstToken(cooked);
      }

      return '';
    }

    function getNodeTextFull(node: any) {
      if (node?.type === 'JSXText') {
        return String(node.value ?? '').trim();
      }

      if (node?.type === 'Literal' && typeof node.value === 'string') {
        return String(node.value).trim();
      }

      if (node?.type === 'TemplateLiteral' && !node.expressions?.length) {
        return String(node.quasis?.map((q: any) => q.value?.cooked ?? '').join('') ?? '').trim();
      }

      return '';
    }

    function issueKeysFromNode(node: any) {
      const fullText = getNodeTextFull(node);
      const token = getNodeTextToken(node);
      const text = fullText || token || '';
      if (!text) return [];
      try {
        const key = generateSemanticKey(filename, text);
        return [key];
      } catch (e) {
        return [];
      }
    }

    function hasTUsageInFile() {
      return /(^|\W)t\s*\(/.test(sourceText);
    }

    function escapeSingleQuotedString(value: string) {
      return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    }

    function createTExpression(value: string) {
      return `t('${escapeSingleQuotedString(value)}')`;
    }

    function createI18nextExpression(value: string) {
      return `i18next.t('${escapeSingleQuotedString(value)}')`;
    }

    function createTranslationExpression(value: string) {
      return hasTUsageInFile() ? createTExpression(value) : createI18nextExpression(value);
    }

    function createTranslationExpressionFromKey(key: string) {
      const escaped = escapeSingleQuotedString(key);
      return hasTUsageInFile() ? `t('${escaped}')` : `i18next.t('${escaped}')`;
    }

    function generateOriginalKey(_file: string, _node: any, text: string) {
      return generateSemanticKey(filename, text);
    }

    function writeKeyMapIfNeeded() {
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
          } catch (e) {
            existing = {};
          }
        }
        const merged = { ...existing, ...keyMap };
        fs.writeFileSync(outPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
      } catch (e) {}
    }

    function createImportFixesIfNeeded(fixer: any) {
      if (hasTUsageInFile() || hasI18nextImport()) return [];
      if (importInsertionScheduled) return [];
      importInsertionScheduled = true;
      const offset = getI18nextImportInsertionOffset();
      const importLine = offset > 0 ? "\nimport i18next from 'i18next';" : "import i18next from 'i18next';\n";
      return [fixer.insertTextAfterRange([offset, offset], importLine)];
    }

    function isInsideTCall(node: any) {
      let current = node?.parent;
      while (current) {
        if (current.type === 'CallExpression') {
          const callee = current.callee;
          if (callee?.type === 'Identifier' && callee.name === 't') return true;
          if (callee?.type === 'MemberExpression' && callee.property?.name === 't') return true;
          return false;
        }
        current = current.parent;
      }
      return false;
    }

    function isInsideTransComponent(node: any) {
      let current = node?.parent;
      while (current) {
        if (current.type === 'JSXElement') {
          const nameNode = current.openingElement?.name;
          const name = nameNode?.type === 'JSXIdentifier' ? nameNode.name : null;
          if (name === 'Trans') return true;
        }
        current = current.parent;
      }
      return false;
    }

    function isProbablyNotUserFacing(text: string) {
      const value = text.trim();
      if (!value) return true;

      if (!/[A-Za-z\u00C0-\u024F]/.test(value)) return true;

      const hasWhitespace = /\s/.test(value);
      if (!hasWhitespace) {
        const isPathLike = /^(?:\.\.?\/|\/)?[a-z0-9._/-]+$/i.test(value) && value.includes('/');
        const isNamespaced = /^[a-z0-9_-]+:[a-z0-9_:-]+$/i.test(value);
        const isDottedIdentifier = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)+$/i.test(value);
        const isClassLike = /^[a-z0-9-]+(?:\s+[a-z0-9-]+)*$/i.test(value) && value.includes('-');

        if (isPathLike || isNamespaced || isDottedIdentifier || isClassLike) {
          return true;
        }
      }

      if (value.length <= 2 && /^[A-Z0-9]+$/.test(value)) return true;

      return false;
    }

    function getJsxAttributeName(node: any) {
      if (node?.type !== 'JSXAttribute') return '';
      const nameNode = node.name;
      if (nameNode?.type === 'JSXIdentifier') return String(nameNode.name ?? '');
      return '';
    }

    function isNonTranslatableJsxAttribute(node: any) {
      const attributeName = getJsxAttributeName(node);
      if (!attributeName) return false;

      return new Set([
        'className',
        'class',
        'id',
        'key',
        'style',
        'href',
        'to',
        'src',
        'rel',
        'target',
        'type',
        'name',
        'value',
        'd',
        'fill',
        'stroke',
        'viewBox',
      ]).has(attributeName);
    }

    function report(node: any) {
      if (!isAllowedNode(node)) return;

      context.report({
        node,
        message: 'Possible user-facing raw string (not translated)',
        fix: (fixer) => {
          const importFixes = createImportFixesIfNeeded(fixer);

          if (node.type === 'JSXText') {
            const value = String(node.value ?? '').trim();
            if (!value) return null;
            const key = generateOriginalKey(filename, node, value);
            keyMap[key] = { text: value, file: filename, nodeType: String(node?.type ?? 'Unknown') };
            return [...importFixes, fixer.replaceText(node, `{${createTranslationExpressionFromKey(key)}}`)];
          }

          if (node.type === 'Literal' && typeof node.value === 'string') {
            const value = String(node.value).trim();
            if (!value) return null;

            const key = generateOriginalKey(filename, node, value);
            keyMap[key] = { text: value, file: filename, nodeType: String(node?.type ?? 'Unknown') };

            if (node.parent?.type === 'JSXExpressionContainer') {
              return [...importFixes, fixer.replaceText(node, createTranslationExpressionFromKey(key))];
            }

            if (node.parent?.type === 'JSXAttribute') {
              return [...importFixes, fixer.replaceText(node, `{${createTranslationExpressionFromKey(key)}}`)];
            }
          }

          if (node.type === 'TemplateLiteral' && !node.expressions?.length) {
            const value = String(
              node.quasis?.map((q: any) => q.value?.cooked ?? '').join('').trim() ?? '',
            );
            if (!value) return null;

            const key = generateOriginalKey(filename, node, value);
            keyMap[key] = { text: value, file: filename, nodeType: String(node?.type ?? 'Unknown') };

            if (node.parent?.type === 'JSXExpressionContainer') {
              return [...importFixes, fixer.replaceText(node, createTranslationExpressionFromKey(key))];
            }

            if (node.parent?.type === 'JSXAttribute') {
              return [...importFixes, fixer.replaceText(node, `{${createTranslationExpressionFromKey(key)}}`)];
            }
          }

          return null;
        },
      });
    }

    return {
      JSXText(node: any) {
        const text = String(node.value ?? '').trim();
        if (!text) return;
        if (isProbablyNotUserFacing(text)) return;
        if (isInsideTransComponent(node)) return;
        report(node);
      },
      Literal(node: any) {
        if (typeof node.value !== 'string') return;
        const value = String(node.value).trim();
        if (!value) return;
        if (isProbablyNotUserFacing(value)) return;

        const parentType = node.parent?.type;
        const isLikelyUi = parentType === 'JSXAttribute' || parentType === 'JSXExpressionContainer';
        if (!isLikelyUi) return;

        if (parentType === 'JSXAttribute' && isNonTranslatableJsxAttribute(node.parent)) return;

        if (isInsideTCall(node)) return;
        report(node);
      },
      TemplateLiteral(node: any) {
        if (node.expressions?.length) return;
        const cooked = node.quasis?.map((q: any) => q.value?.cooked ?? '').join('').trim();
        if (!cooked) return;
        if (isProbablyNotUserFacing(cooked)) return;

        const parentType = node.parent?.type;
        const isLikelyUi = parentType === 'JSXExpressionContainer' || parentType === 'JSXAttribute';
        if (!isLikelyUi) return;

        if (parentType === 'JSXAttribute' && isNonTranslatableJsxAttribute(node.parent)) return;

        if (isInsideTCall(node)) return;
        report(node);
      },
      'Program:exit'() {
        writeKeyMapIfNeeded();
      },
    };
  },
};
