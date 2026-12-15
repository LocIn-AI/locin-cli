/** Every language the LocIn API accepts (SUPPORTED_LANGUAGE_CODES in the backend). */
export const TARGET_LANGUAGES = [
  'en', 'tr', 'es', 'fr', 'de', 'it', 'pt', 'ja', 'ko', 'zh',
  'zh-Hant', 'ar', 'ru', 'nl', 'pl', 'sv', 'da', 'nb', 'fi', 'cs',
  'uk', 'el', 'ro', 'hu', 'he', 'hi', 'id', 'th', 'vi', 'ms',
] as const;

export type TargetLanguageCode = (typeof TARGET_LANGUAGES)[number];
