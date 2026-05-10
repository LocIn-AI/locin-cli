import { z } from 'zod';

export const CliConfigSchema = z.object({
  sourceLanguage: z.string().min(1).default('en'),
  localeOutputPath: z.string().min(1).default('locales/en/translation.json'),
  sourcePatterns: z
    .array(z.string().min(1))
    .default(['src/**/*.{ts,tsx,js,jsx}', '!**/*.d.ts', '!**/node_modules/**', '!**/dist/**']),
  apiBaseUrl: z.string().optional(),
  token: z.string().optional(),
  projectId: z.number().optional(),
  targetLanguages: z.array(z.string().min(1)).default([]),
  // Whether to offer the Pass-2 deep-scan prompt after the main fixer step.
  // Set to false to suppress the offering when it gets noisy. The --deep flag
  // still forces a run regardless of this setting.
  offerDeepScan: z.boolean().default(true),
  // First-run opt-in for sending candidate strings (text + snippet + file path
  // + enclosing function) to the cloud classifier. Undefined = never asked;
  // true = consented; false = declined. Persisted by offerDeepScan after the
  // first prompt. The --accept-cloud-classifier flag / LOCIN_ACCEPT_CLOUD_CLASSIFIER
  // env var both set this to true non-interactively.
  cloudClassifierConsent: z.boolean().optional(),
});

export type CliConfig = z.infer<typeof CliConfigSchema>;
