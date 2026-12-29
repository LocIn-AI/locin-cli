import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { TARGET_LANGUAGES } from '../../config/languages';
import { applySourceLanguageToLocalePath } from '../../config/paths';
import { fileExists } from '../fs/workspace';

export type SourceFileSelection =
  | { ok: true; files: string[]; skipped: string[] }
  | { ok: false; message: string };

/** The folders detectI18next looks for locale files in. */
const LOCALE_ROOTS = ['locales', 'i18n', 'translations'];

const languageNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const regionNames = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });

const normalize = (code: string) => code.replace(/_/g, '-').toLowerCase();

/** A real two-letter language, with an optional script and region: "de", "zh_Hant", "pt-BR", "en-XA". */
function isLanguage(segment: string): boolean {
  const match = /^([a-z]{2})(?:-[a-z]{4})?(?:-([a-z]{2}|\d{3}))?$/.exec(normalize(segment));
  if (!match) return false;
  const [, language, region] = match;
  return Boolean(languageNames.of(language) && (!region || regionNames.of(region.toUpperCase())));
}

/** A language LocIn supports ("de", "pt-BR"), or one the project names itself: its source or targetLanguages. */
function isKnownLanguage(segment: string, named: Set<string>): boolean {
  const [language] = normalize(segment).split('-');
  return named.has(normalize(segment)) || (isLanguage(segment) && TARGET_LANGUAGES.some((code) => code === language));
}

/** "en-US" is a variant of "en". "zh-Hant" is not one of "zh", and en-XA / ar-XB are pseudo-locales. */
function isRegionOf(tag: string, language: string): boolean {
  return tag.startsWith(`${language}-`) && /^(?!x[abc]$)([a-z]{2}|\d{3})$/.test(tag.slice(language.length + 1));
}

/**
 * The language a path names: folders below the locale root first, then the file name ("common.de.json").
 * A known language wins, so the feature folder in "i18n/hr/en.json" is not read as Croatian.
 */
function languageOf(file: string, named: Set<string>): string | undefined {
  const folders = file.split('/');
  const name = folders.pop() ?? '';
  const root = folders.findIndex((folder) => LOCALE_ROOTS.includes(folder));
  const below = root >= 0 ? folders.slice(root + 1) : folders.slice(-1);
  const segments = [...below, ...name.split('.').slice(0, -1)];
  const found = segments.find((s) => isKnownLanguage(s, named)) ?? segments.find(isLanguage);
  return found && normalize(found);
}

/**
 * Tags "messages_en.json" and "messages_de.json". A suffix only counts next to a file with the same
 * prefix in the source language, so a namespace such as "sign-in.json" is not read as a language.
 */
function tagSuffixes(files: string[], source: string, named: Set<string>, tags: Map<string, string | undefined>) {
  const stems = files.filter((f) => !tags.get(f)).map((file) => ({ file, stem: file.slice(0, -path.posix.extname(file).length) }));
  const isSource = (suffix: string) => normalize(suffix) === source || isRegionOf(normalize(suffix), source);
  for (const { stem } of stems) {
    for (const { index } of stem.matchAll(/[_-]/g)) {
      const prefix = stem.slice(0, index + 1);
      if (prefix.includes('/', stem.lastIndexOf('/') + 1) || !isSource(stem.slice(index + 1))) continue;
      for (const other of stems) {
        const suffix = other.stem.startsWith(prefix) ? other.stem.slice(prefix.length) : '';
        if (isSource(suffix) || isLanguage(suffix) || named.has(normalize(suffix))) tags.set(other.file, normalize(suffix));
      }
    }
  }
}

/**
 * Picks the files that hold the source language. Uploading a translation would replace the source
 * text, because LocIn merges uploads by file name and key. When the paths and the configuration do not
 * say which files are the source, this returns a message instead of guessing.
 *
 * Paths are relative to the project root, with forward slashes. `configured` is the file
 * localeOutputPath points at, when it exists. `targetLanguages` comes from the configuration.
 */
export function selectSourceFiles(
  detected: string[],
  sourceLanguage: string,
  configured?: string,
  targetLanguages: string[] = [],
): SourceFileSelection {
  const source = normalize(sourceLanguage);
  const files = configured && !detected.includes(configured) ? [...detected, configured] : detected;
  const named = new Set([source, ...targetLanguages.map(normalize)]);
  const tags = new Map(files.map((file) => [file, languageOf(file, named)]));
  tagSuffixes(files, source, named, tags);

  const configuredTag = configured && tags.get(configured);
  if (configuredTag && configuredTag !== source && !isRegionOf(configuredTag, source)) {
    return {
      ok: false,
      message: `localeOutputPath (${configured}) is ${configuredTag}, but the source language is ${sourceLanguage}. Fix sourceLanguage or localeOutputPath in .locin-cli.json, or pass --source <lang>.`,
    };
  }

  const languages = [...new Set([...tags.values()].filter((tag) => tag !== undefined))].sort();
  const regions = languages.filter((tag) => isRegionOf(tag, source));
  const wanted = configuredTag || (languages.includes(source) ? source : regions[0]);
  if (!configuredTag && wanted !== source && regions.length > 1) {
    return {
      ok: false,
      message: `Found more than one ${sourceLanguage} locale (${regions.join(', ')}). Set localeOutputPath in .locin-cli.json to the source file.`,
    };
  }

  if (!wanted && languages.length > 0 && !configured) {
    return {
      ok: false,
      message: `No ${sourceLanguage} translation files (found ${languages.join(', ')}). Pass --source <lang>, or set localeOutputPath in .locin-cli.json to the source file.`,
    };
  }

  const name = (file: string) => path.posix.basename(file);
  // Files that name no language are source namespaces when no path names the source language, or when they
  // sit right next to its folder: "locales/nav.json" beside "locales/en/".
  const besideSource = (file: string) => {
    const prefix = `${path.posix.dirname(file)}/`;
    return files.some((f) => tags.get(f) === wanted && f.startsWith(prefix) && normalize(f.slice(prefix.length).split('/')[0]) === wanted);
  };
  let chosen = files.filter((file) => {
    if (file === configured) return true;
    const tag = tags.get(file);
    return tag ? tag === wanted : !wanted || besideSource(file);
  });
  if (configured && !configuredTag) chosen = chosen.filter((file) => file === configured || name(file) !== name(configured));

  // Two files with one name land on the same LocIn file, so the later one would replace the other's text.
  const clash = chosen.find((file) => !tags.get(file) && chosen.some((other) => other !== file && name(other) === name(file)));
  if (clash) {
    const all = chosen.filter((file) => name(file) === name(clash)).join(', ');
    return {
      ok: false,
      message: `Several translation files have the same name (${all}) and their paths do not say which one is ${sourceLanguage}. Name their folders by language code, or set localeOutputPath in .locin-cli.json to the source file.`,
    };
  }
  return { ok: true, files: chosen, skipped: files.filter((file) => !chosen.includes(file)) };
}

/** The file localeOutputPath points at, relative to the root with forward slashes, if it exists. */
export async function configuredSourceFile(root: string, localeOutputPath: string, sourceLanguage: string) {
  const absolute = path.resolve(root, applySourceLanguageToLocalePath(localeOutputPath, sourceLanguage));
  return (await fileExists(absolute)) ? path.relative(root, absolute).replace(/\\/g, '/') : undefined;
}

/** The dotted keys in a JSON locale file: none when it does not exist, undefined when it is not valid JSON. */
async function localeKeys(file: string): Promise<string[] | undefined> {
  if (!(await fileExists(file))) return [];
  const keysOf = (value: unknown, prefix: string): string[] =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.entries(value).flatMap(([key, child]) => keysOf(child, prefix ? `${prefix}.${key}` : key))
      : [prefix];
  try {
    return keysOf(JSON.parse(await fs.readFile(file, 'utf8')), '');
  } catch {
    return undefined;
  }
}

/**
 * Older versions of `flow` wrote the source strings of every project to localeOutputPath as it stands
 * ("locales/en/..."), even when the source language was not English. Those files may hold the only copy of
 * the source text, or may be a real English translation. Nothing on disk tells which, so when the "en"
 * folder has keys the source folder lacks, this returns a message, and the caller must not generate or
 * upload anything.
 */
export async function legacySourceConflict(root: string, localeOutputPath: string, sourceLanguage: string): Promise<string | undefined> {
  const legacy = path.resolve(root, localeOutputPath);
  const current = path.resolve(root, applySourceLanguageToLocalePath(localeOutputPath, sourceLanguage));
  if (legacy === current) return undefined;
  const names = await fs.readdir(path.dirname(legacy)).catch(() => [] as string[]);
  for (const name of names.filter((n) => n.endsWith('.json')).sort()) {
    const from = path.join(path.dirname(legacy), name);
    const to = path.join(path.dirname(current), name);
    const [old, now] = [await localeKeys(from), await localeKeys(to)];
    const missing = old?.filter((key) => !now?.includes(key));
    if (missing?.length === 0) continue;
    const show = (file: string) => path.relative(root, file).replace(/\\/g, '/');
    const what = missing ? `${missing.length} keys (${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ', ...' : ''})` : 'content that is not valid JSON';
    return `${show(from)} has ${what} that ${show(to)} lacks, and the source language is ${sourceLanguage}. If that is your ${sourceLanguage} source text, move it to ${show(to)}. If it is a translation, add the keys to ${show(to)} or delete them from ${show(from)}.`;
  }
  return undefined;
}

/** The source file to read: the source language's own file, or localeOutputPath as it stands. */
export async function resolveSourceFile(root: string, localeOutputPath: string, sourceLanguage: string): Promise<string> {
  if (await legacySourceConflict(root, localeOutputPath, sourceLanguage)) return localeOutputPath;
  return (await configuredSourceFile(root, localeOutputPath, sourceLanguage)) ?? localeOutputPath;
}
