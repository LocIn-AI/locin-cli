import { describe, expect, it } from 'vitest';
import { selectSourceFiles } from '../src/services/i18next/sourceFiles';

const DEFAULT = 'locales/en/translation.json';

/** The chosen files, or the reason nothing was chosen. */
function pick(files: string[], source = 'en', configured?: string, targets?: string[]) {
  const res = selectSourceFiles(files, source, configured, targets);
  return res.ok ? res.files : res.message;
}

describe('selectSourceFiles', () => {
  it.each([
    ['one folder per language', ['locales/de/translation.json', DEFAULT, 'locales/fr/translation.json'], [DEFAULT]],
    ['namespaces', ['locales/de/common.json', 'locales/en/common.json', 'locales/en/checkout.json'], ['locales/en/common.json', 'locales/en/checkout.json']],
    ['nested folders', ['public/locales/en/shop/cart.json', 'public/locales/de/shop/cart.json'], ['public/locales/en/shop/cart.json']],
    ['one file per language', ['locales/en.json', 'locales/de.json', 'locales/zh-Hant.json'], ['locales/en.json']],
    ['feature folders', ['src/i18n/cart/en.json', 'src/i18n/cart/de.json'], ['src/i18n/cart/en.json']],
    ['several packages', ['a/locales/en/a.json', 'a/locales/de/a.json', 'b/locales/en/b.json'], ['a/locales/en/a.json', 'b/locales/en/b.json']],
    ['language in the file name', ['locales/common.en.json', 'locales/common.de.json'], ['locales/common.en.json']],
    ['language as a suffix', ['locales/sign_in_en.json', 'locales/sign_in_de.json', 'locales/sign_in_pt_BR.json'], ['locales/sign_in_en.json']],
    ['*.locale.json', ['src/en.locale.json', 'src/de.locale.json'], ['src/en.locale.json']],
    ['pseudo-locales', [DEFAULT, 'locales/en-XA/translation.json', 'locales/ar-XB/translation.json'], [DEFAULT]],
    ['only pseudo-locales next to flat files', ['locales/en.json', 'locales/en-XA.json'], ['locales/en.json']],
    ['a target folder holding a file named after the source', ['locales/en.json', 'locales/de/en.json'], ['locales/en.json']],
    ['a language LocIn does not support', [DEFAULT, 'locales/sk/translation.json', 'locales/fil/translation.json'], [DEFAULT]],
    ['a parent folder that looks like a language', ['packages/it/locales/en/a.json', 'packages/it/locales/de/a.json'], ['packages/it/locales/en/a.json']],
  ])('%s', (_name, files, expected) => {
    expect(pick(files)).toEqual(expected);
  });

  it('keeps single-language projects working, whatever the namespace is called', () => {
    expect(pick(['locales/translation.json', 'locales/nav.json', 'locales/sign-in.json'])).toEqual([
      'locales/translation.json',
      'locales/nav.json',
      'locales/sign-in.json',
    ]);
  });

  it('tells regions and scripts apart', () => {
    expect(pick(['locales/pt/a.json', 'locales/pt-BR/a.json'], 'pt')).toEqual(['locales/pt/a.json']);
    expect(pick(['locales/pt/a.json', 'locales/pt_BR/a.json'], 'pt-BR')).toEqual(['locales/pt_BR/a.json']);
    expect(pick(['locales/en-US/a.json', 'locales/de-DE/a.json'])).toEqual(['locales/en-US/a.json']);
    expect(pick(['locales/zh-Hant/a.json'], 'zh')).toMatch(/No zh .*found zh-hant/);
  });

  it('reports what it left out', () => {
    expect(selectSourceFiles([DEFAULT, 'locales/de/translation.json'], 'en')).toEqual({
      ok: true,
      files: [DEFAULT],
      skipped: ['locales/de/translation.json'],
    });
  });

  it('uses localeOutputPath: outside the usual folders, without a language, and to pick a region', () => {
    expect(pick(['strings/messages.json'], 'en', 'strings/messages.json')).toEqual(['strings/messages.json']);
    expect(pick(['locales/base.json', 'locales/de.json'], 'en', 'locales/base.json')).toEqual(['locales/base.json']);
    expect(pick(['locales/en-US/a.json', 'locales/en-GB/a.json'], 'en', 'locales/en-GB/a.json')).toEqual(['locales/en-GB/a.json']);
    expect(pick(['locales/english/a.json', 'locales/german/a.json'], 'en', 'locales/english/a.json')).toEqual(['locales/english/a.json']);
  });

  it('keeps namespaces whose path names no language once target folders appear', () => {
    const flat = ['locales/translation.json', 'locales/nav.json'];
    const targets = ['locales/de/translation.json', 'locales/de/nav.json'];
    expect(pick([...flat, ...targets], 'en', 'locales/translation.json')).toEqual(flat);
    expect(pick(['locales/nav.json', 'locales/en/common.json', 'locales/de/common.json'])).toEqual(['locales/nav.json', 'locales/en/common.json']);
    // The configured file wins over the one an earlier `flow` generated in the default place.
    expect(pick([...flat, ...targets, DEFAULT], 'en', 'locales/translation.json')).toEqual(flat);
    expect(pick([...flat, DEFAULT], 'en', DEFAULT)).toMatch(/same name \(locales\/translation.json, locales\/en\/translation.json\)/);
    expect(pick(['locales/en.json', 'locales/fil.json'])).toEqual(['locales/en.json']);
  });

  it('does not read a feature folder as a language when the path names a known one', () => {
    expect(pick(['i18n/hr/en.json', 'i18n/hr/de.json', 'i18n/cart/en.json'])).toEqual(['i18n/hr/en.json', 'i18n/cart/en.json']);
    expect(pick(['locales/en.json', 'locales/pt-BR/en.json'])).toEqual(['locales/en.json']);
  });

  it('knows three-letter languages only from the configuration', () => {
    const files = ['locales/base.json', 'locales/fil.json', 'locales/nav.json'];
    expect(pick(files)).toEqual(files);
    expect(pick(files, 'en', 'locales/base.json', ['fil'])).toEqual(['locales/base.json', 'locales/nav.json']);
    expect(pick(files, 'en', undefined, ['fil'])).toMatch(/No en .*found fil/);
    expect(pick(['locales/fil/a.json', 'locales/en/a.json'], 'fil')).toEqual(['locales/fil/a.json']);
    expect(pick(['locales/m_en.json', 'locales/m_fil.json'], 'en', undefined, ['fil'])).toEqual(['locales/m_en.json']);
  });

  it('refuses to guess', () => {
    expect(pick(['locales/en-US/a.json', 'locales/en-GB/a.json'])).toMatch(/more than one en .*en-gb, en-us/);
    expect(pick(['locales/de/a.json', 'locales/fr/a.json'])).toMatch(/No en .*found de, fr/);
    expect(pick(['locales/a.json', 'locales/de/a.json'])).toMatch(/No en .*found de/);
    expect(pick(['locales/english/a.json', 'locales/german/a.json'])).toMatch(/same name/);
    expect(pick(['locales/de/a.json', 'locales/en/a.json'], 'en', 'locales/de/a.json')).toMatch(/localeOutputPath .* is de, but the source language is en/);
  });
});
