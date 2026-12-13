import { describe, expect, it } from 'vitest';
import { parseSubmitInput, chunk } from '../src/services/agent/submitInput';
import { CommandFailure, resolveOutcome } from '../src/cli/output';
import { flowOutcome } from '../src/commands/flow';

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
