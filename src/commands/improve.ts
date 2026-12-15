import pc from 'picocolors';
import type { AxiosInstance } from 'axios';
import type { ParsedArgs } from '../cli/types';
import { pollJobUntilDone } from '../services/api/jobs';
import { CommandFailure, logError, logHuman } from '../cli/output';
import { EXIT_ERROR, EXIT_VALIDATION } from '../cli/exitCodes';
import { apiFailure, fail, getListArg, getStringArg, positionals, resolveProjectId, waitTimeoutMs, withClient } from './apiCommand';

const USAGE = `Usage:
  locin improve <key...> --lang <codes> [--instruction "..."] [--file <name>] [--wait] [--timeout <s>] [--project-id <id>]`;

type StringRow = {
  id: number;
  key: string;
  fullKey?: string;
  fileName?: string | null;
  translations?: { language: string; translatedText: string }[];
};

/** Strings whose full key is exactly `key`; the same key can live in several files. */
async function findByKey(client: AxiosInstance, projectId: number, key: string, fileName?: string): Promise<StringRow[]> {
  const res = await client.get<{ data: StringRow[] }>(`/api/v1/projects/${projectId}/strings`, {
    params: { key, limit: 100, ...(fileName ? { fileName } : {}) },
  });
  return (res.data.data ?? []).filter((s) => (s.fullKey ?? s.key) === key);
}

const textIn = (s: StringRow, language: string) => s.translations?.find((t) => t.language === language)?.translatedText ?? null;

export async function improveCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const keys = [...new Set(positionals(args, 1))];
  const languages = getListArg(args, 'lang', 'languages', 'l');
  if (keys.length === 0) {
    logError(USAGE);
    return fail(EXIT_VALIDATION, 'Give at least one string key to improve, e.g. locin improve checkout.title --lang de');
  }
  if (!languages) {
    logError(USAGE);
    return fail(EXIT_VALIDATION, 'No languages specified. Use --lang de,fr');
  }
  const projectId = await resolveProjectId(args, repoRoot);
  if (projectId instanceof CommandFailure) return projectId;
  const fileName = getStringArg(args, 'file', 'files');
  const instruction = getStringArg(args, 'instruction');

  return withClient(args, async (client) => {
    const lookup = async () => (await Promise.all(keys.map((key) => findByKey(client, projectId, key, fileName)))).flat();
    let before: StringRow[];
    try {
      before = await lookup();
    } catch (error) {
      return apiFailure(error, 'Improve');
    }
    const found = new Set(before.map((s) => s.fullKey ?? s.key));
    const missing = keys.filter((k) => !found.has(k));
    if (missing.length) return fail(EXIT_VALIDATION, `No string with key: ${missing.join(', ')}`, { missing });

    const stringIds = before.map((s) => s.id);
    let jobId: string;
    try {
      const res = await client.post<{ jobId: string }>('/api/v1/translate/improve/batch', {
        projectId,
        stringIds,
        languages,
        ...(instruction ? { instruction } : {}),
      });
      jobId = res.data.jobId;
    } catch (error) {
      return apiFailure(error, 'Improve');
    }
    logHuman(pc.green(`Improve job ${jobId} started for ${stringIds.length} string(s) in ${languages.join(', ')}.`));
    const base = { projectId, jobId, languages, stringIds };
    if (!args.wait && !args.w) return { ...base, status: 'started' };

    logHuman(pc.dim(`Waiting for job ${jobId}...`));
    const job = await pollJobUntilDone(client, jobId, {
      timeoutMs: waitTimeoutMs(args),
      onProgress: (j) => logHuman(pc.dim(`  status: ${j.status}`)),
    });
    if (job.status === 'failed') return fail(EXIT_ERROR, `Improve job ${jobId} failed`, { ...base, status: 'failed', job });

    // The job only counts; read the strings again to show what changed.
    const after = new Map((await lookup()).map((s) => [s.id, s]));
    const results = before.flatMap((s) =>
      languages.map((language) => {
        const previous = textIn(s, language);
        const translation = after.has(s.id) ? textIn(after.get(s.id)!, language) : previous;
        return { key: s.fullKey ?? s.key, fileName: s.fileName ?? undefined, language, previous, translation, changed: previous !== translation };
      }),
    );
    for (const r of results.filter((x) => x.changed)) {
      logHuman(`${pc.green('✓')} ${r.key} [${r.language}]\n  ${pc.dim(String(r.previous))}\n  ${r.translation}`);
    }
    logHuman(pc.green(`${results.filter((r) => r.changed).length} of ${results.length} translation(s) changed.`));
    return { ...base, status: 'completed', results };
  });
}
