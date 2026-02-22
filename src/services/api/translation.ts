import type { AxiosInstance } from 'axios';
import { globby } from 'globby';
import * as path from 'node:path';
import { readCliConfig } from '../fs/config';
import { readTextFile, writeTextFile } from '../fs/workspace';

type UploadFilePayload = {
  path: string;
  content: string;
};

type UploadResponse = {
  jobId?: string;
  status?: string;
  [key: string]: unknown;
};

type DownloadedFile = {
  path: string;
  content: string;
};

type DownloadResponse = {
  files?: DownloadedFile[];
  [key: string]: unknown;
};

const DEFAULT_UPLOAD_ENDPOINT = 'api/v1/translations/upload';
const DEFAULT_DOWNLOAD_ENDPOINT = 'api/v1/translations/download';

async function collectFilesByRelativePath(repoRoot: string, relativePaths: string[]): Promise<UploadFilePayload[]> {
  const payloads: UploadFilePayload[] = [];

  for (const relativePath of relativePaths) {
    const normalizedRelativePath = String(relativePath).trim();
    if (!normalizedRelativePath) continue;

    const absoluteFilePath = path.resolve(repoRoot, normalizedRelativePath);
    const content = await readTextFile(absoluteFilePath);
    payloads.push({
      path: normalizedRelativePath,
      content,
    });
  }

  return payloads;
}

async function collectSourceFiles(repoRoot: string, sourcePatterns: string[]): Promise<UploadFilePayload[]> {
  const absoluteFiles = await globby(sourcePatterns, {
    cwd: repoRoot,
    onlyFiles: true,
    gitignore: true,
    absolute: true,
    followSymbolicLinks: false,
  });

  const payloads: UploadFilePayload[] = [];
  for (const absoluteFile of absoluteFiles) {
    const content = await readTextFile(absoluteFile);
    payloads.push({
      path: path.relative(repoRoot, absoluteFile),
      content,
    });
  }

  return payloads;
}

async function postUploadFiles(
  repoRoot: string,
  client: AxiosInstance,
  files: UploadFilePayload[],
): Promise<{ uploadedFiles: number; response: UploadResponse }> {
  const response = await client.post<UploadResponse>(DEFAULT_UPLOAD_ENDPOINT, {
    files,
    meta: {
      repositoryPath: repoRoot,
      timestamp: new Date().toISOString(),
    },
  });

  return {
    uploadedFiles: files.length,
    response: response.data,
  };
}

export async function uploadForTranslation(repoRoot: string, client: AxiosInstance): Promise<{
  uploadedFiles: number;
  response: UploadResponse;
}> {
  const config = await readCliConfig(repoRoot);
  const sourcePatterns = config.sourcePatterns;
  const files = await collectSourceFiles(repoRoot, sourcePatterns);

  return postUploadFiles(repoRoot, client, files);
}

export async function uploadTranslationFiles(
  repoRoot: string,
  client: AxiosInstance,
  localeRelativePaths: string[],
): Promise<{ uploadedFiles: number; response: UploadResponse }> {
  const files = await collectFilesByRelativePath(repoRoot, localeRelativePaths);
  return postUploadFiles(repoRoot, client, files);
}

export async function downloadTranslations(
  repoRoot: string,
  client: AxiosInstance,
  options: { jobId?: string; locale?: string },
): Promise<{ writtenFiles: string[]; response: DownloadResponse }> {
  const response = await client.get<DownloadResponse>(DEFAULT_DOWNLOAD_ENDPOINT, {
    params: {
      jobId: options.jobId,
      locale: options.locale,
    },
  });

  const files = Array.isArray(response.data.files) ? response.data.files : [];
  const writtenFiles: string[] = [];

  for (const file of files) {
    const relativePath = String(file.path ?? '').trim();
    if (!relativePath) continue;
    const absolutePath = path.resolve(repoRoot, relativePath);
    await writeTextFile(absolutePath, String(file.content ?? ''));
    writtenFiles.push(relativePath);
  }

  return {
    writtenFiles,
    response: response.data,
  };
}
