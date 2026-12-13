export type AgentTranslation = { stringId: number; language: string; text: string };

export type SubmitInput = {
  translations: AgentTranslation[];
  sessionId?: string;
};

/**
 * Parses what `locin agent submit` reads: `{ "translations": [...] }` (optionally with the
 * `sessionId` from prepare) or a bare array of `{ stringId, language, text }`.
 * Throws an Error that names the bad entries.
 */
export function parseSubmitInput(raw: string): SubmitInput {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Input is not valid JSON: ${(error as Error).message}`);
  }

  let list: unknown;
  let sessionId: string | undefined;
  if (Array.isArray(json)) {
    list = json;
  } else if (json && typeof json === 'object' && Array.isArray((json as { translations?: unknown }).translations)) {
    list = (json as { translations: unknown[] }).translations;
    const sid = (json as { sessionId?: unknown }).sessionId;
    if (typeof sid === 'string' && sid.trim()) sessionId = sid.trim();
  } else {
    throw new Error('Input must be { "translations": [...] } or an array of { "stringId", "language", "text" }.');
  }

  const items = list as unknown[];
  if (items.length === 0) throw new Error('Input has no translations.');

  const translations: AgentTranslation[] = [];
  const problems: string[] = [];
  items.forEach((item, index) => {
    const entry = (item ?? {}) as Record<string, unknown>;
    const rawId = entry.stringId;
    const stringId =
      typeof rawId === 'number' ? rawId : typeof rawId === 'string' && /^\d+$/.test(rawId.trim()) ? Number(rawId) : NaN;
    const language = typeof entry.language === 'string' ? entry.language.trim() : '';
    const text = typeof entry.text === 'string' ? entry.text : '';
    const bad: string[] = [];
    if (!Number.isInteger(stringId) || stringId <= 0) bad.push('stringId must be a positive integer');
    if (!language) bad.push('language is missing');
    if (!text.trim()) bad.push('text is missing or empty');
    if (bad.length) problems.push(`#${index}: ${bad.join(', ')}`);
    else translations.push({ stringId, language, text });
  });

  if (problems.length) {
    const shown = problems.slice(0, 5).join('; ');
    const more = problems.length > 5 ? `; and ${problems.length - 5} more` : '';
    throw new Error(`Invalid translations: ${shown}${more}`);
  }
  return { translations, sessionId };
}

/** Splits a list into chunks of at most `size`. */
export function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
