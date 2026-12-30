import * as fs from 'node:fs';
import * as path from 'node:path';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { CommandFailure, isJsonMode, logError, logHuman } from '../cli/output';
import { EXIT_ERROR, EXIT_VALIDATION } from '../cli/exitCodes';
import { readCliConfig } from '../services/fs/config';
import {
  OptionError,
  listArg,
  parseBaseUrl,
  parseLocaleParam,
  parsePages,
  parseViewports,
} from '../services/check/options';
import { isMissingBrowserError, loadChromium, BROWSER_INSTALL_HINT, PlaywrightMissingError } from '../services/check/playwright';
import { runCheck, type CheckRunOptions } from '../services/check/run';
import type { Severity } from '../services/check/analyze';
import { GIF_DEFAULT_WIDTH, GIF_MAX_WIDTH, GIF_MIN_WIDTH } from '../services/check/gif';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function str(value: unknown): string | null {
  if (Array.isArray(value)) value = value[value.length - 1];
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

async function cliVersion(): Promise<string> {
  try {
    const pkg = await import('../../package.json');
    return (pkg as { version?: string }).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Reads and validates every flag. Throws OptionError for bad input (exit 3). */
async function resolveOptions(args: ParsedArgs, repoRoot: string): Promise<Omit<CheckRunOptions, 'log' | 'version'>> {
  const baseUrl = parseBaseUrl(args.url);
  const config = await readCliConfig(repoRoot).catch(() => null);

  let pagesFile: string | null = null;
  const pagesFilePath = str(args['pages-file']);
  if (pagesFilePath) {
    const abs = path.resolve(process.cwd(), pagesFilePath);
    if (!fs.existsSync(abs)) throw new OptionError(`--pages-file not found: ${pagesFilePath}`);
    pagesFile = fs.readFileSync(abs, 'utf8');
  }
  const pages = parsePages(args.pages, pagesFile);

  const sourceLocale = str(args['source-locale']) ?? config?.sourceLanguage ?? 'en';
  let locales = listArg(args.locales ?? args.locale);
  if (locales.length === 0) locales = [sourceLocale, ...(config?.targetLanguages ?? [])];
  locales = [...new Set(locales)];

  const failOnRaw = (str(args['fail-on']) ?? 'error').toLowerCase();
  if (failOnRaw !== 'error' && failOnRaw !== 'warning') throw new OptionError('--fail-on must be error or warning');

  let authState: string | null = null;
  const authPath = str(args['auth-state']);
  if (authPath) {
    authState = path.resolve(process.cwd(), authPath);
    if (!fs.existsSync(authState)) throw new OptionError(`--auth-state file not found: ${authPath}`);
  }

  const timeoutSec = Number(str(args.timeout) ?? 30);
  if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) throw new OptionError('--timeout must be a positive number of seconds');
  const waitMs = Number(str(args.wait) ?? 0);
  if (!Number.isFinite(waitMs) || waitMs < 0) throw new OptionError('--wait must be milliseconds (>= 0)');

  // --gif turns flipbooks on; --gif-width alone implies it. --no-gif wins.
  const gifWidthRaw = str(args['gif-width']);
  const gifOn = args.gif !== false && args.gif !== 'false' && (Boolean(args.gif) || gifWidthRaw != null);
  const gifWidth = Number(gifWidthRaw ?? GIF_DEFAULT_WIDTH);
  if (gifOn && (!Number.isInteger(gifWidth) || gifWidth < GIF_MIN_WIDTH || gifWidth > GIF_MAX_WIDTH)) {
    throw new OptionError(`--gif-width must be a whole number of pixels from ${GIF_MIN_WIDTH} to ${GIF_MAX_WIDTH}`);
  }

  return {
    baseUrl,
    pages,
    locales,
    sourceLocale,
    localeParam: parseLocaleParam(
      str(args['locale-param']),
      (args['omit-source-prefix'] === true || args['omit-source-prefix'] === 'true') ? sourceLocale : undefined,
    ),
    viewports: parseViewports(args.viewport ?? args.viewports),
    authState,
    outDir: path.resolve(process.cwd(), str(args.out) ?? 'locin-check'),
    failOn: failOnRaw as Severity,
    // `data-locin-ignore` marks intentional cases (e.g. a placeholder shown as documentation).
    ignoreSelectors: ['[data-locin-ignore]', ...listArg(args.ignore)],
    ignoreWords: listArg(args['ignore-text']),
    timeoutMs: timeoutSec * 1000,
    waitFor: str(args['wait-for']),
    waitMs,
    // minimist turns --no-highlights into highlights: false
    highlights: args.highlights !== false,
    scroll: args.scroll !== false,
    gif: gifOn ? { width: gifWidth } : null,
  };
}

export async function checkCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const json = isJsonMode();

  let options: Omit<CheckRunOptions, 'log' | 'version'>;
  try {
    options = await resolveOptions(args, repoRoot);
  } catch (e) {
    if (e instanceof OptionError) {
      logError(pc.red(e.message));
      logError(pc.dim('Usage: locin check --url http://localhost:3000 [--pages /,/pricing] [--locales de,ja,ar,en-XA]'));
      return new CommandFailure(EXIT_VALIDATION, e.message);
    }
    throw e;
  }

  let chromium;
  try {
    ({ chromium } = loadChromium(process.cwd()));
  } catch (e) {
    if (e instanceof PlaywrightMissingError) {
      logError(pc.red('locin check needs Playwright with Chromium, which is not installed here.'));
      logError(`Install it in this project:\n\n  ${pc.bold(e.hint)}\n`);
      return new CommandFailure(EXIT_VALIDATION, `Playwright is not installed. Run: ${e.hint}`);
    }
    throw e;
  }

  const outRel = path.relative(process.cwd(), options.outDir) || '.';
  if (!json) {
    logHuman('');
    logHuman(pc.bold('  Visual localization check'));
    logHuman(pc.dim(`  ${options.baseUrl.href} · ${plural(options.pages.length, 'page')} · locales ${[options.sourceLocale, ...options.locales.filter((l) => l !== options.sourceLocale)].join(', ')} · ${options.viewports.map((v) => v.label).join(', ')}`));
    logHuman('');
  }

  let report;
  try {
    report = await runCheck(chromium, {
      ...options,
      version: await cliVersion(),
      log: (line) => logHuman(`  ${line}`),
    });
  } catch (e) {
    if (isMissingBrowserError(e)) {
      logError(pc.red('Playwright is installed but Chromium is not downloaded.'));
      logError(`Run:\n\n  ${pc.bold(BROWSER_INSTALL_HINT)}\n`);
      return new CommandFailure(EXIT_VALIDATION, `Chromium is not installed. Run: ${BROWSER_INSTALL_HINT}`);
    }
    throw e;
  }

  const { summary } = report;
  const data = {
    passed: report.passed,
    failOn: report.failOn,
    outDir: outRel,
    reportJson: path.join(outRel, 'report.json'),
    reportMd: path.join(outRel, 'report.md'),
    renders: report.renders.length,
    summary,
    findings: report.findings,
    ...(report.gifs ? { gifs: report.gifs.map((g) => path.join(outRel, g.file)) } : {}),
  };

  if (!json) {
    logHuman('');
    const failedLoads = report.renders.filter((r) => r.error || (r.status ?? 0) >= 400).length;
    if (failedLoads === report.renders.length && report.renders.length > 0) {
      logHuman(pc.yellow(`  No page loaded. Is the app running at ${options.baseUrl.href}?`));
    }
    const headline = `${plural(summary.errors, 'error')}, ${plural(summary.warnings, 'warning')} in ${plural(report.renders.length, 'render')}`;
    logHuman(report.passed ? pc.green(pc.bold(`  ✓ ${headline}`)) : pc.red(pc.bold(`  ✗ ${headline}`)));
    logHuman(pc.dim(`  Report: ${data.reportMd} (and report.json, screenshots in ${path.join(outRel, 'shots')})`));
    if (report.gifs?.length) logHuman(pc.dim(`  GIFs: ${path.join(outRel, 'gifs')} (${plural(report.gifs.length, 'flipbook')})`));
    logHuman('');
  }

  if (report.passed) return data;
  const failing = report.findings.filter((f) => (report.failOn === 'warning' ? true : f.severity === 'error')).length;
  return new CommandFailure(EXIT_ERROR, `${plural(failing, 'finding')} at or above ${report.failOn}`, data);
}
