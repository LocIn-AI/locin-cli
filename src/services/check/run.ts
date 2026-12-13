import * as fs from 'node:fs';
import * as path from 'node:path';
import type { BrowserContext, BrowserType, Page } from 'playwright';
import { analyzeScan, atOrAbove, sourceTextSet, summarize, type DraftFinding, type Finding, type Severity } from './analyze';
import { buildPageUrl, describeLocaleParam, pageSlug, type LocaleParam, type Viewport } from './options';
import { scanPage, type PageScan, type Rect } from './pageScript';
import { writeFlipbooks } from './gif';
import { renderMarkdown, type CheckReport, type GifRecord, type RenderRecord } from './report';

export type CheckRunOptions = {
  baseUrl: URL;
  pages: string[];
  locales: string[];
  sourceLocale: string;
  localeParam: LocaleParam;
  viewports: Viewport[];
  authState: string | null;
  outDir: string;
  failOn: Severity;
  ignoreSelectors: string[];
  ignoreWords: string[];
  timeoutMs: number;
  waitFor: string | null;
  waitMs: number;
  highlights: boolean;
  /** Scroll to the bottom and back before checking, so lazy and on-scroll content renders. */
  scroll: boolean;
  /** Write one GIF flipbook per page × viewport (`--gif`), this many pixels wide at most. */
  gif: { width: number } | null;
  version: string;
  log: (line: string) => void;
};

const MAX_HIGHLIGHTS_PER_RENDER = 25;
const MAX_ITEMS = 5000;

function errorMessage(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).split('\n')[0];
}

async function newContext(browser: Awaited<ReturnType<BrowserType['launch']>>, opts: CheckRunOptions, locale: string, viewport: Viewport) {
  const base = {
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    storageState: opts.authState ?? undefined,
    extraHTTPHeaders: opts.localeParam.kind === 'header' ? { 'Accept-Language': locale } : undefined,
  };
  let context: BrowserContext;
  try {
    context = await browser.newContext({ ...base, locale });
  } catch {
    // Chromium rejects some codes as a browser locale; the locale param still applies.
    context = await browser.newContext(base);
  }
  if (opts.localeParam.kind === 'cookie') {
    await context.addCookies([{ name: opts.localeParam.name, value: locale, url: opts.baseUrl.origin }]);
  }
  return context;
}

async function settle(page: Page, opts: CheckRunOptions) {
  await page.waitForLoadState('networkidle', { timeout: Math.min(opts.timeoutMs, 10_000) }).catch(() => undefined);
  await page.evaluate(() => (document.fonts ? document.fonts.ready.then(() => true) : true)).catch(() => undefined);
  if (opts.waitFor) await page.waitForSelector(opts.waitFor, { timeout: opts.timeoutMs });
  if (opts.scroll) {
    await page
      .evaluate(async () => {
        const step = Math.max(200, Math.floor(window.innerHeight * 0.8));
        for (let i = 0; i < 40 && window.scrollY + window.innerHeight < document.documentElement.scrollHeight; i++) {
          window.scrollBy(0, step);
          await new Promise((r) => setTimeout(r, 60));
        }
        window.scrollTo(0, 0);
        await new Promise((r) => setTimeout(r, 150));
      })
      .catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => undefined);
  }
  if (opts.waitMs > 0) await page.waitForTimeout(opts.waitMs);
}

/** Draws a red box over each rect, screenshots the area around it, then removes the boxes. */
async function writeHighlights(page: Page, scan: PageScan, items: Array<{ rect: Rect; file: string }>): Promise<Set<string>> {
  const written = new Set<string>();
  if (!items.length) return written;
  await page.evaluate((rects: Rect[]) => {
    for (const r of rects) {
      const d = document.createElement('div');
      d.setAttribute('data-locin-highlight', '');
      Object.assign(d.style, {
        position: 'absolute',
        left: `${r.x - 3}px`,
        top: `${r.y - 3}px`,
        width: `${r.width + 6}px`,
        height: `${r.height + 6}px`,
        border: '3px solid #e5131d',
        boxSizing: 'border-box',
        zIndex: '2147483647',
        pointerEvents: 'none',
      });
      document.documentElement.appendChild(d);
    }
  }, items.map((i) => i.rect));
  for (const { rect, file } of items) {
    const x = Math.max(0, Math.floor(rect.x - 40));
    const y = Math.max(0, Math.floor(rect.y - 40));
    const width = Math.min(Math.ceil(rect.width + 80), scan.documentWidth - x);
    const height = Math.min(Math.ceil(rect.height + 80), scan.documentHeight - y, 1200);
    if (width < 1 || height < 1) continue;
    try {
      await page.screenshot({ path: file, clip: { x, y, width, height }, fullPage: true, animations: 'disabled' });
      written.add(file);
    } catch {
      /* leave this finding without a highlight */
    }
  }
  await page.evaluate(() => document.querySelectorAll('[data-locin-highlight]').forEach((n) => n.remove())).catch(() => undefined);
  return written;
}

export async function runCheck(chromium: BrowserType, opts: CheckRunOptions): Promise<CheckReport> {
  const shotsDir = path.join(opts.outDir, 'shots');
  fs.rmSync(shotsDir, { recursive: true, force: true });
  fs.rmSync(path.join(opts.outDir, 'gifs'), { recursive: true, force: true });
  for (const f of ['report.json', 'report.md']) fs.rmSync(path.join(opts.outDir, f), { force: true });
  fs.mkdirSync(path.join(shotsDir, 'highlights'), { recursive: true });

  const locales = [opts.sourceLocale, ...opts.locales.filter((l) => l !== opts.sourceLocale)];
  const ignoreWords = new Set(opts.ignoreWords.map((w) => w.toLowerCase()));
  const sourceTexts = new Map<string, Set<string>>();
  const findings: Finding[] = [];
  const renders: RenderRecord[] = [];
  let seq = 0;

  const browser = await chromium.launch({ headless: true });
  try {
    for (const viewport of opts.viewports) {
      for (const locale of locales) {
        const context = await newContext(browser, opts, locale, viewport);
        const page = await context.newPage();
        page.setDefaultTimeout(opts.timeoutMs);
        try {
          for (const pagePath of opts.pages) {
            const url = buildPageUrl(opts.baseUrl, pagePath, locale, opts.localeParam);
            const ctx = { page: pagePath, locale, viewport: viewport.label, url };
            const shotRel = `shots/${pageSlug(pagePath)}.${locale}.${viewport.label}.png`;
            const record: RenderRecord = { ...ctx, status: null, screenshot: null, error: null, findings: 0 };
            renders.push(record);

            let drafts: DraftFinding[] = [];
            let scan: PageScan | null = null;
            try {
              const response = await page.goto(url, { waitUntil: 'load', timeout: opts.timeoutMs });
              record.status = response?.status() ?? null;
              await settle(page, opts);
            } catch (e) {
              record.error = errorMessage(e);
            }

            try {
              await page.screenshot({ path: path.join(opts.outDir, shotRel), fullPage: true, animations: 'disabled' });
              record.screenshot = shotRel;
            } catch {
              /* a page that failed to load may not screenshot either */
            }

            if (!record.error && !(record.status != null && record.status >= 400)) {
              try {
                scan = await page.evaluate(scanPage, { ignoreSelectors: opts.ignoreSelectors, maxItems: MAX_ITEMS });
              } catch (e) {
                record.error = `page could not be checked: ${errorMessage(e)}`;
              }
            }
            if (!scan) {
              const why = record.error ?? `HTTP ${record.status}`;
              drafts = [{ check: 'page-load', severity: 'error', message: `Page failed to load: ${why}`, selector: '', text: '', rect: null }];
            } else {
              const key = `${pagePath}|${viewport.label}`;
              if (locale === opts.sourceLocale) sourceTexts.set(key, sourceTextSet(scan.items));
              drafts = analyzeScan(scan, { locale, sourceLocale: opts.sourceLocale, sourceTexts: sourceTexts.get(key) ?? null, ignoreWords });
            }

            const highlightJobs: Array<{ rect: Rect; file: string }> = [];
            const renderFindings: Finding[] = [];
            for (const d of drafts) {
              const id = `F${String(++seq).padStart(3, '0')}`;
              let highlight: string | null = null;
              if (opts.highlights && scan && d.rect && highlightJobs.length < MAX_HIGHLIGHTS_PER_RENDER) {
                highlight = `shots/highlights/${id}.png`;
                highlightJobs.push({ rect: d.rect, file: path.join(opts.outDir, highlight) });
              }
              renderFindings.push({ ...d, ...ctx, id, screenshot: record.screenshot, highlight });
            }
            const written = scan ? await writeHighlights(page, scan, highlightJobs) : new Set<string>();
            for (const f of renderFindings) {
              if (f.highlight && !written.has(path.join(opts.outDir, f.highlight))) f.highlight = null;
            }
            findings.push(...renderFindings);
            record.findings = drafts.length;

            const errors = drafts.filter((d) => d.severity === 'error').length;
            const warnings = drafts.length - errors;
            const status = record.error ? `failed: ${record.error}` : `${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`;
            opts.log(`${locale.padEnd(6)} ${viewport.label.padEnd(9)} ${pagePath}  ${status}`);
          }
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }

  let gifs: GifRecord[] | undefined;
  if (opts.gif) {
    gifs = writeFlipbooks({
      outDir: opts.outDir,
      pages: opts.pages,
      viewports: opts.viewports,
      locales,
      sourceLocale: opts.sourceLocale,
      renders,
      findings,
      width: opts.gif.width,
      log: opts.log,
    });
  }

  const summary = summarize(findings);
  const passed = !findings.some((f) => atOrAbove(f.severity, opts.failOn));
  const report: CheckReport = {
    tool: 'locin check',
    version: opts.version,
    generatedAt: new Date().toISOString(),
    baseUrl: opts.baseUrl.href,
    sourceLocale: opts.sourceLocale,
    localeParam: describeLocaleParam(opts.localeParam),
    pages: opts.pages,
    locales,
    viewports: opts.viewports.map((v) => v.label),
    failOn: opts.failOn,
    passed,
    summary,
    renders,
    findings,
    ...(gifs ? { gifs } : {}),
  };
  fs.writeFileSync(path.join(opts.outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(path.join(opts.outDir, 'report.md'), renderMarkdown(report));
  return report;
}
