import { describe, expect, it, vi } from 'vitest';
import { checkCommand } from '../src/commands/check';
import { buildPageUrl } from '../src/services/check/options';
import { runCheck } from '../src/services/check/run';

vi.mock('../src/services/fs/config', () => ({
  readCliConfig: async () => ({ sourceLanguage: 'fr', targetLanguages: ['de'] }),
}));
vi.mock('../src/services/check/playwright', () => ({ loadChromium: () => ({ chromium: {} }) }));
vi.mock('../src/services/check/run', () => ({
  runCheck: vi.fn(async () => ({ passed: true, summary: { errors: 0, warnings: 0 }, renders: [], findings: [] })),
}));

describe('check command source prefix option', () => {
  it('uses the configured source locale and keeps target URLs prefixed', async () => {
    await checkCommand({ url: 'https://example.com/app', 'locale-param': 'path-prefix', 'omit-source-prefix': true, pages: '/pricing?plan=pro' });
    const [, opts] = vi.mocked(runCheck).mock.calls.at(-1)!;
    expect(opts.sourceLocale).toBe('fr');
    expect(buildPageUrl(opts.baseUrl, opts.pages[0], 'fr', opts.localeParam)).toBe('https://example.com/app/pricing?plan=pro');
    expect(buildPageUrl(opts.baseUrl, opts.pages[0], 'de', opts.localeParam)).toBe('https://example.com/app/de/pricing?plan=pro');
  });

  it('keeps source prefixes by default and respects an explicit source locale', async () => {
    await checkCommand({ url: 'https://example.com', 'locale-param': 'path-prefix', 'source-locale': 'ja' });
    const [, normal] = vi.mocked(runCheck).mock.calls.at(-1)!;
    expect(buildPageUrl(normal.baseUrl, '/', 'ja', normal.localeParam)).toBe('https://example.com/ja');
    await checkCommand({ url: 'https://example.com', 'locale-param': 'path-prefix', 'omit-source-prefix': true, 'source-locale': 'ja' });
    const [, opts] = vi.mocked(runCheck).mock.calls.at(-1)!;
    expect(buildPageUrl(opts.baseUrl, '/', 'ja', opts.localeParam)).toBe('https://example.com/');
    expect(buildPageUrl(opts.baseUrl, '/', 'fr', opts.localeParam)).toBe('https://example.com/fr');
  });
});
