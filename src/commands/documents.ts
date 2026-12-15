import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import pc from 'picocolors';
import FormData from 'form-data';
import type { AxiosInstance } from 'axios';
import type { ParsedArgs } from '../cli/types';
import { CommandFailure, logError, logHuman } from '../cli/output';
import { EXIT_ERROR, EXIT_VALIDATION } from '../cli/exitCodes';
import { apiFailure, fail, getListArg, getStringArg, positionals, resolveProjectId, waitTimeoutMs, withClient } from './apiCommand';

const USAGE = `Usage:
  locin documents translate <file> --lang <codes> [--academic] [--wait] [--out <dir>] [--timeout <s>]
  locin documents list
  locin documents download <id> --lang <code> [--out <dir>]`;

const MAX_BYTES = 5 * 1024 * 1024;
const UPLOAD_TIMEOUT_MS = 120_000;
const POLL_MS = 3000;

type DocumentJob = { language: string; current: number; status: 'pending' | 'processing' | 'completed' | 'failed'; credits?: number };
type DocumentInfo = { id: string; filename: string; academic: boolean; total: number; wordCount: number; jobs: DocumentJob[] };

const done = (doc: DocumentInfo) => doc.jobs.every((j) => j.status === 'completed' || j.status === 'failed');

/** Saves one translated file into outDir under the name the API gives it (e.g. paper.de.docx). */
async function download(client: AxiosInstance, projectId: number, id: string, language: string, outDir: string) {
  const res = await client.get(`/api/v1/projects/${projectId}/documents/${id}/download/${encodeURIComponent(language)}`, {
    responseType: 'arraybuffer',
    timeout: UPLOAD_TIMEOUT_MS,
  });
  const named = /filename\*=UTF-8''([^;]+)/i.exec(String(res.headers['content-disposition'] ?? ''));
  const plain = /filename="?([^";]+)"?/i.exec(String(res.headers['content-disposition'] ?? ''));
  // basename: the name comes from the server, never let it leave outDir.
  const name = path.basename(named ? decodeURIComponent(named[1]!) : (plain?.[1] ?? `${id}.${language}`));
  const target = path.join(outDir, name);
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(target, Buffer.from(res.data as ArrayBuffer));
  logHuman(`${pc.green('✓')} ${language} → ${path.relative(process.cwd(), target) || target}`);
  return target;
}

export async function documentsCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const sub = String((args._ ?? [])[1] ?? '').toLowerCase();
  if (!['translate', 'list', 'download'].includes(sub)) {
    logError(USAGE);
    return fail(EXIT_VALIDATION, sub ? `Unknown documents subcommand: ${sub}` : 'Missing documents subcommand (translate, list or download).');
  }
  const target = positionals(args, 2)[0];
  const languages = getListArg(args, 'lang', 'languages', 'l');
  // Paths are relative to where the command runs, not to the project root.
  const outArg = getStringArg(args, 'out');
  const outDir = path.resolve(outArg ?? '.');

  let file: Buffer | undefined;
  if (sub === 'translate') {
    if (!target) return fail(EXIT_VALIDATION, 'Give the document to translate (DOCX, Markdown, TXT, TeX or text PDF).');
    if (!languages) return fail(EXIT_VALIDATION, 'No languages specified. Use --lang de,fr');
    try {
      file = await fs.readFile(target);
    } catch {
      return fail(EXIT_VALIDATION, `Cannot read ${target}.`);
    }
    if (file.length > MAX_BYTES) return fail(EXIT_VALIDATION, `${target} is larger than 5 MB.`);
  }
  if (sub === 'download') {
    if (!target) return fail(EXIT_VALIDATION, 'Give the document id, from locin documents list.');
    if (languages?.length !== 1) return fail(EXIT_VALIDATION, 'Give one language to download: --lang de');
  }

  const projectId = await resolveProjectId(args, repoRoot);
  if (projectId instanceof CommandFailure) return projectId;
  const base = `/api/v1/projects/${projectId}/documents`;

  return withClient(args, async (client) => {
    if (sub === 'list') {
      try {
        const { data } = await client.get<{ documents: DocumentInfo[] }>(base);
        for (const d of data.documents) {
          logHuman(`${d.id}  ${d.filename}  ${d.jobs.map((j) => `${j.language}:${j.status}`).join(' ')}`);
        }
        if (data.documents.length === 0) logHuman(pc.dim('No documents yet.'));
        return data;
      } catch (error) {
        return apiFailure(error, 'Documents list');
      }
    }

    if (sub === 'download') {
      try {
        const written = await download(client, projectId, target!, languages![0]!, outDir);
        return { documentId: target, language: languages![0], file: written };
      } catch (error) {
        return apiFailure(error, 'Documents download');
      }
    }

    // translate
    const form = new FormData();
    form.append('file', file!, { filename: path.basename(target!) });
    form.append('languages', languages!.join(','));
    if (args.academic) form.append('academic', 'true');
    let doc: DocumentInfo;
    try {
      const res = await client.post<DocumentInfo>(base, form, { headers: form.getHeaders(), timeout: UPLOAD_TIMEOUT_MS });
      doc = res.data;
    } catch (error) {
      return apiFailure(error, 'Documents translate');
    }
    logHuman(pc.green(`Document ${doc.id} queued: ${doc.wordCount} words into ${languages!.join(', ')}.`));
    // --out only makes sense once the files exist, so it waits too.
    if (!args.wait && !args.w && !outArg) return { ...doc, status: 'started' };

    const timeoutMs = waitTimeoutMs(args);
    const start = Date.now();
    let last = '';
    while (!done(doc)) {
      if (timeoutMs > 0 && Date.now() - start >= timeoutMs) {
        return fail(EXIT_ERROR, `Document ${doc.id} timed out after ${Math.round(timeoutMs / 1000)}s. Check it with: locin documents list`, doc);
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      try {
        doc = (await client.get<DocumentInfo>(`${base}/${doc.id}`)).data;
      } catch (error) {
        return apiFailure(error, 'Documents translate', doc);
      }
      const line = doc.jobs.map((j) => `${j.language} ${j.status} ${j.current}/${doc.total}`).join(', ');
      if (line !== last) logHuman(pc.dim(`  ${(last = line)}`));
    }

    const files: Record<string, string> = {};
    for (const job of doc.jobs.filter((j) => j.status === 'completed')) {
      try {
        files[job.language] = await download(client, projectId, doc.id, job.language, outDir);
      } catch (error) {
        return apiFailure(error, `Documents download (${job.language})`, { ...doc, files });
      }
    }
    const failed = doc.jobs.filter((j) => j.status === 'failed').map((j) => j.language);
    if (failed.length) return fail(EXIT_ERROR, `Document translation failed for: ${failed.join(', ')}`, { ...doc, files });
    return { ...doc, status: 'completed', files };
  });
}
