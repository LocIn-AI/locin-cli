/**
 * Pseudo-localization: turns source strings into strings that look translated,
 * so layout problems show up before any real translation exists.
 *
 * - `accent` (en-XA style): `Save changes` → `[Šåṽé çĥåñĝéš ~~~~~]`. Letters get
 *   accents, the text grows by ~40% and is wrapped in `[ ]`, so clipped or
 *   concatenated strings are easy to spot.
 * - `rtl` (ar-XB style): each run of text is wrapped in a right-to-left override,
 *   so Latin text renders mirrored, the way a right-to-left language would.
 *
 * Placeholders (i18next, ICU, printf, Ruby, Laravel, HTML tags) are found with the
 * same rules the LocIn backend uses (./placeholders) and are copied unchanged. ICU
 * plural/select structure (`{count, plural, one {...} other {...}}`) is kept; only
 * the text inside the branches changes. HTML entities and i18next nesting
 * (`$t(key)`) are kept too.
 */
import { findClosingBrace, maskPlaceholders, MASK_PATTERN } from './placeholders';

export type PseudoMode = 'accent' | 'rtl';

export type PseudoOptions = {
  mode?: PseudoMode;
  /** How much longer the text gets, as a fraction of its letters. Default 0.4. */
  expansion?: number;
};

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const UPPER_ACCENTED = 'ÅƁÇÐÉƑĜĤÎĴĶĻṀÑÖÞǪŔŠŢÛṼŴẊÝŽ';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const LOWER_ACCENTED = 'åƀçðéƒĝĥîĵķļɱñöþǫŕšţûṽŵẋýž';

const ACCENTS = new Map<string, string>();
for (let i = 0; i < 26; i++) {
  ACCENTS.set(UPPER[i], UPPER_ACCENTED[i]);
  ACCENTS.set(LOWER[i], LOWER_ACCENTED[i]);
}

const RLO = '‮';
const PDF = '‬';
const RLM = '‏';
const PAD_CHAR = '~';

const ICU_COMPLEX = /^\s*([\w.$-]+)\s*,\s*(plural|select|selectordinal)\s*,/;
const ENTITY = /&(?:[A-Za-z][A-Za-z0-9]*|#\d+|#x[0-9A-Fa-f]+);/y;
const MASK = /⟦\d+⟧/y;

type Segment = { kind: 'text' | 'keep'; value: string };

/** The pseudo-locale mode for a locale code: `ar-XB`, `he`, `fa`... are rtl, the rest accent. */
export function pseudoModeFor(locale: string): PseudoMode {
  return /-XB$/i.test(locale) || isRtlLanguage(locale) ? 'rtl' : 'accent';
}

const RTL_LANGUAGES = new Set(['ar', 'he', 'iw', 'fa', 'ur', 'ps', 'sd', 'ug', 'yi', 'dv', 'ckb', 'syr']);

/** True for right-to-left locales (`ar`, `he-IL`, `fa`...) and the `ar-XB` pseudo-locale. */
export function isRtlLanguage(locale: string): boolean {
  if (/-XB$/i.test(locale)) return true;
  const primary = locale.toLowerCase().split(/[-_]/)[0];
  return RTL_LANGUAGES.has(primary) || /-arab$/i.test(locale);
}

function matchAt(re: RegExp, text: string, index: number): string | null {
  re.lastIndex = index;
  const m = re.exec(text);
  return m ? m[0] : null;
}

/** Branches of the ICU plural/select block whose `{` is at `open` and `}` at `close`. */
function icuBranches(text: string, open: number, close: number) {
  const inner = text.slice(open + 1, close);
  const head = ICU_COMPLEX.exec(inner);
  if (!head) return null;
  let j = head[0].length;
  const offset = /^\s*offset\s*:\s*\d+/.exec(inner.slice(j));
  if (offset) j += offset[0].length;
  const branches: Array<{ selector: string; bodyStart: number; bodyEnd: number }> = [];
  while (j < inner.length) {
    const rest = inner.slice(j);
    if (/^\s*$/.test(rest)) break;
    const sel = /^\s*(=\d+|[A-Za-z_][\w-]*)\s*\{/.exec(rest);
    if (!sel) return null;
    const braceAt = j + sel[0].length - 1;
    const branchClose = findClosingBrace(inner, braceAt);
    if (branchClose === -1) return null;
    branches.push({ selector: inner.slice(j, braceAt + 1), bodyStart: open + 1 + braceAt + 1, bodyEnd: open + 1 + branchClose });
    j = branchClose + 1;
  }
  return { head: inner.slice(0, head[0].length + (offset ? offset[0].length : 0)), branches };
}

/** Splits masked text into text to transform and pieces to copy as they are. */
function segment(text: string, start = 0, end = text.length, inIcu = false): Segment[] {
  const out: Segment[] = [];
  let buf = '';
  const keep = (value: string) => {
    if (buf) out.push({ kind: 'text', value: buf });
    buf = '';
    out.push({ kind: 'keep', value });
  };
  let i = start;
  while (i < end) {
    const ch = text[i];
    const mask = ch === '⟦' ? matchAt(MASK, text, i) : null;
    if (mask) {
      keep(mask);
      i += mask.length;
      continue;
    }
    const entity = ch === '&' ? matchAt(ENTITY, text, i) : null;
    if (entity) {
      keep(entity);
      i += entity.length;
      continue;
    }
    if (ch === '$' && text.startsWith('$t(', i)) {
      const close = text.indexOf(')', i);
      if (close !== -1 && close < end) {
        keep(text.slice(i, close + 1));
        i = close + 1;
        continue;
      }
    }
    if (ch === '#' && inIcu) {
      keep('#');
      i++;
      continue;
    }
    if (ch === '{') {
      const close = findClosingBrace(text, i);
      if (close !== -1 && close < end) {
        const icu = icuBranches(text, i, close);
        if (icu) {
          keep('{' + icu.head);
          let cursor = i + 1 + icu.head.length;
          for (const b of icu.branches) {
            keep(text.slice(cursor, b.bodyStart));
            out.push(...segment(text, b.bodyStart, b.bodyEnd, true));
            cursor = b.bodyEnd;
          }
          keep(text.slice(cursor, close + 1));
          i = close + 1;
          continue;
        }
      }
    }
    buf += ch;
    i++;
  }
  if (buf) out.push({ kind: 'text', value: buf });
  // Merge neighbouring keeps so callers see fewer pieces.
  return out.reduce<Segment[]>((acc, s) => {
    const last = acc[acc.length - 1];
    if (last && last.kind === s.kind) last.value += s.value;
    else acc.push({ ...s });
    return acc;
  }, []);
}

function accent(text: string): string {
  let out = '';
  for (const ch of text) out += ACCENTS.get(ch) ?? ch;
  return out;
}

function letterCount(text: string): number {
  return (text.match(/\p{L}/gu) ?? []).length;
}

/** `n` extra characters as space-separated groups, so long strings can still wrap. */
function padding(n: number): string {
  if (n <= 0) return '';
  let out = '';
  while (out.length < n) {
    out += ' ';
    out += PAD_CHAR.repeat(Math.min(6, n - out.length));
  }
  return out.endsWith(' ') ? out.slice(0, -1) + PAD_CHAR : out;
}

/** True when `value` is already the output of {@link pseudoLocalize} in this mode. */
export function isPseudoLocalized(value: string, mode: PseudoMode = 'accent'): boolean {
  if (mode === 'rtl') return value.includes(RLO);
  const trimmed = value.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return false;
  const { maskedText } = maskPlaceholders(trimmed.slice(1, -1));
  return segment(maskedText).every((s) => s.kind === 'keep' || !/[A-Za-z]/.test(s.value));
}

/**
 * Pseudo-localizes one string. Placeholders, ICU structure, HTML tags and entities
 * are copied exactly. Running it twice gives the same result as running it once.
 */
export function pseudoLocalize(value: string, options: PseudoOptions = {}): string {
  const mode = options.mode ?? 'accent';
  const expansion = options.expansion ?? 0.4;
  if (!value || !value.trim()) return value;
  if (isPseudoLocalized(value, mode)) return value;

  const { maskedText, placeholders } = maskPlaceholders(value);
  const segments = segment(maskedText);
  const text = segments.filter((s) => s.kind === 'text').map((s) => s.value).join('');
  // Grow by a share of the visible text; strings that are only placeholders do not grow.
  const pad = letterCount(text) === 0 ? '' : padding(Math.max(2, Math.ceil(text.trim().length * expansion)));

  const body = segments
    .map((s) => {
      if (s.kind === 'keep') return s.value;
      if (mode === 'accent') return accent(s.value);
      // Keep surrounding spaces outside the override so word gaps stay where they are.
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s.value)!;
      return m[2] ? `${m[1]}${RLO}${m[2]}${PDF}${m[3]}` : s.value;
    })
    .join('');

  const masked = mode === 'rtl' ? `${RLM}[${body}${pad}]${RLM}` : `[${body}${pad}]`;
  return masked.replace(MASK_PATTERN, (m, n: string) => placeholders[Number(n)] ?? m);
}

/** Pseudo-localizes every string in a JSON resource (nested objects and arrays). */
export function pseudoLocalizeResource<T>(resource: T, options: PseudoOptions = {}): T {
  if (typeof resource === 'string') return pseudoLocalize(resource, options) as T;
  if (Array.isArray(resource)) return resource.map((v) => pseudoLocalizeResource(v, options)) as T;
  if (resource && typeof resource === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(resource as Record<string, unknown>)) out[k] = pseudoLocalizeResource(v, options);
    return out as T;
  }
  return resource;
}
