/**
 * Node-side checks over what scanPage (./pageScript) collected. Pure functions, so
 * they are unit-tested without a browser.
 */
import { isRtlLanguage } from '../l10n/pseudo';
import type { LayoutIssue, PageScan, Rect, TextItem } from './pageScript';

export type Severity = 'error' | 'warning';

export type CheckName =
  | 'page-load'
  | 'text-clipped'
  | 'text-overflow'
  | 'text-truncated'
  | 'viewport-overflow'
  | 'raw-key'
  | 'untranslated'
  | 'rtl-dir'
  | 'lang-mismatch';

export const SEVERITY: Record<CheckName, Severity> = {
  'page-load': 'error',
  'text-clipped': 'error',
  'text-overflow': 'error',
  'text-truncated': 'warning',
  'viewport-overflow': 'error',
  'raw-key': 'error',
  untranslated: 'warning',
  'rtl-dir': 'error',
  'lang-mismatch': 'warning',
};

export type RenderContext = { page: string; locale: string; viewport: string; url: string };

export type Finding = RenderContext & {
  id: string;
  check: CheckName;
  severity: Severity;
  message: string;
  selector: string;
  text: string;
  rect: Rect | null;
  screenshot: string | null;
  highlight: string | null;
};

export type DraftFinding = Omit<Finding, 'id' | 'screenshot' | 'highlight' | keyof RenderContext>;

// ─── Raw i18n keys ───

const FILE_OR_DOMAIN_ENDINGS = new Set([
  'com', 'dev', 'io', 'org', 'net', 'ai', 'app', 'co', 'de', 'fr', 'uk', 'us', 'eu', 'me', 'sh', 'so', 'xyz', 'tech', 'cloud', 'site',
  'html', 'htm', 'js', 'ts', 'tsx', 'jsx', 'mjs', 'cjs', 'json', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'pdf', 'md', 'txt', 'css',
  'csv', 'zip', 'yml', 'yaml', 'xml', 'mp4', 'mp3', 'exe', 'dmg', 'sh', 'py', 'rb', 'go', 'rs', 'java', 'php', 'lock',
]);

// These suffixes double as UI words. Only exempt bare hostnames (optionally
// with www), and prefer a key for common UI groups such as status.online.
const BARE_DOMAIN = /^(?:www\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:pl|top|today|online|best)$/i;
const UI_GROUP = /^(?:status|date|time|nav|sort|filter|errors|common|user)\./i;

const RAW_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: 'i18next interpolation', re: /\{\{\s*-?\s*[\w.$-]+\s*\}\}/ },
  { name: 'ICU message', re: /\{\s*[\w.$-]+\s*,\s*(?:plural|select|selectordinal|number|date|time)\b/ },
  { name: 'printf placeholder', re: /(?:^|[^%\w])%(?:\d+\$)?[sd@](?![\w])/ },
  { name: 'Ruby placeholder', re: /%\{[A-Za-z_][\w.]*\}/ },
  { name: 'masked placeholder', re: /⟦\d+⟧/ },
  { name: 'missing translation marker', re: /\[missing\b|\bmissing translation\b|\btranslation missing\b/i },
  { name: 'i18next nesting', re: /\$t\([\w.:-]+\)/ },
];

/** `checkout.shipping_title`, `common:nav.home`, `errors.required`: a whole text that is a key. */
function looksLikeDottedKey(text: string): boolean {
  const m = /^(?:[a-z][\w-]*:)?([a-z][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)+)$/.exec(text);
  if (!m) return false;
  const parts = m[1].split('.');
  const last = parts[parts.length - 1].toLowerCase();
  // Domains and file names (`locin.dev`, `www.example.com`, `report.pdf`) are not keys.
  if (FILE_OR_DOMAIN_ENDINGS.has(last)) return false;
  if (BARE_DOMAIN.test(text) && !UI_GROUP.test(text)) return false;
  if (/^v?\d+(\.\d+)+$/.test(m[1])) return false; // versions
  if (parts.some((p) => p === '')) return false;
  return !/^(e\.g|i\.e|etc|vs|approx)$/i.test(m[1]);
}

/** Why `text` looks like an untranslated i18n key or placeholder, or null. */
export function detectRawKey(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  if (looksLikeDottedKey(t)) return 'i18n key';
  for (const p of RAW_PATTERNS) if (p.re.test(t)) return p.name;
  return null;
}

// ─── Untranslated text ───

/** `en-XA` (accented) and `ar-XB` (mirrored), as written by `locin pseudo`. */
export function isPseudoLocale(locale: string): boolean {
  return /-X[AB]$/i.test(locale);
}

/** Lower-cased words worth comparing: no numbers, URLs, emails or ignored (brand) words. */
export function meaningfulWords(text: string, ignoreWords: Set<string>): string[] {
  return text
    .replace(/https?:\/\/\S+|\S+@\S+\.\S+/g, ' ')
    .split(/[^\p{L}\p{M}'’-]+/u)
    .map((w) => w.replace(/^['’-]+|['’-]+$/g, ''))
    .filter((w) => /\p{L}/u.test(w))
    .filter((w) => !ignoreWords.has(w.toLowerCase()));
}

/**
 * True when visible text in a non-source render is worth flagging as identical to
 * the source render. Real translations: at least two words of 2+ letters and 6+
 * letters in all. Pseudo-locales (en-XA): any 3+ letter ASCII word, because every
 * externalized string there carries accents, so plain ASCII means hardcoded text.
 */
export function isTranslatableText(text: string, ignoreWords: Set<string>, pseudo = false): boolean {
  const words = meaningfulWords(text, ignoreWords);
  if (pseudo) return words.some((w) => /^[A-Za-z]{3,}$/.test(w));
  const real = words.filter((w) => w.length >= 2);
  const letters = real.reduce((n, w) => n + w.length, 0);
  return real.length >= 2 && letters >= 6;
}

const normalize = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** Every normalized text of a source render, used to spot identical text in other locales. */
export function sourceTextSet(items: TextItem[]): Set<string> {
  const set = new Set<string>();
  for (const i of items) {
    if (i.ownText) set.add(normalize(i.ownText));
    if (i.text) set.add(normalize(i.text));
  }
  return set;
}

/**
 * Items whose text is identical to the source render of the same page. Only the
 * outermost flagged element is kept (a paragraph, not also its `<b>`).
 */
export function findUntranslated(
  items: TextItem[],
  sourceTexts: Set<string>,
  opts: { ignoreWords: Set<string>; pseudo: boolean },
): TextItem[] {
  const flagged = new Set<number>();
  const out: TextItem[] = [];
  const byId = new Map(items.map((i) => [i.id, i]));
  const hasFlaggedAncestor = (item: TextItem) => {
    let p = item.parent;
    while (p !== -1) {
      if (flagged.has(p)) return true;
      p = byId.get(p)?.parent ?? -1;
    }
    return false;
  };
  for (const item of items) {
    if (item.noTranslate) continue;
    // Prefer the full text of the element; fall back to its own text nodes.
    const candidates = [item.text, item.ownText].filter(Boolean);
    const hit = candidates.find((t) => sourceTexts.has(normalize(t)) && isTranslatableText(t, opts.ignoreWords, opts.pseudo));
    if (!hit) continue;
    if (hasFlaggedAncestor(item)) {
      flagged.add(item.id);
      continue;
    }
    flagged.add(item.id);
    out.push(item);
  }
  return out;
}

// ─── Findings for one render ───

const clip = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function layoutMessage(issue: LayoutIssue): string {
  const px = `${Math.round(issue.overflowPx)}px`;
  switch (issue.check) {
    case 'text-clipped':
      return issue.axis === 'x' ? `Text is cut off: ${px} wider than its box (overflow hidden)` : `Text is cut off: ${px} taller than its box (overflow hidden)`;
    case 'text-overflow':
      return `Text spills ${px} out of its box`;
    case 'text-truncated':
      return issue.axis === 'x' ? `Text is truncated with an ellipsis (${px} hidden)` : `Text is clamped (${px} of lines hidden)`;
    case 'viewport-overflow':
      return `Element extends ${px} past the viewport edge`;
  }
}

export type AnalyzeOptions = {
  locale: string;
  sourceLocale: string;
  /** Text of the source-locale render of the same page and viewport, if any. */
  sourceTexts: Set<string> | null;
  ignoreWords: Set<string>;
};

/** Every finding for one page × locale × viewport scan. */
export function analyzeScan(scan: PageScan, opts: AnalyzeOptions): DraftFinding[] {
  const out: DraftFinding[] = [];
  const add = (check: CheckName, message: string, selector: string, text: string, rect: Rect | null) =>
    out.push({ check, severity: SEVERITY[check], message, selector, text: clip(text, 200), rect });

  for (const issue of scan.issues) add(issue.check, layoutMessage(issue), issue.selector, issue.text, issue.rect);

  if (scan.horizontalScroll && !scan.issues.some((i) => i.check === 'viewport-overflow')) {
    add('viewport-overflow', `Page scrolls horizontally: ${scan.documentWidth}px wide in a ${scan.viewportWidth}px viewport`, 'html', '', null);
  }

  for (const item of scan.items) {
    if (item.inCode) continue;
    const why = detectRawKey(item.ownText);
    if (why) {
      const where = item.source === 'placeholder' ? ' (placeholder attribute)' : '';
      add('raw-key', `Raw ${why} on screen${where}: "${clip(item.ownText, 80)}"`, item.selector, item.ownText, item.rect);
    }
  }

  if (opts.sourceTexts && opts.locale !== opts.sourceLocale) {
    const pseudo = isPseudoLocale(opts.locale);
    for (const item of findUntranslated(scan.items, opts.sourceTexts, { ignoreWords: opts.ignoreWords, pseudo })) {
      const text = item.text || item.ownText;
      const message = pseudo
        ? `Not externalized: shows unchanged in the pseudo-locale ("${clip(text, 80)}")`
        : `Same text as the ${opts.sourceLocale} page ("${clip(text, 80)}")`;
      add('untranslated', message, item.selector, text, item.rect);
    }
  }

  const rtl = isRtlLanguage(opts.locale);
  const dir = scan.dir.toLowerCase();
  const effectiveRtl = dir === 'rtl' || scan.bodyDirection === 'rtl';
  if (rtl && !effectiveRtl) {
    const found = scan.dir ? `dir="${scan.dir}"` : 'no dir attribute';
    add('rtl-dir', `Right-to-left locale but the page renders left-to-right (<html> has ${found}, expected dir="rtl")`, 'html', '', null);
  } else if (!rtl && dir === 'rtl') {
    add('rtl-dir', 'Left-to-right locale but <html dir="rtl">', 'html', '', null);
  }

  const primary = (code: string) => code.toLowerCase().split(/[-_]/)[0];
  if (!scan.lang) {
    add('lang-mismatch', `<html> has no lang attribute (expected "${opts.locale}")`, 'html', '', null);
  } else if (primary(scan.lang) !== primary(opts.locale)) {
    add('lang-mismatch', `<html lang="${scan.lang}"> does not match locale ${opts.locale}`, 'html', '', null);
  }

  return out;
}

// ─── Thresholds ───

export function atOrAbove(severity: Severity, failOn: Severity): boolean {
  return failOn === 'warning' ? true : severity === 'error';
}

export function summarize(findings: Finding[]) {
  const byCheck: Partial<Record<CheckName, number>> = {};
  const byLocale: Record<string, { errors: number; warnings: number; checks: Partial<Record<CheckName, number>> }> = {};
  let errors = 0;
  let warnings = 0;
  for (const f of findings) {
    byCheck[f.check] = (byCheck[f.check] ?? 0) + 1;
    const l = (byLocale[f.locale] ??= { errors: 0, warnings: 0, checks: {} });
    l.checks[f.check] = (l.checks[f.check] ?? 0) + 1;
    if (f.severity === 'error') {
      errors++;
      l.errors++;
    } else {
      warnings++;
      l.warnings++;
    }
  }
  return { errors, warnings, byCheck, byLocale };
}
