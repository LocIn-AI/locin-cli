import * as fs from 'node:fs/promises';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { CommandFailure, logError, logHuman } from '../cli/output';
import { EXIT_VALIDATION } from '../cli/exitCodes';
import { extractWritingSamples, joinSamples, WRITING_SAMPLE_MIN_CHARS } from '../services/writingSamples';
import { apiFailure, fail, positionals, resolveProjectId, withClient } from './apiCommand';

const USAGE = `Usage:
  locin style learn <files...> [--apply] [--project-id <id>]`;

// One model call inside the request; the default 20s is too short for it.
const LEARN_TIMEOUT_MS = 90_000;

export async function styleCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const sub = String((args._ ?? [])[1] ?? '').toLowerCase();
  if (sub !== 'learn') {
    logError(USAGE);
    return fail(EXIT_VALIDATION, sub ? `Unknown style subcommand: ${sub}` : 'Missing style subcommand (learn).');
  }
  const files = positionals(args, 2);
  if (files.length === 0) {
    logError(USAGE);
    return fail(EXIT_VALIDATION, 'Give at least one file with your writing (.txt, .md, .json or a ChatGPT / Claude export).');
  }

  // Chat exports are reduced to the user's own messages here; only the capped sample is sent.
  const samples: string[] = [];
  const sources: { file: string; kind: string; samples: number }[] = [];
  for (const file of files) {
    let content: string;
    try {
      content = await fs.readFile(file, 'utf8');
    } catch {
      return fail(EXIT_VALIDATION, `Cannot read ${file}.`);
    }
    const out = extractWritingSamples(file, content);
    samples.push(...out.samples);
    sources.push({ file, kind: out.kind, samples: out.samples.length });
  }
  const text = joinSamples(samples);
  if (text.length < WRITING_SAMPLE_MIN_CHARS) {
    return fail(EXIT_VALIDATION, `Not enough writing to learn from: ${text.length} characters, need at least ${WRITING_SAMPLE_MIN_CHARS}.`, { sources });
  }

  const projectId = await resolveProjectId(args, repoRoot);
  if (projectId instanceof CommandFailure) return projectId;

  return withClient(args, async (client) => {
    let learned: { patch: Record<string, unknown>; analyzedChars: number };
    try {
      const res = await client.post(`/api/v1/tone-profile/${projectId}/learn-from-writing`, { text }, { timeout: LEARN_TIMEOUT_MS });
      learned = res.data;
    } catch (error) {
      return apiFailure(error, 'Style learn', { sources });
    }
    logHuman(pc.dim(`Analyzed ${learned.analyzedChars} characters from ${files.length} file(s).`));
    logHuman(JSON.stringify(learned.patch, null, 2));

    const applied = Boolean(args.apply);
    if (applied) {
      try {
        await client.patch(`/api/v1/tone-profile/${projectId}`, { profile: learned.patch });
      } catch (error) {
        return apiFailure(error, 'Style apply', { ...learned, sources });
      }
      logHuman(pc.green(`✓ Tone profile of project ${projectId} updated.`));
    } else {
      logHuman(pc.dim('Not saved. Run again with --apply to merge this into the tone profile.'));
    }
    return { projectId, ...learned, applied, sources };
  });
}
