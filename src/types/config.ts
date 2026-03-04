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
});

export type CliConfig = z.infer<typeof CliConfigSchema>;
