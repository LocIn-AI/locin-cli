import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractPlaceholders, parseIcuBlocks } from '../src/services/l10n/placeholders';
import {
  isPseudoLocalized,
  isRtlLanguage,
  pseudoLocalize,
  pseudoLocalizeResource,
  pseudoModeFor,
} from '../src/services/l10n/pseudo';
import { resolvePseudoTargets } from '../src/commands/pseudo';

const CORPUS = [
  'Save changes',
  'Hello {{name}}, welcome back!',
  'Hello {{- name}} and {{count, number}}',
  'You have {count} new messages',
  '{count, plural, one {# item for {name}} other {# items for {name}}}',
  '{gender, select, male {He replied} female {She replied} other {They replied}}',
  '{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}} place',
  'Due {d, date, short} at {t, time}',
  '%s uploaded %d files (%1$s, %.2f%%)',
  'Hi %{user}, your code is %{code}',
  'Click <a href="/docs" class="x">here</a> or <b>there</b><br/>',
  'Welcome :name to :team',
  '100% sure &amp; ready&nbsp;now',
  'See $t(common.more) for details',
  'Only ⟦0⟧ masks stay',
  'Ünïcödé already, ok',
  '   padded   ',
];

const placeholderTexts = (s: string) => extractPlaceholders(s).map((t) => t.text);

describe('pseudoLocalize (accent, en-XA)', () => {
  it.each(CORPUS)('keeps every placeholder exactly: %s', (source) => {
    const out = pseudoLocalize(source);
    expect(placeholderTexts(out)).toEqual(placeholderTexts(source));
  });

  it.each(CORPUS)('keeps ICU plural/select structure: %s', (source) => {
    const strip = (blocks: ReturnType<typeof parseIcuBlocks>) => blocks.map((b) => ({ arg: b.arg, type: b.type, selectors: b.selectors, wellFormed: b.wellFormed }));
    expect(strip(parseIcuBlocks(pseudoLocalize(source)))).toEqual(strip(parseIcuBlocks(source)));
  });

  it.each(CORPUS)('is idempotent: %s', (source) => {
    const once = pseudoLocalize(source);
    expect(pseudoLocalize(once)).toBe(once);
    expect(isPseudoLocalized(once)).toBe(source.trim().length > 0);
  });

  it('accents letters, wraps in [ ] and grows text by about 40%', () => {
    const out = pseudoLocalize('Save changes');
    expect(out).toMatch(/^\[Šåṽé çĥåñĝéš ~+\]$/);
    for (const s of ['Save changes', 'Translate your app and prove that every screen still works.', 'Professional plan with unlimited projects']) {
      const grown = pseudoLocalize(s);
      expect(grown.length / s.length).toBeGreaterThanOrEqual(1.4);
      expect(grown.length / s.length).toBeLessThan(1.7);
    }
  });

  it('honours a custom expansion', () => {
    const s = 'Professional plan with unlimited projects';
    expect(pseudoLocalize(s, { expansion: 0 }).length).toBeLessThan(pseudoLocalize(s).length);
    expect(pseudoLocalize(s, { expansion: 1 }).length).toBeGreaterThan(pseudoLocalize(s).length);
  });

  it('never accents placeholders, tags, entities or ICU keywords', () => {
    const out = pseudoLocalize('{count, plural, one {# file} other {# files}} in <b>{folder}</b> &amp; %s');
    expect(out).toContain('{count, plural, one {# ƒîļé} other {# ƒîļéš}}');
    expect(out).toContain('<b>{folder}</b>');
    expect(out).toContain('&amp;');
    expect(out).toContain('%s');
  });

  it('leaves empty and whitespace-only strings alone', () => {
    expect(pseudoLocalize('')).toBe('');
    expect(pseudoLocalize('   ')).toBe('   ');
  });

  it('grows long strings with breakable padding (groups of at most 6)', () => {
    const out = pseudoLocalize('a'.repeat(60));
    expect(out).not.toMatch(/~{7,}/);
  });
});

describe('pseudoLocalize (rtl, ar-XB)', () => {
  it.each(CORPUS)('keeps placeholders outside the right-to-left override: %s', (source) => {
    const out = pseudoLocalize(source, { mode: 'rtl' });
    expect(placeholderTexts(out)).toEqual(placeholderTexts(source));
    for (const p of placeholderTexts(source)) {
      // No placeholder sits between an RLO and its PDF.
      const at = out.indexOf(p);
      const before = out.slice(0, at);
      expect(before.split('‮').length).toBe(before.split('‬').length);
    }
  });

  it('wraps text runs in RLO/PDF and is idempotent', () => {
    const out = pseudoLocalize('Save {{n}} changes', { mode: 'rtl' });
    expect(out).toBe('\u200F[\u202ESave\u202C {{n}} \u202Echanges\u202C ~~~~~]\u200F');
    expect(pseudoLocalize(out, { mode: 'rtl' })).toBe(out);
  });
});

describe('locale helpers', () => {
  it('picks the mode from the code', () => {
    expect(pseudoModeFor('en-XA')).toBe('accent');
    expect(pseudoModeFor('ar-XB')).toBe('rtl');
    expect(pseudoModeFor('he')).toBe('rtl');
    expect(pseudoModeFor('qps-ploc')).toBe('accent');
  });

  it('knows right-to-left languages', () => {
    for (const l of ['ar', 'ar-EG', 'he', 'fa-IR', 'ur', 'ar-XB', 'ks-Arab']) expect(isRtlLanguage(l)).toBe(true);
    for (const l of ['en', 'de', 'ja', 'en-XA', 'tr']) expect(isRtlLanguage(l)).toBe(false);
  });
});

describe('pseudoLocalizeResource', () => {
  it('walks nested objects and arrays, keeping non-strings', () => {
    const out = pseudoLocalizeResource({ a: 'Hi', b: { c: ['One {{x}}', 2, true, null] } });
    expect(out).toEqual({ a: '[Ĥî ~]', b: { c: ['[Öñé {{x}} ~]', 2, true, null] } });
  });
});

describe('resolvePseudoTargets', () => {
  it('maps every namespace of a folder-per-language layout', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locin-pseudo-'));
    fs.mkdirSync(path.join(dir, 'locales/en'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'locales/en/translation.json'), '{}');
    fs.writeFileSync(path.join(dir, 'locales/en/common.json'), '{}');
    const { sources, target } = resolvePseudoTargets(path.join(dir, 'locales/en/translation.json'), 'en');
    expect(sources.map((s) => path.basename(s))).toEqual(['common.json', 'translation.json']);
    expect(target('en-XA')).toEqual([path.join(dir, 'locales/en-XA/common.json'), path.join(dir, 'locales/en-XA/translation.json')]);
  });

  it('maps a file-per-language layout', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locin-pseudo-'));
    fs.writeFileSync(path.join(dir, 'en.json'), '{}');
    const { sources, target } = resolvePseudoTargets(path.join(dir, 'en.json'), 'en', path.join(dir, 'out'));
    expect(sources).toEqual([path.join(dir, 'en.json')]);
    expect(target('ar-XB')).toEqual([path.join(dir, 'out/ar-XB.json')]);
  });
});
