import { describe, expect, it } from 'vitest';
import {
  analyzeScan,
  atOrAbove,
  detectRawKey,
  findUntranslated,
  isTranslatableText,
  sourceTextSet,
  summarize,
  type Finding,
} from '../src/services/check/analyze';
import {
  buildPageUrl,
  OptionError,
  pageSlug,
  parseBaseUrl,
  parseLocaleParam,
  parsePages,
  parseViewports,
} from '../src/services/check/options';
import type { PageScan, TextItem } from '../src/services/check/pageScript';
import { renderMarkdown, REPORT_MARKER, type CheckReport } from '../src/services/check/report';

const item = (id: number, text: string, extra: Partial<TextItem> = {}): TextItem => ({
  id,
  parent: -1,
  selector: `#i${id}`,
  ownText: text,
  text,
  noTranslate: false,
  inCode: false,
  source: 'text',
  rect: { x: 0, y: 0, width: 100, height: 20 },
  ...extra,
});

const scan = (extra: Partial<PageScan> = {}): PageScan => ({
  lang: 'de',
  dir: '',
  bodyDirection: 'ltr',
  viewportWidth: 1280,
  viewportHeight: 800,
  documentWidth: 1280,
  documentHeight: 2000,
  horizontalScroll: false,
  items: [],
  issues: [],
  ...extra,
});

describe('detectRawKey', () => {
  it.each([
    ['checkout.shipping_title', 'i18n key'],
    ['common:nav.home', 'i18n key'],
    ['errors.form.required', 'i18n key'],
    ['status.online', 'i18n key'],
    ['date.today', 'i18n key'],
    ['common:shop.online', 'i18n key'],
    ['errors.form.online', 'i18n key'],
    ['user_name.best', 'i18n key'],
    ['nav.signIn', 'i18n key'],
    ['Hello {{name}}', 'i18next interpolation'],
    ['{count, plural, one {# item} other {# items}}', 'ICU message'],
    ['Uploaded %s files', 'printf placeholder'],
    ['%d items', 'printf placeholder'],
    ['Hi %{user}', 'Ruby placeholder'],
    ['Hallo ⟦0⟧', 'masked placeholder'],
    ['[missing "de.title" translation]', 'missing translation marker'],
    ['$t(common.more)', 'i18next nesting'],
  ])('flags %s', (text, why) => {
    expect(detectRawKey(text)).toBe(why);
  });

  it.each([
    'example.pl',
    'example.top',
    'example.today',
    'example.online',
    'example.best',
    'www.my-shop.online',
    'locin.dev',
    'www.example.com',
    'report.pdf',
    'v1.2.0',
    '3.14',
    'e.g',
    'Save changes',
    '100% sure',
    'Version 2.0 is out.',
    'Node.js',
    'Hello.',
    '',
  ])('does not flag %s', (text) => {
    expect(detectRawKey(text)).toBeNull();
  });
});

describe('isTranslatableText', () => {
  const none = new Set<string>();
  it('needs two real words for real locales', () => {
    expect(isTranslatableText('Made with care in Berlin', none)).toBe(true);
    expect(isTranslatableText('Dashboard', none)).toBe(false);
    expect(isTranslatableText('OK', none)).toBe(false);
    expect(isTranslatableText('42 / 100', none)).toBe(false);
    expect(isTranslatableText('https://locin.dev hello@locin.dev', none)).toBe(false);
  });

  it('ignores brand words', () => {
    expect(isTranslatableText('LocIn GitHub', new Set(['locin', 'github']))).toBe(false);
  });

  it('flags any plain ASCII word in pseudo-locales', () => {
    expect(isTranslatableText('Dashboard', none, true)).toBe(true);
    expect(isTranslatableText('[Ðåšĥƀöåŕð ~~~]', none, true)).toBe(false);
  });
});

describe('findUntranslated', () => {
  it('flags text identical to the source render, once per subtree', () => {
    const items = [
      item(0, 'Translate your app before you release it.'),
      item(1, 'before you release', { parent: 0 }),
      item(2, 'Jetzt registrieren'),
      item(3, 'Made with care in Berlin', { noTranslate: true }),
    ];
    const source = sourceTextSet([item(0, 'Translate your app before you release it.'), item(1, 'before you release'), item(2, 'Sign up'), item(3, 'Made with care in Berlin')]);
    const out = findUntranslated(items, source, { ignoreWords: new Set(), pseudo: false });
    expect(out.map((i) => i.id)).toEqual([0]);
  });
});

describe('analyzeScan', () => {
  const base = { sourceLocale: 'en', ignoreWords: new Set<string>() };

  it('turns layout issues, raw keys and untranslated text into findings', () => {
    const s = scan({
      items: [item(0, 'checkout.shipping_title'), item(1, 'Made with care in Berlin'), item(2, '{{name}}', { inCode: true, noTranslate: true })],
      issues: [{ check: 'text-overflow', selector: 'button.cta', text: 'Jetzt kostenlos registrieren', rect: { x: 1, y: 2, width: 150, height: 30 }, overflowPx: 53.2, axis: 'x' }],
    });
    const out = analyzeScan(s, { ...base, locale: 'de', sourceTexts: new Set(['made with care in berlin']) });
    expect(out.map((f) => [f.check, f.severity])).toEqual([
      ['text-overflow', 'error'],
      ['raw-key', 'error'],
      ['untranslated', 'warning'],
    ]);
    expect(out[0].message).toBe('Text spills 53px out of its box');
  });

  it('flags a right-to-left locale rendered left-to-right, and a wrong lang', () => {
    const out = analyzeScan(scan({ lang: 'en' }), { ...base, locale: 'ar', sourceTexts: null });
    expect(out.map((f) => f.check)).toEqual(['rtl-dir', 'lang-mismatch']);
    expect(analyzeScan(scan({ lang: 'ar', dir: 'rtl' }), { ...base, locale: 'ar', sourceTexts: null })).toEqual([]);
    expect(analyzeScan(scan({ lang: 'ar', bodyDirection: 'rtl' }), { ...base, locale: 'ar-XB', sourceTexts: null })).toEqual([]);
  });

  it('flags a page-level horizontal scroll with no culprit element', () => {
    const out = analyzeScan(scan({ horizontalScroll: true, documentWidth: 1400 }), { ...base, locale: 'de', sourceTexts: null });
    expect(out[0]).toMatchObject({ check: 'viewport-overflow', severity: 'error', selector: 'html' });
  });

  it('labels hardcoded text in a pseudo-locale as not externalized', () => {
    const out = analyzeScan(scan({ lang: 'en-XA', items: [item(0, 'Pricing')] }), { ...base, locale: 'en-XA', sourceTexts: new Set(['pricing']) });
    expect(out).toHaveLength(1);
    expect(out[0].message).toMatch(/^Not externalized/);
  });

  it('does not compare the source locale with itself', () => {
    const out = analyzeScan(scan({ lang: 'en', items: [item(0, 'Made with care in Berlin')] }), { ...base, locale: 'en', sourceTexts: new Set(['made with care in berlin']) });
    expect(out).toEqual([]);
  });
});

describe('thresholds', () => {
  it('fails on errors only by default, on both with --fail-on warning', () => {
    expect(atOrAbove('error', 'error')).toBe(true);
    expect(atOrAbove('warning', 'error')).toBe(false);
    expect(atOrAbove('warning', 'warning')).toBe(true);
  });
});

describe('options', () => {
  it('parses viewports', () => {
    expect(parseViewports(undefined)).toEqual([{ width: 1280, height: 800, label: '1280x800' }]);
    expect(parseViewports('1280x800,390x844').map((v) => v.label)).toEqual(['1280x800', '390x844']);
    expect(() => parseViewports('wide')).toThrow(OptionError);
  });

  it('parses --locale-param', () => {
    expect(parseLocaleParam(undefined)).toEqual({ kind: 'query', name: 'lng' });
    expect(parseLocaleParam('query:locale')).toEqual({ kind: 'query', name: 'locale' });
    expect(parseLocaleParam('path-prefix')).toEqual({ kind: 'path-prefix' });
    expect(parseLocaleParam('cookie:NEXT_LOCALE')).toEqual({ kind: 'cookie', name: 'NEXT_LOCALE' });
    expect(parseLocaleParam('header')).toEqual({ kind: 'header' });
    expect(parseLocaleParam('none')).toEqual({ kind: 'none' });
    expect(() => parseLocaleParam('cookie')).toThrow(OptionError);
    expect(() => parseLocaleParam('subdomain')).toThrow(OptionError);
  });

  it('builds page URLs for every locale strategy', () => {
    const base = parseBaseUrl('http://localhost:3000');
    expect(buildPageUrl(base, '/pricing', 'de', { kind: 'query', name: 'lng' })).toBe('http://localhost:3000/pricing?lng=de');
    expect(buildPageUrl(base, '/pricing?plan=pro', 'de', { kind: 'query', name: 'lng' })).toBe('http://localhost:3000/pricing?plan=pro&lng=de');
    expect(buildPageUrl(base, '/', 'ja', { kind: 'path-prefix' })).toBe('http://localhost:3000/ja');
    expect(buildPageUrl(base, '/pricing', 'ja', { kind: 'path-prefix' })).toBe('http://localhost:3000/ja/pricing');
    expect(buildPageUrl(base, '/pricing', 'ja', { kind: 'cookie', name: 'x' })).toBe('http://localhost:3000/pricing');
    const sub = parseBaseUrl('https://example.com/app/');
    expect(buildPageUrl(sub, '/settings', 'de', { kind: 'path-prefix' })).toBe('https://example.com/app/de/settings');
    expect(buildPageUrl(sub, '/settings', 'de', { kind: 'header' })).toBe('https://example.com/app/settings');
  });

  it('omits only the configured source locale prefix when opted in', () => {
    const base = parseBaseUrl('https://example.com');
    const param = parseLocaleParam('path-prefix', 'fr');
    expect(buildPageUrl(base, '/pricing', 'fr', param)).toBe('https://example.com/pricing');
    expect(buildPageUrl(base, '/pricing', 'de', param)).toBe('https://example.com/de/pricing');
    expect(buildPageUrl(base, '/', 'fr', param)).toBe('https://example.com/');
    expect(buildPageUrl(base, '/', 'de', param)).toBe('https://example.com/de');
    expect(buildPageUrl(base, '/pricing', 'fr', parseLocaleParam('path-prefix'))).toBe('https://example.com/fr/pricing');
  });

  it('preserves nested base paths and queries when omitting the source prefix', () => {
    const base = parseBaseUrl('https://example.com/app/?shared=1');
    const param = parseLocaleParam('path', 'fr');
    expect(buildPageUrl(base, '/', 'fr', param)).toBe('https://example.com/app/?shared=1');
    expect(buildPageUrl(base, '/pricing?plan=pro', 'fr', param)).toBe('https://example.com/app/pricing?plan=pro');
    expect(buildPageUrl(base, '/pricing?plan=pro', 'de', param)).toBe('https://example.com/app/de/pricing?plan=pro');
  });

  it('rejects omitting the source prefix with non-path strategies', () => {
    expect(() => parseLocaleParam('query:lng', 'fr')).toThrow(OptionError);
    expect(() => parseLocaleParam('none', 'fr')).toThrow(OptionError);
  });

  it('validates --url', () => {
    expect(() => parseBaseUrl(undefined)).toThrow(/Missing --url/);
    expect(() => parseBaseUrl('not a url')).toThrow(OptionError);
    expect(() => parseBaseUrl('file:///etc/passwd')).toThrow(OptionError);
  });

  it('merges --pages and a pages file, deduplicated', () => {
    expect(parsePages(undefined, null)).toEqual(['/']);
    expect(parsePages('/,pricing', '# pages\n/pricing\n/about  # team\n\n')).toEqual(['/', '/pricing', '/about']);
  });

  it('makes file-safe page slugs', () => {
    expect(pageSlug('/')).toBe('index');
    expect(pageSlug('/pricing?plan=pro')).toBe('pricing-plan-pro');
  });
});

describe('renderMarkdown', () => {
  const finding = (n: number, extra: Partial<Finding> = {}): Finding => ({
    id: `F${n}`,
    page: '/',
    locale: 'de',
    viewport: '1280x800',
    url: 'http://x/?lng=de',
    check: 'text-overflow',
    severity: 'error',
    message: 'Text spills 53px out of its box',
    selector: 'button.cta',
    text: 'Jetzt | <b>',
    rect: null,
    screenshot: 'shots/index.de.1280x800.png',
    highlight: `shots/highlights/F${n}.png`,
    ...extra,
  });
  const report = (findings: Finding[]): CheckReport => ({
    tool: 'locin check',
    version: '1.2.0',
    generatedAt: '2026-12-14T00:00:00.000Z',
    baseUrl: 'http://localhost:4173/',
    sourceLocale: 'en',
    localeParam: 'query:lng',
    pages: ['/'],
    locales: ['en', 'de'],
    viewports: ['1280x800'],
    failOn: 'error',
    passed: findings.every((f) => f.severity !== 'error'),
    summary: summarize(findings),
    renders: [],
    findings,
  });

  it('has the comment marker, a per-locale table and one line per finding', () => {
    const md = renderMarkdown(report([finding(1), finding(2, { check: 'untranslated', severity: 'warning', message: 'Same | text' })]));
    expect(md.startsWith(REPORT_MARKER)).toBe(true);
    expect(md).toContain('## LocIn check failed: 1 error, 1 warning');
    expect(md).toContain('| Locale | Errors | Warnings | Overflow | Untranslated |');
    expect(md).toContain('| `de` | 1 | 1 | 1 | 1 |');
    expect(md).toContain('| `en` | 0 | 0 | 0 | 0 |');
    expect(md).toContain('- **error** text-overflow · `de` `/` 1280x800 `button.cta`: Text spills 53px out of its box · `shots/highlights/F1.png`');
    expect(md).toContain('Same \\| text');
  });

  it('caps the finding lines', () => {
    const md = renderMarkdown(report(Array.from({ length: 70 }, (_, i) => finding(i))), 60);
    expect(md.match(/^- \*\*error\*\*/gm)).toHaveLength(60);
    expect(md).toContain('… and 10 more in `report.json`');
  });

  it('says so when there is nothing to report', () => {
    expect(renderMarkdown(report([]))).toContain('No findings.');
  });

  it('embeds --gif flipbooks with findings as relative images before the finding list', () => {
    const gif = (page: string) => ({
      page, viewport: '1280x800', file: `gifs/${page === '/' ? 'index' : 'pricing'}-1280x800.gif`, locales: ['en', 'de'], omittedLocales: [],
      width: 800, height: 500, bytes: 1000, cropTop: 0, boxes: 1, boxesOutsideFrame: 0,
    });
    const md = renderMarkdown({ ...report([finding(1)]), pages: ['/', '/pricing'], gifs: [gif('/'), gif('/pricing')] });
    expect(md).toContain('**/** · 1280x800 · `en` → `de`');
    expect(md).toContain('![/ 1280x800: en, de](gifs/index-1280x800.gif)');
    expect(md).toContain('No findings: `gifs/pricing-1280x800.gif`');
    expect(md.indexOf('### Flipbooks')).toBeLessThan(md.indexOf('### Findings'));
    expect(renderMarkdown(report([finding(1)]))).not.toContain('Flipbooks');
  });
});
