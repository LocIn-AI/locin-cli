export const TARGET_LANGUAGES = [
  'en', 'es', 'fr', 'de', 'it', 'pt',
  'ja', 'ko', 'zh', 'ar', 'ru', 'nl',
] as const;

export type TargetLanguageCode = (typeof TARGET_LANGUAGES)[number];
