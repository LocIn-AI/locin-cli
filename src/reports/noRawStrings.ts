import type { Rule } from 'eslint';
import * as path from 'node:path';
import * as fs from 'node:fs';

// ─── Composed text detection ───
// Inline elements that participate in composed text patterns
const INLINE_TAGS = new Set([
  'span', 'a', 'em', 'strong', 'b', 'i', 'u', 's',
  'mark', 'small', 'sub', 'sup', 'abbr', 'code',
  'label', 'cite', 'q',
]);

function getJSXElementTag(element: any): string {
  const nameNode = element?.openingElement?.name;
  if (nameNode?.type === 'JSXIdentifier') return String(nameNode.name ?? '').toLowerCase();
  return '';
}

function elementContainsText(element: any): boolean {
  if (!element) return false;
  const children = element.children || [];
  for (const child of children) {
    if (child.type === 'JSXText' && String(child.value ?? '').trim()) return true;
    if (child.type === 'JSXElement' && elementContainsText(child)) return true;
  }
  return false;
}

/**
 * Detects if a node is part of "composed text" — text split across
 * multiple inline JSX elements (e.g. <span>bro</span><span>ken</span>).
 * These fragments should NOT be individually translated.
 */
export function isPartOfComposedText(node: any): boolean {
  let parent = node.parent;
  while (parent) {
    if (parent.type === 'JSXElement') {
      const children = parent.children || [];
      let textBearingChildCount = 0;
      for (const child of children) {
        if (child.type === 'JSXText' && String(child.value ?? '').trim()) {
          textBearingChildCount++;
        } else if (child.type === 'JSXElement') {
          const tag = getJSXElementTag(child);
          if (INLINE_TAGS.has(tag) && elementContainsText(child)) {
            textBearingChildCount++;
          }
        }
      }
      if (textBearingChildCount > 1) return true;
    }
    parent = parent.parent;
  }
  return false;
}
// ─── end composed text detection ───

const UI_PROPERTY_NAMES = new Set([
  'label', 'title', 'heading', 'subtitle', 'caption',
  'description', 'text', 'message', 'content',
  'question', 'answer',
  'placeholder', 'tooltip', 'hint',
  'buttonText', 'linkText', 'cta',
  'error', 'warning', 'info', 'success',
  'summary', 'detail',
]);

const CODE_BLOCK_TAGS = new Set(['code', 'pre', 'kbd', 'samp', 'var', 'tt']);

const TRANSLATABLE_HTML_ATTRIBUTES = new Set([
  'alt', 'title', 'placeholder', 'label', 'download', 'abbr', 'summary',
]);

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

    // ─── locin-disable / locin-enable comment directive support ───
    const disabledLines = new Set<number>();

    (function parseDisableDirectives() {
      const lines = sourceText.split('\n');
      let insideBlock = false;

      for (let i = 0; i < lines.length; i++) {
        const lineNum = i + 1; // 1-indexed
        const line = lines[i];

        // Check for locin-disable-line (disables current line)
        if (/locin-disable-line/.test(line)) {
          disabledLines.add(lineNum);
          continue;
        }

        // Check for locin-disable-next-line (disables next line)
        if (/locin-disable-next-line/.test(line)) {
          disabledLines.add(lineNum + 1);
          continue;
        }

        // Check for block open: locin-disable (but not locin-disable-line or locin-disable-next-line)
        if (/locin-disable(?!-)/.test(line)) {
          insideBlock = true;
          disabledLines.add(lineNum);
          continue;
        }

        // Check for block close: locin-enable
        if (/locin-enable/.test(line)) {
          insideBlock = false;
          disabledLines.add(lineNum);
          continue;
        }

        if (insideBlock) {
          disabledLines.add(lineNum);
        }
      }
    })();

    function isInDisabledRange(node: any): boolean {
      const line = node?.loc?.start?.line;
      if (typeof line !== 'number') return false;
      return disabledLines.has(line);
    }
    // ─── end directive support ───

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

    // Single words that look like English but are code/data identifiers, not translatable text
    const CODE_IDENTIFIER_WORDS = new Set([
      // CSS/Tailwind color names used as prop values
      'red', 'blue', 'green', 'yellow', 'purple', 'pink', 'orange', 'teal', 'cyan',
      'indigo', 'violet', 'fuchsia', 'rose', 'amber', 'lime', 'emerald', 'sky', 'slate',
      'gray', 'grey', 'zinc', 'neutral', 'stone', 'white', 'black',
      // SVG / CSS values
      'round', 'butt', 'square', 'miter', 'bevel', 'none', 'inherit', 'auto',
      'hidden', 'visible', 'scroll', 'fixed', 'absolute', 'relative', 'sticky',
      // Boolean-like
      'true', 'false', 'on', 'off', 'yes', 'no', 'null', 'undefined',
      // Shell / package manager names
      'bash', 'zsh', 'fish', 'sh', 'npm', 'pnpm', 'yarn', 'bun', 'npx',
      // Common code tokens that appear as JSX text
      'div', 'span', 'button', 'input', 'form', 'section', 'header', 'footer',
    ]);

    function isProbablyNotUserFacing(text: string) {
      const value = text.trim();
      if (!value) return true;

      if (!/[A-Za-z\u00C0-\u024F]/.test(value)) return true;

      // Single lowercase word matching known code identifiers
      if (!value.includes(' ') && CODE_IDENTIFIER_WORDS.has(value.toLowerCase())) return true;

      // Material icon names: single word or underscore-separated lowercase (e.g. "auto_awesome", "verified")
      if (/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(value) && value.length <= 30 && !value.includes(' ')) return true;

      // SCREAMING_SNAKE_CASE enum-like identifiers (e.g. "ADMIN", "USER_ROLE", "PRIMARY")
      if (!value.includes(' ') && /^[A-Z][A-Z0-9_]+$/.test(value) && value.length <= 40) return true;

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

    const NON_TRANSLATABLE_ATTRIBUTES = new Set([
      // HTML structural
      'className', 'class', 'id', 'key', 'style', 'htmlFor', 'role',
      // Links / navigation
      'href', 'to', 'src', 'rel', 'target', 'action', 'method',
      // Form attributes
      'type', 'name', 'value', 'autoComplete', 'accept', 'pattern', 'encType',
      // SVG geometry & presentation
      'd', 'fill', 'stroke', 'viewBox', 'points', 'pathLength',
      'strokeLinecap', 'strokeLinejoin', 'strokeWidth', 'strokeDasharray', 'strokeDashoffset',
      'fillRule', 'clipRule', 'clipPath', 'fillOpacity', 'strokeOpacity', 'opacity',
      'transform', 'transformOrigin',
      'x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'rx', 'ry',
      'width', 'height',
      'gradientTransform', 'gradientUnits',
      'markerEnd', 'markerMid', 'markerStart',
    ]);

    function isNonTranslatableJsxAttribute(node: any) {
      const attributeName = getJsxAttributeName(node);
      if (!attributeName) return false;
      // data-* attributes are never translatable
      if (attributeName.startsWith('data-')) return true;
      if (NON_TRANSLATABLE_ATTRIBUTES.has(attributeName)) return true;
      // aria-* attributes are always potentially user-facing
      if (attributeName.startsWith('aria-')) return false;

      // For built-in lowercase HTML elements, skip attributes that aren't
      // in the known-translatable set. Custom components (PascalCase) keep
      // the permissive default since their prop semantics are user-defined.
      const opening = node?.parent;
      if (opening?.type === 'JSXOpeningElement') {
        const nameNode = opening.name;
        const tagName = nameNode?.type === 'JSXIdentifier' ? String(nameNode.name ?? '') : '';
        if (tagName && tagName[0] >= 'a' && tagName[0] <= 'z') {
          return !TRANSLATABLE_HTML_ATTRIBUTES.has(attributeName);
        }
      }
      return false;
    }

    function isInsideCodeBlockElement(node: any): boolean {
      let parent = node?.parent;
      while (parent) {
        if (parent.type === 'JSXElement') {
          const tag = getJSXElementTag(parent);
          if (CODE_BLOCK_TAGS.has(tag)) return true;
        }
        parent = parent.parent;
      }
      return false;
    }

    function isInsideIconFontElement(node: any): boolean {
      let parent = node?.parent;
      while (parent) {
        if (parent.type === 'JSXElement') {
          const attrs = parent.openingElement?.attributes || [];
          for (const attr of attrs) {
            if (attr.type !== 'JSXAttribute') continue;
            const attrName = attr.name?.type === 'JSXIdentifier' ? attr.name.name : '';
            if (attrName !== 'className' && attrName !== 'class') continue;
            const val = attr.value;
            let classStr = '';
            if (val?.type === 'Literal' && typeof val.value === 'string') {
              classStr = val.value;
            } else if (val?.type === 'JSXExpressionContainer' && val.expression?.type === 'Literal' && typeof val.expression.value === 'string') {
              classStr = val.expression.value;
            } else if (val?.type === 'JSXExpressionContainer' && val.expression?.type === 'TemplateLiteral') {
              classStr = val.expression.quasis?.map((q: any) => q.value?.cooked ?? '').join('') ?? '';
            }
            if (/material-symbols|material-icons|fa\s|fa-|icon-font/.test(classStr)) {
              return true;
            }
          }
        }
        parent = parent.parent;
      }
      return false;
    }

    function report(node: any) {
      if (isInDisabledRange(node)) return;
      if (isPartOfComposedText(node)) return;
      if (isInsideCodeBlockElement(node)) return;
      if (isInsideIconFontElement(node)) return;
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
            keyMap[key] = { text: value, file: path.relative(process.cwd(), filename), nodeType: String(node?.type ?? 'Unknown') };
            return [...importFixes, fixer.replaceText(node, `{${createTranslationExpressionFromKey(key)}}`)];
          }

          if (node.type === 'Literal' && typeof node.value === 'string') {
            const value = String(node.value).trim();
            if (!value) return null;

            const key = generateOriginalKey(filename, node, value);
            keyMap[key] = { text: value, file: path.relative(process.cwd(), filename), nodeType: String(node?.type ?? 'Unknown') };

            if (node.parent?.type === 'JSXExpressionContainer') {
              return [...importFixes, fixer.replaceText(node, createTranslationExpressionFromKey(key))];
            }

            if (node.parent?.type === 'JSXAttribute') {
              return [...importFixes, fixer.replaceText(node, `{${createTranslationExpressionFromKey(key)}}`)];
            }

            // Data-structure context: replace 'value' with i18next.t('key') or t('key')
            if (node.parent?.type === 'Property') {
              return [...importFixes, fixer.replaceText(node, createTranslationExpressionFromKey(key))];
            }
          }

          if (node.type === 'TemplateLiteral' && !node.expressions?.length) {
            const value = String(
              node.quasis?.map((q: any) => q.value?.cooked ?? '').join('').trim() ?? '',
            );
            if (!value) return null;

            const key = generateOriginalKey(filename, node, value);
            keyMap[key] = { text: value, file: path.relative(process.cwd(), filename), nodeType: String(node?.type ?? 'Unknown') };

            if (node.parent?.type === 'JSXExpressionContainer') {
              return [...importFixes, fixer.replaceText(node, createTranslationExpressionFromKey(key))];
            }

            if (node.parent?.type === 'JSXAttribute') {
              return [...importFixes, fixer.replaceText(node, `{${createTranslationExpressionFromKey(key)}}`)];
            }

            // Data-structure context
            if (node.parent?.type === 'Property') {
              return [...importFixes, fixer.replaceText(node, createTranslationExpressionFromKey(key))];
            }
          }

          return null;
        },
      });
    }

    return {
      JSXText(node: any) {
        if (isInDisabledRange(node)) return;
        const text = String(node.value ?? '').trim();
        if (!text) return;
        if (isProbablyNotUserFacing(text)) return;
        if (isInsideTransComponent(node)) return;
        report(node);
      },
      Literal(node: any) {
        if (isInDisabledRange(node)) return;
        if (typeof node.value !== 'string') return;
        const value = String(node.value).trim();
        if (!value) return;
        if (isProbablyNotUserFacing(value)) return;
        if (isInsideTCall(node)) return;

        const parentType = node.parent?.type;

        // JSX context — direct UI text
        const isLikelyUi = parentType === 'JSXAttribute' || parentType === 'JSXExpressionContainer';
        if (isLikelyUi) {
          if (parentType === 'JSXAttribute' && isNonTranslatableJsxAttribute(node.parent)) return;
          report(node);
          return;
        }

        // Data-structure context — strings in objects/arrays that render to the UI
        // e.g. { label: 'Docs', question: 'How does it work?', description: '...' }
        if (parentType === 'Property' && node.parent.value === node) {
          const propKey = node.parent.key;
          const keyName = propKey?.type === 'Identifier' ? propKey.name :
                          propKey?.type === 'Literal' ? String(propKey.value) : '';
          if (UI_PROPERTY_NAMES.has(keyName)) {
            report(node);
          }
        }
      },
      TemplateLiteral(node: any) {
        if (isInDisabledRange(node)) return;
        if (node.expressions?.length) return;
        const cooked = node.quasis?.map((q: any) => q.value?.cooked ?? '').join('').trim();
        if (!cooked) return;
        if (isProbablyNotUserFacing(cooked)) return;
        if (isInsideTCall(node)) return;

        const parentType = node.parent?.type;

        // JSX context
        const isLikelyUi = parentType === 'JSXExpressionContainer' || parentType === 'JSXAttribute';
        if (isLikelyUi) {
          if (parentType === 'JSXAttribute' && isNonTranslatableJsxAttribute(node.parent)) return;
          report(node);
          return;
        }

        if (parentType === 'Property' && node.parent.value === node) {
          const propKey = node.parent.key;
          const keyName = propKey?.type === 'Identifier' ? propKey.name :
                          propKey?.type === 'Literal' ? String(propKey.value) : '';
          if (UI_PROPERTY_NAMES.has(keyName)) {
            report(node);
          }
        }
      },
      'Program:exit'() {
        writeKeyMapIfNeeded();
      },
    };
  },
};
