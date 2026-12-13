// Ported verbatim from locin-main apps/backend/src/agent-translation/placeholders.ts
// (masking rules for agent translation). Keep the two in sync: `locin pseudo` must
// leave exactly the placeholders the backend checker looks for.

/**
 * Placeholder detection, masking and unmasking for agent translation.
 *
 * Pure functions, no Nest or Prisma: `prepare` uses them to hand an agent a
 * masked string, and the checker uses them to compare what comes back.
 *
 * Detected placeholders, in the order they are tried at each position:
 * - i18next            `{{name}}`, `{{- name}}`
 * - Ruby / Rails       `%{name}`
 * - ICU / simple       `{name}`, `{0}`, `{count, number}`, `{d, date, short}`
 * - printf             `%s %d %@ %1$s %.2f %lld` (`%%` is a literal percent)
 * - HTML / XML tags    `<b>`, `</b>`, `<br/>`, `<a href="x">`
 * - Laravel            `:name`, only at the start or after whitespace
 *
 * An ICU `plural`, `select` or `selectordinal` argument is not masked: its
 * structure (`{count, plural, one {...} other {...}}`) stays visible so the
 * agent can add the plural categories the target language needs. Simple
 * arguments inside its branches are masked; `#` is left as is.
 */

export type PlaceholderKind =
  'i18next' | 'ruby' | 'icu' | 'icu_format' | 'printf' | 'html' | 'laravel';

export interface PlaceholderToken {
  /** The original text, e.g. `{name}` or `%1$s`. */
  text: string;
  kind: PlaceholderKind;
  /** Offset in the scanned string. */
  index: number;
  /** True when the token sits inside an ICU plural/select branch. */
  inIcu: boolean;
}

export interface IcuBlock {
  /** Argument name, e.g. `count`. */
  arg: string;
  type: 'plural' | 'select' | 'selectordinal';
  /** Branch selectors in order, e.g. `['one', 'other']` or `['=0', 'other']`. */
  selectors: string[];
  /** False when the branches could not be read (missing `{`/`}`). */
  wellFormed: boolean;
}

/** `⟦n⟧` — what a masked placeholder looks like. */
export const MASK_PATTERN = /⟦(\d+)⟧/g;
/** Anything that looks like a mask, including malformed ones like `⟦x⟧`. */
const ANY_MASK_PATTERN = /⟦[^⟦⟧]*⟧/g;

const I18NEXT = /\{\{-?\s*[A-Za-z_$][\w.$-]*(?:\s*,\s*[^{}]*)?\s*\}\}/y;
const RUBY = /%\{[A-Za-z_][\w.]*\}/y;
// printf without the space flag, so "100% sure" is not a placeholder.
const PRINTF =
  /%(?:\d+\$)?[-+0#']*(?:\d+|\*)?(?:\.(?:\d+|\*))?(?:hh|h|ll|l|L|z|j|t|q)?[sdifuoxXeEgGcpaA@]/y;
const HTML =
  /<\/?[A-Za-z][\w:-]*(?:\s+[A-Za-z_:][\w:.-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>=`]+))?)*\s*\/?>/y;
const LARAVEL = /:[A-Za-z_][A-Za-z0-9_]*/y;

const ICU_SIMPLE = /^\s*[\w.$-]+\s*$/;
const ICU_COMPLEX = /^\s*([\w.$-]+)\s*,\s*(plural|select|selectordinal)\s*,/;
const ICU_FORMAT = /^\s*[\w.$-]+\s*,\s*[A-Za-z]+\s*(?:,[^{}]*)?$/;

function matchAt(re: RegExp, text: string, index: number): string | null {
  re.lastIndex = index;
  const m = re.exec(text);
  return m ? m[0] : null;
}

/** Index of the `}` that closes the `{` at `open`, or -1. */
export function findClosingBrace(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Every placeholder in `text`, in order of appearance. */
export function extractPlaceholders(text: string): PlaceholderToken[] {
  const tokens: PlaceholderToken[] = [];
  // End offsets of the ICU plural/select blocks we are inside.
  const icuEnds: number[] = [];
  // Offsets of `{` that open an ICU branch body.
  const branchOpens = new Set<number>();
  let i = 0;

  const push = (tokenText: string, kind: PlaceholderKind) => {
    tokens.push({ text: tokenText, kind, index: i, inIcu: icuEnds.length > 0 });
    i += tokenText.length;
  };

  while (i < text.length) {
    while (icuEnds.length > 0 && icuEnds[icuEnds.length - 1] < i) {
      icuEnds.pop();
    }
    const ch = text[i];

    if (ch === '{' && branchOpens.has(i)) {
      i++;
      continue;
    }

    if (ch === '{') {
      const i18n = matchAt(I18NEXT, text, i);
      if (i18n) {
        push(i18n, 'i18next');
        continue;
      }
      const close = findClosingBrace(text, i);
      if (close !== -1) {
        const inner = text.slice(i + 1, close);
        if (ICU_SIMPLE.test(inner)) {
          push(text.slice(i, close + 1), 'icu');
          continue;
        }
        if (ICU_COMPLEX.test(inner)) {
          // Keep the structure visible; keep scanning inside it. Branch
          // bodies (`one {item}`) are text, never arguments.
          icuEnds.push(close);
          for (const b of readIcuBranches(inner).opens)
            branchOpens.add(i + 1 + b);
          i++;
          continue;
        }
        if (ICU_FORMAT.test(inner)) {
          push(text.slice(i, close + 1), 'icu_format');
          continue;
        }
      }
      i++;
      continue;
    }

    if (ch === '%') {
      if (text[i + 1] === '%') {
        i += 2;
        continue;
      }
      const ruby = matchAt(RUBY, text, i);
      if (ruby) {
        push(ruby, 'ruby');
        continue;
      }
      const printf = matchAt(PRINTF, text, i);
      if (printf) {
        push(printf, 'printf');
        continue;
      }
      i++;
      continue;
    }

    if (ch === '<') {
      const tag = matchAt(HTML, text, i);
      if (tag) {
        push(tag, 'html');
        continue;
      }
      i++;
      continue;
    }

    if (ch === ':' && (i === 0 || /\s/.test(text[i - 1]))) {
      const named = matchAt(LARAVEL, text, i);
      if (named) {
        push(named, 'laravel');
        continue;
      }
    }

    i++;
  }

  return tokens;
}

export interface MaskResult {
  maskedText: string;
  /** Originals, indexed by the `n` of `⟦n⟧`. */
  placeholders: string[];
}

/** Replaces every placeholder with `⟦0⟧`, `⟦1⟧`… in order. */
export function maskPlaceholders(text: string): MaskResult {
  const tokens = extractPlaceholders(text);
  let out = '';
  let cursor = 0;
  tokens.forEach((t, n) => {
    out += text.slice(cursor, t.index) + `⟦${n}⟧`;
    cursor = t.index + t.text.length;
  });
  out += text.slice(cursor);
  return { maskedText: out, placeholders: tokens.map((t) => t.text) };
}

export interface UnmaskResult {
  text: string;
  /** Masks that do not name a placeholder, e.g. `⟦7⟧` when there are 3, or `⟦x⟧`. */
  unknownMasks: string[];
}

/** Puts the original placeholders back; unknown masks are left in place. */
export function unmaskPlaceholders(
  text: string,
  placeholders: string[],
): UnmaskResult {
  const unknownMasks: string[] = [];
  const replaced = text.replace(ANY_MASK_PATTERN, (mask) => {
    const m = /^⟦(\d+)⟧$/.exec(mask);
    const n = m ? Number(m[1]) : NaN;
    if (Number.isInteger(n) && n >= 0 && n < placeholders.length) {
      return placeholders[n];
    }
    unknownMasks.push(mask);
    return mask;
  });
  return { text: replaced, unknownMasks };
}

/** Text with placeholders removed, for "does it contain words" checks. */
export function stripPlaceholders(text: string): string {
  const tokens = extractPlaceholders(text);
  let out = '';
  let cursor = 0;
  for (const t of tokens) {
    out += text.slice(cursor, t.index) + ' ';
    cursor = t.index + t.text.length;
  }
  return out + text.slice(cursor);
}

/** True when `{` and `}` pair up (ignoring i18next doubles, which pair too). */
export function bracesBalanced(text: string): boolean {
  let depth = 0;
  for (const ch of text) {
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

/**
 * Reads the branches of an ICU plural/select block, given the text between
 * its outer braces. `opens` are offsets (in `inner`) of each branch's `{`.
 */
function readIcuBranches(inner: string): {
  selectors: string[];
  opens: number[];
  wellFormed: boolean;
} {
  const head = ICU_COMPLEX.exec(inner);
  const selectors: string[] = [];
  const opens: number[] = [];
  if (!head) return { selectors, opens, wellFormed: false };
  let wellFormed = true;
  let j = head[0].length;
  const offset = /^\s*offset\s*:\s*\d+/.exec(inner.slice(j));
  if (offset) j += offset[0].length;
  while (j < inner.length) {
    const rest = inner.slice(j);
    if (/^\s*$/.test(rest)) break;
    const sel = /^\s*(=\d+|[A-Za-z_][\w-]*)\s*\{/.exec(rest);
    if (!sel) {
      wellFormed = false;
      break;
    }
    const braceAt = j + sel[0].length - 1;
    const branchClose = findClosingBrace(inner, braceAt);
    if (branchClose === -1) {
      wellFormed = false;
      break;
    }
    selectors.push(sel[1]);
    opens.push(braceAt);
    j = branchClose + 1;
  }
  return { selectors, opens, wellFormed };
}

/** Every ICU plural/select/selectordinal block, nested ones included. */
export function parseIcuBlocks(text: string): IcuBlock[] {
  const blocks: IcuBlock[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue;
    const close = findClosingBrace(text, i);
    if (close === -1) continue;
    const inner = text.slice(i + 1, close);
    const head = ICU_COMPLEX.exec(inner);
    if (!head) continue;
    const { selectors, wellFormed } = readIcuBranches(inner);
    blocks.push({
      arg: head[1],
      type: head[2] as IcuBlock['type'],
      selectors,
      wellFormed,
    });
  }
  return blocks;
}
