import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export type StorePlatform = 'ios' | 'android';

/** fastlane deliver (iOS) and supply (Android) metadata files, by LocIn field name. */
export const FASTLANE_FILES: Record<StorePlatform, Record<string, string>> = {
  ios: {
    name: 'name.txt',
    subtitle: 'subtitle.txt',
    promotionalText: 'promotional_text.txt',
    description: 'description.txt',
    keywords: 'keywords.txt',
    whatsNew: 'release_notes.txt',
  },
  android: {
    title: 'title.txt',
    shortDescription: 'short_description.txt',
    fullDescription: 'full_description.txt',
  },
};

/** Same tables as the API (store-locales.ts): LocIn code -> store locale. */
export const STORE_LOCALES: Record<StorePlatform, Record<string, string>> = {
  ios: {
    en: 'en-US', tr: 'tr', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', it: 'it', pt: 'pt-BR',
    ja: 'ja', ko: 'ko', zh: 'zh-Hans', 'zh-Hant': 'zh-Hant', ar: 'ar-SA', ru: 'ru', nl: 'nl-NL',
    pl: 'pl', sv: 'sv', da: 'da', nb: 'no', fi: 'fi', cs: 'cs', uk: 'uk', el: 'el', ro: 'ro', hu: 'hu',
    he: 'he', hi: 'hi', id: 'id', th: 'th', vi: 'vi', ms: 'ms',
  },
  android: {
    en: 'en-US', tr: 'tr-TR', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', it: 'it-IT', pt: 'pt-BR',
    ja: 'ja-JP', ko: 'ko-KR', zh: 'zh-CN', 'zh-Hant': 'zh-TW', ar: 'ar', ru: 'ru-RU', nl: 'nl-NL',
    pl: 'pl-PL', sv: 'sv-SE', da: 'da-DK', nb: 'no-NO', fi: 'fi-FI', cs: 'cs-CZ', uk: 'uk', el: 'el-GR', ro: 'ro', hu: 'hu-HU',
    he: 'iw-IL', hi: 'hi-IN', id: 'id', th: 'th', vi: 'vi', ms: 'ms',
  },
};

/** de-DE, zh-Hans, en -> de, zh, en */
export function baseLanguage(locale: string): string {
  return locale.trim().toLowerCase().split(/[-_]/)[0] ?? '';
}

async function isDir(p: string) {
  try {
    return (await fs.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The metadata folder for a path the user gave: the fastlane folder (has
 * metadata/), the metadata folder itself, or the project root (fastlane/metadata).
 */
export async function resolveMetadataDir(input: string): Promise<string | null> {
  const abs = path.resolve(input);
  for (const candidate of [path.join(abs, 'metadata'), path.join(abs, 'fastlane', 'metadata')]) {
    if (await isDir(candidate)) return candidate;
  }
  if (path.basename(abs) === 'metadata' && (await isDir(abs))) return abs;
  return null;
}

const LOCALE_DIR = /^[a-z]{2,3}(?:[-_][A-Za-z0-9]{2,4})?$/;

/** Locale folders of one platform: metadata/<loc> for iOS, metadata/android/<loc> for Android. */
export async function localeDirs(metadataDir: string, platform: StorePlatform): Promise<string[]> {
  const root = platform === 'ios' ? metadataDir : path.join(metadataDir, 'android');
  if (!(await isDir(root))) return [];
  const entries = await fs.readdir(root, { withFileTypes: true });
  const files = FASTLANE_FILES[platform];
  const out: string[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name === 'android' || !LOCALE_DIR.test(e.name)) continue;
    const names = await fs.readdir(path.join(root, e.name));
    if (Object.values(files).some((f) => names.includes(f))) out.push(e.name);
  }
  return out.sort();
}

/**
 * The folder holding the source copy: the store's own code for the source
 * language first (en-US for en), then any regional variant (en-GB), then the
 * folder itself if it was given as a store locale.
 */
export function pickSourceDir(dirs: string[], platform: StorePlatform, sourceLocale: string): string | null {
  const wanted = sourceLocale.trim();
  const exact = dirs.find((d) => d.toLowerCase() === wanted.toLowerCase());
  if (exact) return exact;
  const base = baseLanguage(wanted);
  const mapped = STORE_LOCALES[platform][wanted] ?? STORE_LOCALES[platform][base];
  const byMap = mapped ? dirs.find((d) => d.toLowerCase() === mapped.toLowerCase()) : undefined;
  if (byMap) return byMap;
  return dirs.find((d) => baseLanguage(d) === base) ?? null;
}

/** Reads one locale folder into LocIn fields. Missing files are left out, not cleared. */
export async function readListingDir(dir: string, platform: StorePlatform): Promise<Record<string, string>> {
  const fields: Record<string, string> = {};
  for (const [field, file] of Object.entries(FASTLANE_FILES[platform])) {
    try {
      const text = (await fs.readFile(path.join(dir, file), 'utf8')).replace(/^﻿/, '').trim();
      fields[field] = text;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return fields;
}

/** A zip entry path is written only if it stays inside the output folder (no zip-slip). */
export function safeEntryPath(outDir: string, entryName: string): string | null {
  const normalized = entryName.replace(/\\/g, '/');
  if (normalized.startsWith('/') || normalized.split('/').includes('..')) return null;
  const target = path.resolve(outDir, normalized);
  const root = path.resolve(outDir) + path.sep;
  return target.startsWith(root) ? target : null;
}
