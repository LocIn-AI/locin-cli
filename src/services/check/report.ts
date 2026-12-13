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
