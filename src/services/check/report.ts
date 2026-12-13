import type { CheckName, Finding, Severity } from './analyze';
import { summarize } from './analyze';

export type RenderRecord = {
  page: string;
  locale: string;
  viewport: string;
  url: string;
  status: number | null;
  screenshot: string | null;
  error: string | null;
  findings: number;
};

/** One `--gif` flipbook: a page × viewport cycling through `locales`. */
export type GifRecord = {
  page: string;
  viewport: string;
  /** Relative to the output folder, e.g. `gifs/index-1280x800.gif`. */
  file: string;
  /** The locales shown, one frame each, in order. */
  locales: string[];
  /** Locales left out by the 8-frame cap. */
  omittedLocales: string[];
  width: number;
  height: number;
  bytes: number;
  /** Top of the viewport-high window shown, in CSS pixels from the top of the page. */
  cropTop: number;
  /** Finding boxes drawn, and finding boxes that fall outside the window. */
  boxes: number;
  boxesOutsideFrame: number;
};

export type CheckReport = {
  tool: 'locin check';
  version: string;
  generatedAt: string;
  baseUrl: string;
  sourceLocale: string;
  localeParam: string;
  pages: string[];
  locales: string[];
  viewports: string[];
  failOn: Severity;
  passed: boolean;
  summary: ReturnType<typeof summarize>;
  renders: RenderRecord[];
  findings: Finding[];
  /** Present with `--gif`. */
  gifs?: GifRecord[];
};

const CHECK_LABELS: Record<CheckName, string> = {
  'page-load': 'Page load',
  'text-clipped': 'Clipped',
  'text-overflow': 'Overflow',
  'text-truncated': 'Truncated',
  'viewport-overflow': 'Off-screen',
  'raw-key': 'Raw keys',
  untranslated: 'Untranslated',
  'rtl-dir': 'RTL',
  'lang-mismatch': 'lang',
};

const COLUMN_ORDER: CheckName[] = [
  'text-clipped', 'text-overflow', 'text-truncated', 'viewport-overflow', 'raw-key', 'untranslated', 'rtl-dir', 'lang-mismatch', 'page-load',
];

/** Escapes text for a Markdown table cell or inline code-free line. */
function md(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;')).replace(/\r?\n/g, ' ');
}

function code(text: string): string {
  const t = text.replace(/`/g, "'");
  return `\`${t}\``;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Marker the GitHub Action example looks for to update its one PR comment. */
export const REPORT_MARKER = '<!-- locin-check-report -->';

/**
 * The `--gif` flipbooks with findings, as images. Relative links work in the artifact
 * and in a local preview; the GitHub Action example rewrites them to published URLs,
 * or to plain paths when the GIFs only live in the artifact.
 */
function flipbookLines(report: CheckReport): string[] {
  if (!report.gifs?.length) return [];
  const lines = ['### Flipbooks', ''];
  const hasFindings = (g: GifRecord) => report.findings.some((f) => f.page === g.page && f.viewport === g.viewport);
  for (const g of report.gifs.filter(hasFindings)) {
    lines.push(`**${md(g.page)}** · ${g.viewport} · ${g.locales.map(code).join(' → ')}`);
    lines.push('');
    lines.push(`![${md(`${g.page} ${g.viewport}: ${g.locales.join(', ')}`)}](${g.file})`);
    lines.push('');
  }
  const clean = report.gifs.filter((g) => !hasFindings(g));
  if (clean.length) lines.push(`No findings: ${clean.map((g) => code(g.file)).join(', ')}`, '');
  return lines;
}

/**
 * A compact Markdown report, ready to paste as a PR comment: a headline, one row
 * per locale, then one line per finding (at most `maxFindings`).
 */
export function renderMarkdown(report: CheckReport, maxFindings = 60): string {
  const { summary } = report;
  const lines: string[] = [REPORT_MARKER];
  const status = report.passed ? 'passed' : 'failed';
  lines.push(`## LocIn check ${status}: ${plural(summary.errors, 'error')}, ${plural(summary.warnings, 'warning')}`);
  lines.push('');
  const renders = report.renders.length;
  lines.push(
    `${code(report.baseUrl)} · ${plural(report.pages.length, 'page')} × ${plural(report.locales.length, 'locale')} × ${plural(report.viewports.length, 'viewport')} = ${plural(renders, 'render')} · source ${code(report.sourceLocale)} · fails on ${report.failOn}`,
  );
  lines.push('');

  const columns = COLUMN_ORDER.filter((c) => (summary.byCheck[c] ?? 0) > 0);
  const header = ['Locale', 'Errors', 'Warnings', ...columns.map((c) => CHECK_LABELS[c])];
  lines.push(`| ${header.join(' | ')} |`);
  lines.push(`| ${header.map((_, i) => (i === 0 ? '---' : '---:')).join(' | ')} |`);
  for (const locale of report.locales) {
    const l = summary.byLocale[locale] ?? { errors: 0, warnings: 0, checks: {} };
    const cells = [code(locale), String(l.errors), String(l.warnings), ...columns.map((c) => String(l.checks[c] ?? 0))];
    lines.push(`| ${cells.join(' | ')} |`);
  }
  lines.push('');
  lines.push(...flipbookLines(report));

  if (report.findings.length === 0) {
    lines.push('No findings.');
  } else {
    lines.push('### Findings');
    lines.push('');
    const sorted = [...report.findings].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
    for (const f of sorted.slice(0, maxFindings)) {
      const where = [code(f.locale), code(f.page), f.viewport].join(' ');
      const target = f.selector && f.selector !== 'html' ? ` ${code(f.selector)}` : '';
      const shot = f.highlight ?? f.screenshot;
      // A plain path, not a link: relative links break in a PR comment, and the
      // screenshots live in the uploaded artifact anyway.
      const file = shot ? ` · ${code(shot)}` : '';
      lines.push(`- **${f.severity}** ${f.check} · ${where}${target}: ${md(f.message)}${file}`);
    }
    if (sorted.length > maxFindings) {
      lines.push(`- … and ${sorted.length - maxFindings} more in \`report.json\``);
    }
  }

  const failedLoads = report.renders.filter((r) => r.error);
  if (failedLoads.length) {
    lines.push('');
    lines.push(`${plural(failedLoads.length, 'render')} failed to load; see \`report.json\`.`);
  }
  lines.push('');
  lines.push('<sub>Heuristic checks by `npx locinai check`: screenshots are in the `locin-check` artifact.</sub>');
  return `${lines.join('\n')}\n`;
}
