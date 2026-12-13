import { describe, expect, it } from 'vitest';
import { parseSubmitInput, chunk } from '../src/services/agent/submitInput';
import { CommandFailure, resolveOutcome } from '../src/cli/output';
import { flowOutcome } from '../src/commands/flow';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { localeDirs, pickSourceDir, readListingDir, resolveMetadataDir, safeEntryPath } from '../src/services/store/fastlane';

describe('parseSubmitInput', () => {
  it('reads { translations } with the sessionId from prepare', () => {
    const input = parseSubmitInput(
      JSON.stringify({ sessionId: 's1', translations: [{ stringId: 3, language: 'de', text: 'Hallo ⟦0⟧' }] }),
    );
    expect(input).toEqual({ sessionId: 's1', translations: [{ stringId: 3, language: 'de', text: 'Hallo ⟦0⟧' }] });
  });

  it('reads a bare array and accepts numeric-string ids', () => {
    const input = parseSubmitInput(JSON.stringify([{ stringId: '7', language: 'fr', text: 'Bonjour' }]));
    expect(input).toEqual({ translations: [{ stringId: 7, language: 'fr', text: 'Bonjour' }], sessionId: undefined });
  });

  it('names the bad entries', () => {
    expect(() =>
      parseSubmitInput(JSON.stringify([{ stringId: 1, language: 'de', text: 'ok' }, { stringId: -1, language: '', text: ' ' }])),
    ).toThrow('Invalid translations: #1: stringId must be a positive integer, language is missing, text is missing or empty');
  });

  it('rejects invalid JSON, the wrong shape and an empty list', () => {
    expect(() => parseSubmitInput('{nope')).toThrow(/not valid JSON/);
    expect(() => parseSubmitInput('{"items": []}')).toThrow(/must be \{ "translations"/);
    expect(() => parseSubmitInput('[]')).toThrow(/no translations/);
  });

  it('chunks', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe('resolveOutcome', () => {
  it('maps a CommandFailure to its exit code and one ok:false result with data', () => {
    expect(resolveOutcome('validate', new CommandFailure(3, 'Validation failed', { passed: false }))).toEqual({
      exitCode: 3,
      json: { ok: false, command: 'validate', error: 'Validation failed', data: { passed: false } },
    });
  });

  it('keeps false as a general failure and anything else as success', () => {
    expect(resolveOutcome('auth', false).exitCode).toBe(1);
    expect(resolveOutcome('scan', undefined)).toEqual({ exitCode: 0, json: { ok: true, command: 'scan', data: null } });
  });
});

describe('flowOutcome', () => {
  const ok = (label: string) => ({ ok: true as const, label });
  const bad = (label: string) => ({ ok: false as const, label, error: 'x' });

  it('succeeds when every step passed', () => {
    expect(flowOutcome([ok('scan'), ok('validate')])).toEqual({ success: true, steps: [ok('scan'), ok('validate')] });
  });

  it('exits 3 when only validate failed', () => {
    const res = flowOutcome([ok('translate'), bad('validate')]);
    expect(res).toBeInstanceOf(CommandFailure);
    expect((res as CommandFailure).exitCode).toBe(3);
  });

  it('exits 1 when another step failed', () => {
    const res = flowOutcome([bad('translate'), bad('validate')]);
    expect((res as CommandFailure).exitCode).toBe(1);
    expect((res as CommandFailure).error).toBe('Flow step(s) failed: translate, validate');
  });
});

describe('fastlane metadata', () => {
  function tree(files: Record<string, string>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locin-fastlane-'));
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    return dir;
  }

  it('finds metadata/ from the fastlane folder, the metadata folder or the app root', async () => {
    const dir = tree({ 'fastlane/metadata/en-US/name.txt': 'X' });
    const meta = path.join(dir, 'fastlane', 'metadata');
    expect(await resolveMetadataDir(path.join(dir, 'fastlane'))).toBe(meta);
    expect(await resolveMetadataDir(meta)).toBe(meta);
    expect(await resolveMetadataDir(dir)).toBe(meta);
    expect(await resolveMetadataDir(path.join(dir, 'nope'))).toBeNull();
  });

  it('lists iOS folders at metadata/<loc> and Android at metadata/android/<loc>', async () => {
    const dir = tree({
      'metadata/en-US/name.txt': 'Pennywise',
      'metadata/de-DE/subtitle.txt': 'x',
      'metadata/review_information/notes.txt': 'not a locale',
      'metadata/en-US/../copyright.txt': '2026',
      'metadata/android/en-US/title.txt': 'Pennywise',
      'metadata/android/ja-JP/images/icon.png': '',
    });
    expect(await localeDirs(path.join(dir, 'metadata'), 'ios')).toEqual(['de-DE', 'en-US']);
    expect(await localeDirs(path.join(dir, 'metadata'), 'android')).toEqual(['en-US']);
  });

  it('picks the source folder by exact name, then the store code, then the base language', () => {
    expect(pickSourceDir(['de-DE', 'en-US'], 'ios', 'en')).toBe('en-US');
    expect(pickSourceDir(['en-GB', 'fr-FR'], 'ios', 'en')).toBe('en-GB');
    expect(pickSourceDir(['ja', 'zh-Hans'], 'ios', 'zh')).toBe('zh-Hans');
    expect(pickSourceDir(['ja-JP'], 'android', 'ja-JP')).toBe('ja-JP');
    expect(pickSourceDir(['de-DE'], 'android', 'en')).toBeNull();
  });

  it('reads the files of one platform, trims them and leaves missing files out', async () => {
    const dir = tree({
      'en-US/name.txt': 'Pennywise\n',
      'en-US/keywords.txt': '\uFEFFbudget,expenses\n',
      'en-US/release_notes.txt': '',
      'en-US/title.txt': 'Android title in the iOS folder',
    });
    expect(await readListingDir(path.join(dir, 'en-US'), 'ios')).toEqual({ name: 'Pennywise', keywords: 'budget,expenses', whatsNew: '' });
  });

  it('keeps zip entries inside the output folder', () => {
    const out = path.join(os.tmpdir(), 'out');
    expect(safeEntryPath(out, 'metadata/en-US/name.txt')).toBe(path.join(out, 'metadata/en-US/name.txt'));
    expect(safeEntryPath(out, '../evil.txt')).toBeNull();
    expect(safeEntryPath(out, 'metadata/../../evil.txt')).toBeNull();
    expect(safeEntryPath(out, '/etc/passwd')).toBeNull();
  });
});
