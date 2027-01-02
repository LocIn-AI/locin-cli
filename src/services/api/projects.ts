import type { AxiosInstance } from 'axios';
import * as path from 'node:path';
import pc from 'picocolors';
import AdmZip from 'adm-zip';
import { DEFAULT_LOCALE_OUTPUT } from '../../config/paths';
import { readCliConfig } from '../fs/config';
import { writeTextFile, fileExists } from '../fs/workspace';
import { logHuman } from '../../cli/output';
import { detectI18next } from '../detect/i18next';
import { resolveJsonLocaleSource, jsonLocaleFramework, jsonLocalePath, checkReactIntlTargets, parseReactIntlMessages, readReactIntlMessages } from '../detect/jsonLocales';

type Project = {
  id: number;
  name: string;
  files?: string[];
  _count?: { strings?: number };
  canEdit?: boolean;
  accessScope?: string;
  createdAt?: string;
  updatedAt?: string;
};

export async function fetchProjects(client: AxiosInstance): Promise<Project[]> {
  const res = await client.get<{ projects: Project[] }>('/api/v1/projects');
  if (Array.isArray(res.data)) return res.data as Project[];
  if (Array.isArray((res.data as any).projects)) return (res.data as any).projects;
  if (Array.isArray((res.data as any).data)) return (res.data as any).data;
  return [];
}

export async function fetchProjectById(client: AxiosInstance, projectId: number): Promise<Project> {
  const res = await client.get<Project>(`/api/v1/projects/${projectId}`);
  return res.data;
}

export async function createProject(client: AxiosInstance, payload: { name: string }): Promise<Project> {
  const res = await client.post<Project>('/api/v1/projects', payload);
  return res.data;
}

export async function deleteProject(client: AxiosInstance, projectId: number): Promise<{ deleted: boolean }> {
  const res = await client.delete<{ deleted: boolean }>(`/api/v1/projects/${projectId}`);
  return res.data;
}

export async function translateProjectBatch(
  client: AxiosInstance,
  projectId: number,
  payload: { languages: string[]; fileNames?: string[] },
): Promise<{ [key: string]: unknown }> {
  const body: { languages: string[]; fileNames?: string[] } = {
    languages: payload.languages,
  };

  if (Array.isArray(payload.fileNames) && payload.fileNames.length > 0) {
    body.fileNames = payload.fileNames;
  }

  const res = await client.post(`/api/v1/projects/${projectId}/translate/batch`, body);
  return res.data as { [key: string]: unknown };
}

export async function uploadProjectStringsFromFiles(
  repoRoot: string,
  client: AxiosInstance,
  projectId: number,
  localeRelativePaths: string[],
  sourceLanguage: string,
): Promise<{ uploadedFiles: number }> {
  let uploaded = 0;

  for (const rel of localeRelativePaths) {
    const absolute = path.resolve(repoRoot, rel);
    const exists = await fileExists(absolute);
    if (!exists) continue;
    const fileName = path.basename(rel);

    logHuman(pc.dim(`Uploading ${rel} ...`));

    const fs = await import('node:fs');
    const FormData = (await import('form-data')).default;
    const form = new FormData();
    form.append('format', 'json');
    form.append('sourceLanguage', sourceLanguage);
    form.append('fileName', fileName);
    form.append('data', fs.createReadStream(absolute), { filename: fileName });

    const headers = typeof form.getHeaders === 'function' ? form.getHeaders() : {};
    await client.post(`/api/v1/projects/${projectId}/strings/upload`, form, {
      headers: {
        ...headers,
      },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    });

    logHuman(pc.green(`Uploaded ${rel}`));

    uploaded += 1;
  }

  return { uploadedFiles: uploaded };
}

export async function exportProjectAndSync(
  repoRoot: string,
  client: AxiosInstance,
  projectId: number,
  options?: { languages?: string[]; fileNames?: string[]; format?: string; sourceLanguage?: string },
): Promise<{ writtenFiles: string[] }> {
  const config = await readCliConfig(repoRoot);
  const detection = await detectI18next(repoRoot);
  const framework = jsonLocaleFramework(detection);
  const jsonSource = framework
    ? await resolveJsonLocaleSource(repoRoot, detection.foundLocaleFiles, options?.sourceLanguage ?? config.sourceLanguage, config.localeOutputPath, framework)
    : undefined;
  const body: { format: string; languages?: string[]; fileNames?: string[] } = {
    format: options?.format ?? 'json',
  };
  if (options?.languages && options.languages.length > 0) {
    body.languages = options.languages;
  }
  if (options?.fileNames && options.fileNames.length > 0) {
    body.fileNames = options.fileNames;
  }

  if (jsonSource) {
    const sourceName = path.basename(jsonSource);
    if (body.fileNames?.some((name) => name !== sourceName)) {
      throw new Error(`${framework} export supports only the selected source locale file: ${sourceName}`);
    }
    body.fileNames = [sourceName];
    if (framework === 'react-intl') await checkReactIntlTargets(repoRoot, jsonSource, body.languages ?? []);
  }

  const res = await client.post<ArrayBuffer>(`/api/v1/projects/${projectId}/export`, body, {
    responseType: 'arraybuffer',
  });

  const written: string[] = [];
  const defaultOut = config.localeOutputPath ?? DEFAULT_LOCALE_OUTPUT;
  let zip: AdmZip;
  try {
    zip = new AdmZip(Buffer.from(res.data));
  } catch {
    throw new Error('Failed to read export zip stream');
  }

  const entries = zip.getEntries();
  if (jsonSource) {
    // Export API returns language/source-filename entries. Map only that resource
    // to the sibling <language>.json before writing anything.
    const outputs = entries.filter((entry) => !entry.isDirectory).map((entry) => {
      const parts = entry.entryName.split('/');
      if (parts.length !== 2 || parts[1] !== path.basename(jsonSource)) {
        throw new Error(`Unexpected ${framework} export entry: ${entry.entryName}`);
      }
      return { entry, outPath: jsonLocalePath(jsonSource, parts[0]!) };
    });
    if (framework === 'react-intl') {
      // Validate the entire result and existing destinations before any overwrite.
      const checked = outputs.map(({ entry, outPath }) => {
        const data = entry.getData().toString('utf8');
        parseReactIntlMessages(data, outPath);
        return { data, outPath };
      });
      for (const { outPath } of checked) {
        if (await fileExists(path.resolve(repoRoot, outPath))) await readReactIntlMessages(repoRoot, outPath);
      }
      for (const { data, outPath } of checked) {
        await writeTextFile(path.resolve(repoRoot, outPath), data);
        written.push(outPath);
      }
      return { writtenFiles: written };
    }
    for (const { entry, outPath } of outputs) {
      await writeTextFile(path.resolve(repoRoot, outPath), entry.getData().toString('utf8'));
      written.push(outPath);
    }
    return { writtenFiles: written };
  }
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const entryName = entry.entryName;
    const parts = entryName.split('/').filter(Boolean);
    let outPath = '';
    if (parts.length >= 2) {
      const [lang, ...rest] = parts;
      const fname = rest.join('/') || 'translation.json';
      const partsDefault = defaultOut.split('/');
      const langIndex = partsDefault.findIndex((p) => /^[a-z]{2}(-[A-Za-z]{2,4})?$/.test(p));
      if (langIndex >= 0) {
        partsDefault[langIndex] = lang;
        partsDefault[partsDefault.length - 1] = fname;
        outPath = path.resolve(repoRoot, partsDefault.join('/'));
      } else {
        outPath = path.resolve(repoRoot, `locales/${lang}/${fname}`);
      }
    } else {
      outPath = path.resolve(repoRoot, entryName);
    }

    const data = entry.getData().toString('utf8');
    await writeTextFile(outPath, data);
    written.push(path.relative(repoRoot, outPath));
  }

  return { writtenFiles: written };
}
