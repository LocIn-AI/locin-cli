import * as fs from 'node:fs';
import * as path from 'node:path';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { readCliConfig } from '../services/fs/config';
import { resolveSourceFile } from '../services/i18next/sourceFiles';
import { CommandFailure, isJsonMode, logError, logHuman } from '../cli/output';
import { EXIT_VALIDATION } from '../cli/exitCodes';
import { pseudoLocalizeResource, pseudoModeFor, type PseudoMode } from '../services/l10n/pseudo';

type WrittenFile = { language: string; mode: PseudoMode; source: string; path: string; strings: number };

function countStrings(value: unknown): number {
  if (typeof value === 'string') return 1;
  if (Array.isArray(value)) return value.reduce((n: number, v) => n + countStrings(v), 0);
  if (value && typeof value === 'object') return Object.values(value).reduce((n: number, v) => n + countStrings(v), 0);
  return 0;
}

function listArg(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(listArg);
  if (typeof value !== 'string') return [];
  return value.split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * Where the source locale files are and where a pseudo-locale goes. Supports
 * `locales/en/*.json` (one folder per language, every namespace file is used) and
 * `locales/en.json` (one file per language).
 */
export function resolvePseudoTargets(sourceFile: string, sourceLang: string, outDir?: string) {
  const dir = path.dirname(sourceFile);
  const base = path.basename(sourceFile);
  if (base === `${sourceLang}.json`) {
    const root = outDir ?? dir;
    return { sources: [sourceFile], target: (lang: string) => [path.join(root, `${lang}.json`)] };
  }
  const sources = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => path.join(dir, f));
  const root = outDir ?? path.dirname(dir);
  return { sources, target: (lang: string) => sources.map((s) => path.join(root, lang, path.basename(s))) };
}

export async function pseudoCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const root = path.resolve(repoRoot);
  const config = await readCliConfig(root);
  const sourceLang = (typeof args.source === 'string' && args.source.trim()) || config.sourceLanguage || 'en';
  const sourceFile = path.resolve(root, typeof args.file === 'string' ? args.file : await resolveSourceFile(root, config.localeOutputPath, sourceLang));

  const languages = listArg(args.languages ?? args.l);
  if (languages.length === 0) languages.push('en-XA');
  if (args.rtl && !languages.some((l) => pseudoModeFor(l) === 'rtl')) languages.push('ar-XB');

  const expansionRaw = args.expand ?? args.expansion;
  const expansion = expansionRaw == null ? 0.4 : Number(expansionRaw);
  if (!Number.isFinite(expansion) || expansion < 0 || expansion > 3) {
    logError(pc.red('--expand must be a number between 0 and 3 (e.g. 0.4 for 40% longer).'));
    return new CommandFailure(EXIT_VALIDATION, 'Invalid --expand');
  }

  if (!fs.existsSync(sourceFile)) {
    const rel = path.relative(root, sourceFile);
    logError(pc.red(`Source locale file not found: ${rel}`));
    logError(pc.dim('Run `locin extract` first, set localeOutputPath in .locin-cli.json, or pass --file <path>.'));
    return new CommandFailure(EXIT_VALIDATION, `Source locale file not found: ${rel}`);
  }

  const outDir = typeof args.out === 'string' && args.out.trim() ? path.resolve(root, args.out.trim()) : undefined;
  const { sources, target } = resolvePseudoTargets(sourceFile, sourceLang, outDir);

  const written: WrittenFile[] = [];
  for (const language of languages) {
    const mode = pseudoModeFor(language);
    const targets = target(language);
    for (let i = 0; i < sources.length; i++) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(fs.readFileSync(sources[i], 'utf8'));
      } catch {
        logError(pc.red(`Not valid JSON, skipped: ${path.relative(root, sources[i])}`));
        continue;
      }
      const output = pseudoLocalizeResource(parsed, { mode, expansion });
      fs.mkdirSync(path.dirname(targets[i]), { recursive: true });
      fs.writeFileSync(targets[i], `${JSON.stringify(output, null, 2)}\n`);
      written.push({
        language,
        mode,
        source: path.relative(root, sources[i]),
        path: path.relative(root, targets[i]),
        strings: countStrings(parsed),
      });
    }
  }

  if (written.length === 0) {
    logError(pc.red('No locale files were written.'));
    return new CommandFailure(EXIT_VALIDATION, 'No locale files were written');
  }

  if (!isJsonMode()) {
    logHuman('');
    logHuman(pc.bold('  Pseudo-locales'));
    for (const f of written) {
      logHuman(`  ${pc.green('✓')} ${pc.bold(f.language)} ${pc.dim(`(${f.mode})`)}  ${f.path}  ${pc.dim(`${f.strings} strings`)}`);
    }
    logHuman('');
    logHuman(pc.dim(`  Load ${languages.join(', ')} in your app (e.g. ?lng=${languages[0]}), then run: locin check --locales ${languages.join(',')}`));
    logHuman('');
  }

  return { sourceLanguage: sourceLang, expansion, languages, files: written };
}
