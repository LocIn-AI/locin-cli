// DOM checks in a real Chromium (via Playwright), plus an end-to-end run of the built
// CLI against the fixture app in test/fixtures/check-app. Skipped when Playwright or
// its Chromium is not installed (`npx playwright install chromium`).
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadChromium } from '../src/services/check/playwright';
import { scanPage, type PageScan } from '../src/services/check/pageScript';
import { decodePng } from '../src/services/check/png';
import { readGif } from './helpers/images';

const CLI = path.resolve(__dirname, '../dist/index.js');
const FIXTURE_APP = path.resolve(__dirname, 'fixtures/check-app');

async function launch(): Promise<Browser | null> {
  try {
    return await loadChromium().chromium.launch({ headless: true });
  } catch {
    return null;
  }
}

const browser = await launch();
const describeBrowser = describe.skipIf(!browser);

let page: Page;
beforeAll(async () => {
  if (browser) page = await (await browser.newContext({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 })).newPage();
});
afterAll(async () => {
  await browser?.close();
});

async function scanHtml(body: string, opts: { ignore?: string[]; width?: number } = {}): Promise<PageScan> {
  await page.setViewportSize({ width: opts.width ?? 800, height: 600 });
  await page.setContent(`<!doctype html><html lang="de"><head><style>body{margin:0;font:16px/1.4 Arial,sans-serif}</style></head><body>${body}</body></html>`);
  return page.evaluate(scanPage, { ignoreSelectors: opts.ignore ?? [], maxItems: 1000 });
}

const checks = (s: PageScan) => s.issues.map((i) => i.check);

describeBrowser('scanPage: text clipped by overflow hidden', () => {
  it('flags a fixed-width button that cuts its label', async () => {
    const s = await scanHtml('<button id="b" style="width:80px;white-space:nowrap;overflow:hidden">Änderungen speichern</button>');
    expect(s.issues).toHaveLength(1);
    expect(s.issues[0]).toMatchObject({ check: 'text-clipped', selector: '#b', axis: 'x' });
    expect(s.issues[0].overflowPx).toBeGreaterThan(20);
  });

  it('reports each button that clips its label, including a span inside a flex button', async () => {
    const s = await scanHtml(
      '<style>button{width:150px;white-space:nowrap;overflow:hidden;padding:8px 12px;font:16px Arial}.flex{display:flex}</style>' +
        '<button id="plain">Änderungen speichern</button>' +
        '<button id="flex" class="flex"><span>Änderungen speichern</span></button>' +
        '<button id="save" class="flex"><span id="label" style="min-width:0">Änderungen speichern</span></button>' +
        '<button id="fits" class="flex"><span>Speichern</span></button>',
    );
    expect(s.issues).toHaveLength(3);
    expect(s.issues).toMatchObject([
      { check: 'text-clipped', selector: '#plain', axis: 'x' },
      { check: 'text-clipped', selector: '#flex', axis: 'x' },
      { check: 'text-clipped', selector: '#save', axis: 'x' },
    ]);
  });

  it('keeps independent truncation and overflow findings on flex labels', async () => {
    const s = await scanHtml(
      '<style>button{display:flex;width:150px;white-space:nowrap;overflow:hidden;font:16px Arial;text-align:left}</style>' +
        '<button><span id="ellipsis" style="overflow:hidden;text-overflow:ellipsis">Änderungen speichern</span></button>' +
        '<button id="other"><span id="short" style="width:10px">OK</span><span>Änderungen speichern</span></button>',
    );
    expect(s.issues).toMatchObject([
      { check: 'text-truncated', selector: '#ellipsis', axis: 'x' },
      { check: 'text-clipped', selector: '#other', axis: 'x' },
      { check: 'text-overflow', selector: '#short', axis: 'x' },
    ]);
  });

  it('leaves hidden, ignored, positioned and independently scrolling flex children out of the label', async () => {
    const s = await scanHtml(
      '<style>button{display:inline-flex;position:relative;width:80px;white-space:nowrap;overflow:hidden}</style>' +
        '<button><span style="opacity:0">Änderungen speichern</span></button>' +
        '<button><span class="skip">Änderungen speichern</span></button>' +
        '<button><span style="position:absolute">Änderungen speichern</span></button>' +
        '<button><span style="overflow:auto">Änderungen speichern</span></button>',
      { ignore: ['.skip'] },
    );
    expect(s.issues).toEqual([]);
  });

  it('measures only visible, non-ignored text nested inside a flex label', async () => {
    const s = await scanHtml(
      '<style>button{display:flex;width:150px;white-space:nowrap;overflow:hidden;padding:8px 12px;font:16px Arial}</style>' +
        '<button id="hidden"><span><b style="opacity:0">Änderungen speichern</b></span></button>' +
        '<button id="ignored"><span><b class="skip">Änderungen speichern</b></span></button>' +
        '<button id="fits"><span style="min-width:0">OK<b class="skip">Änderungen speichern</b></span></button>' +
        '<button id="visible"><span><i style="display:contents"><b>Änderungen speichern</b></i></span></button>',
      { ignore: ['.skip'] },
    );
    expect(s.issues).toMatchObject([{ check: 'text-clipped', selector: '#visible', axis: 'x' }]);
  });

  it('flags text cut vertically by a fixed height', async () => {
    const s = await scanHtml('<div id="d" style="width:120px;height:20px;overflow:hidden">Eine sehr lange Beschreibung, die umbricht</div>');
    expect(s.issues).toMatchObject([{ check: 'text-clipped', axis: 'y' }]);
  });

  it('does not flag text that fits', async () => {
    const s = await scanHtml('<button style="width:200px;white-space:nowrap;overflow:hidden">Speichern</button>');
    expect(s.issues).toEqual([]);
  });

  it('does not flag screen-reader-only text', async () => {
    const s = await scanHtml('<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap">Zum Inhalt springen und noch mehr Text</span>');
    expect(s.issues).toEqual([]);
  });

  it('does not flag scroll containers (overflow auto)', async () => {
    const s = await scanHtml('<div style="width:80px;white-space:nowrap;overflow:auto">Änderungen speichern und weiter</div>');
    expect(s.issues).toEqual([]);
  });
});

describeBrowser('scanPage: text spilling out of its box', () => {
  it('flags a label wider than a fixed-width button (overflow visible)', async () => {
    const s = await scanHtml('<button class="cta" style="width:120px;white-space:nowrap">Jetzt kostenlos registrieren</button>');
    expect(s.issues).toMatchObject([{ check: 'text-overflow', selector: 'body > button.cta' }]);
  });

  it('measures inline children, not the element alone', async () => {
    const s = await scanHtml('<button id="b" style="width:120px;white-space:nowrap"><span>Jetzt kostenlos registrieren</span></button>');
    expect(checks(s)).toEqual(['text-overflow']);
  });

  it('ignores absolutely positioned decorations outside the box', async () => {
    const s = await scanHtml('<div style="position:relative;width:200px">Neu<span style="position:absolute;left:190px;display:block;width:40px;height:10px;background:red"></span></div>');
    expect(s.issues).toEqual([]);
  });
});

describeBrowser('scanPage: ellipsis and line-clamp truncation', () => {
  it('flags an ellipsis that actually truncates', async () => {
    const s = await scanHtml('<div id="t" style="width:150px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Ihre Testphase endet in 14 Tagen</div>');
    expect(s.issues).toMatchObject([{ check: 'text-truncated', selector: '#t', axis: 'x' }]);
  });

  it('does not flag an ellipsis style on text that fits', async () => {
    const s = await scanHtml('<div style="width:300px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Kurz</div>');
    expect(s.issues).toEqual([]);
  });

  it('flags a line clamp that hides lines', async () => {
    const s = await scanHtml('<p style="width:120px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">Eins zwei drei vier fünf sechs sieben acht neun zehn elf zwölf</p>');
    expect(s.issues).toMatchObject([{ check: 'text-truncated', axis: 'y' }]);
  });
});

describeBrowser('scanPage: viewport overflow', () => {
  it('flags an element wider than the viewport, once (outermost)', async () => {
    const s = await scanHtml('<div id="wide" style="width:600px;border:1px solid"><p>Alle Funktionen vergleichen</p></div>', { width: 390 });
    expect(s.horizontalScroll).toBe(true);
    expect(s.issues.filter((i) => i.check === 'viewport-overflow')).toMatchObject([{ selector: '#wide' }]);
  });

  it('does not flag off-canvas menus or content clipped by a carousel', async () => {
    const s = await scanHtml(
      '<style>html,body{overflow-x:hidden}</style>' +
        '<nav style="position:fixed;left:100%;top:0;width:300px">Menü öffnen</nav>' +
        '<div style="width:300px;overflow:hidden;white-space:nowrap"><div style="width:900px">Folie eins Folie zwei Folie drei</div></div>',
      { width: 390 },
    );
    expect(s.issues.filter((i) => i.check === 'viewport-overflow')).toEqual([]);
  });
});

describeBrowser('scanPage: text items for raw-key and untranslated checks', () => {
  it('collects visible text with own text, parent links and flags', async () => {
    const s = await scanHtml(
      '<p id="p">Hallo <b>Welt</b></p>' +
        '<h2>checkout.shipping_title</h2>' +
        '<code>{{name}}</code>' +
        '<span translate="no">LocIn</span>' +
        '<input placeholder="form.email_placeholder">' +
        '<div style="display:none">versteckt</div>' +
        '<div data-skip="1">ignoriert</div>',
      { ignore: ['[data-skip]'] },
    );
    const byText = Object.fromEntries(s.items.map((i) => [i.ownText, i]));
    expect(Object.keys(byText)).toEqual(['Hallo', 'Welt', 'checkout.shipping_title', '{{name}}', 'LocIn', 'form.email_placeholder']);
    expect(byText.Hallo.text).toBe('Hallo Welt');
    expect(byText.Welt.parent).toBe(byText.Hallo.id);
    expect(byText['{{name}}']).toMatchObject({ inCode: true, noTranslate: true });
    expect(byText.LocIn.noTranslate).toBe(true);
    expect(byText['form.email_placeholder'].source).toBe('placeholder');
    expect(s.lang).toBe('de');
  });

  it('reports dir and computed direction for the RTL check', async () => {
    await page.setContent('<!doctype html><html lang="ar" dir="rtl"><body><p>مرحبا</p></body></html>');
    const s = await page.evaluate(scanPage, { ignoreSelectors: [], maxItems: 100 });
    expect(s).toMatchObject({ lang: 'ar', dir: 'rtl', bodyDirection: 'rtl' });
  });
});

// ─── End to end: the built CLI against the fixture app ───

type Run = { code: number | null; stdout: string; stderr: string };
function runCli(args: string[], cwd: string): Promise<Run> {
  return new Promise((resolve) => {
    const env = { ...process.env } as NodeJS.ProcessEnv;
    delete env.CI;
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

describeBrowser('locin pseudo + locin check (built CLI, fixture app)', () => {
  let dir: string;
  let server: Server;
  let url: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locin-check-e2e-'));
    fs.cpSync(FIXTURE_APP, dir, { recursive: true });
    const { startServer } = await import(path.join(dir, 'serve.mjs'));
    server = await startServer(0);
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server?.close();
  });

  it('writes en-XA and ar-XB from the source locale', async () => {
    const r = await runCli(['pseudo', '--rtl', '--json'], dir);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.data.files.map((f: { path: string }) => f.path)).toEqual(['locales/en-XA/translation.json', 'locales/ar-XB/translation.json']);
    const xa = JSON.parse(fs.readFileSync(path.join(dir, 'locales/en-XA/translation.json'), 'utf8'));
    expect(xa.hero.status).toMatch(/^\[Ýöûŕ ţŕîåļ éñðš îñ \{\{days\}\} ðåýš[ ~]+\]$/);
  });

  it('finds the planted bugs, writes report.json/report.md/screenshots, exits 1', async () => {
    const r = await runCli(
      ['check', '--url', url, '--pages', '/,/pricing', '--locales', 'de,ar,en-XA', '--viewport', '1280x800,390x844', '--wait-for', 'body[data-ready]', '--json'],
      dir,
    );
    expect(r.code).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out.ok).toBe(false);
    const report = JSON.parse(fs.readFileSync(path.join(dir, 'locin-check/report.json'), 'utf8'));
    const has = (locale: string, check: string, text?: RegExp) =>
      report.findings.some((f: { locale: string; check: string; text: string; message: string }) => f.locale === locale && f.check === check && (!text || text.test(f.text + f.message)));

    expect(has('de', 'text-overflow', /Jetzt kostenlos registrieren/)).toBe(true);
    expect(has('de', 'text-clipped', /Änderungen speichern/)).toBe(true);
    expect(has('de', 'text-truncated', /Testphase/)).toBe(true);
    expect(has('de', 'raw-key', /checkout\.shipping_title/)).toBe(true);
    expect(has('de', 'untranslated', /prove that every screen/)).toBe(true);
    expect(has('ar', 'rtl-dir')).toBe(true);
    expect(has('en-XA', 'untranslated', /Not externalized.*Made with care/)).toBe(true);
    expect(has('en', 'viewport-overflow')).toBe(true); // the 560px table on a 390px phone
    expect(report.findings.some((f: { locale: string; check: string }) => f.locale === 'en' && f.check !== 'viewport-overflow')).toBe(false);

    expect(report.renders).toHaveLength(2 * 4 * 2);
    for (const render of report.renders) expect(fs.existsSync(path.join(dir, 'locin-check', render.screenshot))).toBe(true);
    const withHighlight = report.findings.filter((f: { highlight: string | null }) => f.highlight);
    expect(withHighlight.length).toBeGreaterThan(5);
    for (const f of withHighlight) expect(fs.existsSync(path.join(dir, 'locin-check', f.highlight))).toBe(true);

    const md = fs.readFileSync(path.join(dir, 'locin-check/report.md'), 'utf8');
    expect(md).toContain('## LocIn check failed');
    expect(md).toContain('| `de` |');
  }, 120_000);

  it('--gif writes one decodable flipbook per page × viewport with red boxes, linked from both reports', async () => {
    const r = await runCli(
      ['check', '--url', url, '--pages', '/,/pricing', '--locales', 'de,ar,en-XA', '--viewport', '1280x800,390x844', '--wait-for', 'body[data-ready]', '--out', 'gif', '--gif', '--json'],
      dir,
    );
    expect(r.code).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out.data.gifs).toEqual(['gif/gifs/index-1280x800.gif', 'gif/gifs/pricing-1280x800.gif', 'gif/gifs/index-390x844.gif', 'gif/gifs/pricing-390x844.gif']);
    const report = JSON.parse(fs.readFileSync(path.join(dir, 'gif/report.json'), 'utf8'));
    expect(report.gifs).toHaveLength(4);

    const desktop = report.gifs.find((g: { file: string }) => g.file === 'gifs/index-1280x800.gif');
    expect(desktop).toMatchObject({ page: '/', viewport: '1280x800', locales: ['en', 'de', 'ar', 'en-XA'], width: 800, height: 500, cropTop: 0 });
    expect(desktop.boxes).toBeGreaterThan(5);
    const info = readGif(fs.readFileSync(path.join(dir, 'gif', desktop.file)));
    expect(info).toMatchObject({ width: 800, height: 500, loop: 0 });
    expect(info.frames.map((f) => f.delayMs)).toEqual([1200, 1200, 1200, 1200]);
    for (const g of report.gifs) expect(g.bytes).toBeLessThan(3 * 1024 * 1024);

    const mobile = report.gifs.find((g: { file: string }) => g.file === 'gifs/index-390x844.gif');
    expect(mobile).toMatchObject({ width: 390, height: 844 }); // never upscaled

    const md = fs.readFileSync(path.join(dir, 'gif/report.md'), 'utf8');
    expect(md).toContain('![/ 1280x800: en, de, ar, en-XA](gifs/index-1280x800.gif)');

    // The screenshots the frames come from decode with the CLI's own PNG reader.
    const shot = decodePng(fs.readFileSync(path.join(dir, 'gif', report.renders[0].screenshot)));
    expect(shot.width).toBe(1280);
  }, 120_000);

  it('passes with exit 0 on the source locale with --fail-on error at desktop width', async () => {
    const r = await runCli(['check', '--url', url, '--pages', '/,/pricing', '--locales', 'en', '--wait-for', 'body[data-ready]', '--out', 'clean', '--json'], dir);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).data.summary.errors).toBe(0);
  }, 60_000);

  it('fails a page that does not load', async () => {
    const r = await runCli(['check', '--url', url, '--pages', '/missing', '--locales', 'en', '--out', 'missing', '--no-highlights', '--json'], dir);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stdout).data.findings[0]).toMatchObject({ check: 'page-load', message: 'Page failed to load: HTTP 404' });
  }, 60_000);
});

describe('locin check argument errors (no browser needed)', () => {
  it('exits 3 without --url', async () => {
    const r = await runCli(['check', '--json'], os.tmpdir());
    expect(r.code).toBe(3);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: false, error: expect.stringMatching(/Missing --url/) });
  });

  it('rejects --omit-source-prefix without a path-prefix locale strategy', async () => {
    const r = await runCli(['check', '--url', 'http://localhost:1', '--omit-source-prefix', '--json'], os.tmpdir());
    expect(r.code).toBe(3);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: false, error: '--omit-source-prefix requires --locale-param path-prefix' });
  });

  it('exits 3 on a bad viewport', async () => {
    const r = await runCli(['check', '--url', 'http://localhost:1', '--viewport', 'big', '--json'], os.tmpdir());
    expect(r.code).toBe(3);
  });
});
