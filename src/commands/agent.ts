import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { withAuthenticatedApiClient } from '../services/api/session';
import { DeviceAuthorizationError } from '../services/api/auth';
import {
  prepareAgentTranslation,
  submitAgentTranslations,
  type AgentIssue,
  type AgentSubmitResponse,
} from '../services/api/agent';
import { chunk, parseSubmitInput } from '../services/agent/submitInput';
import { readCliConfig } from '../services/fs/config';
import { isJsonMode, logError, CommandFailure } from '../cli/output';
import { EXIT_AUTH_FAILURE, EXIT_ERROR, EXIT_VALIDATION } from '../cli/exitCodes';

/** The API takes up to 500 per call; 200 keeps each request small. */
const SUBMIT_CHUNK = 200;

const USAGE = `Usage:
  locin agent prepare --languages de,fr [--files common,checkout] [--limit 100] [--all] [--project-id <id>]
  locin agent submit <file.json | -> [--model <id>] [--agent <name>] [--session <sessionId>] [--project-id <id>]`;

function getStringArg(args: ParsedArgs, ...names: string[]): string | undefined {
  for (const name of names) {
    const val = args[name];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

function getListArg(args: ParsedArgs, ...names: string[]): string[] | undefined {
  for (const name of names) {
    const val = args[name];
    if (typeof val === 'string' && val.trim()) return val.split(',').map((s) => s.trim()).filter(Boolean);
    if (Array.isArray(val)) return val.flatMap((s) => String(s).split(',')).map((s) => s.trim()).filter(Boolean);
  }
  return undefined;
}

function getNumberArg(args: ParsedArgs, ...names: string[]): number | undefined {
  for (const name of names) {
    const val = args[name];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && /^\d+$/.test(val.trim())) return Number(val.trim());
  }
  return undefined;
}

/** Writes to stderr: stdout carries only the JSON (prepare) or the result (submit). */
function note(message: string) {
  process.stderr.write(message + '\n');
}

async function readInput(source: string): Promise<string> {
  if (source === '-') {
    const parts: Buffer[] = [];
    for await (const part of process.stdin) parts.push(Buffer.from(part));
    return Buffer.concat(parts).toString('utf8');
  }
  return fs.readFile(path.resolve(source), 'utf8');
}

export async function agentCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const sub = String((args._ ?? [])[1] ?? '').toLowerCase();
  if (sub !== 'prepare' && sub !== 'submit') {
    logError(sub ? pc.red(`Unknown agent subcommand: ${sub}`) : pc.red('Missing agent subcommand.'));
    logError(USAGE);
    return new CommandFailure(EXIT_VALIDATION, sub ? `Unknown agent subcommand: ${sub}` : 'Missing agent subcommand (prepare or submit).');
  }

  const cfg = await readCliConfig(repoRoot);
  const projectId =
    getNumberArg(args, 'project-id', 'project') ??
    cfg.projectId ??
    (process.env.LOCIN_PROJECT_ID ? Number(process.env.LOCIN_PROJECT_ID) : undefined);
  if (!projectId || !Number.isInteger(projectId)) {
    logError(pc.red('No project specified. Use --project-id <id> or set LOCIN_PROJECT_ID.'));
    return new CommandFailure(EXIT_VALIDATION, 'No project specified. Use --project-id <id> or set LOCIN_PROJECT_ID.');
  }

  // Read and check the input before authenticating, so a bad file fails fast.
  let submitInput: ReturnType<typeof parseSubmitInput> | undefined;
  if (sub === 'submit') {
    const source = (args._ ?? [])[2];
    if (source == null || String(source).trim() === '') {
      logError(pc.red('Give a JSON file, or - to read from stdin.'));
      logError(USAGE);
      return new CommandFailure(EXIT_VALIDATION, 'Missing input: give a JSON file, or - to read from stdin.');
    }
    try {
      submitInput = parseSubmitInput(await readInput(String(source)));
    } catch (error) {
      const message = (error as Error).message;
      logError(pc.red(message));
      return new CommandFailure(EXIT_VALIDATION, message);
    }
  }

  let languages: string[] | undefined;
  if (sub === 'prepare') {
    languages =
      getListArg(args, 'languages', 'lang', 'l') ??
      ((process.env.LOCIN_LANGUAGES ?? '').trim() ? process.env.LOCIN_LANGUAGES!.split(',').map((s) => s.trim()).filter(Boolean) : undefined);
    if (!languages?.length) {
      logError(pc.red('No target languages specified. Use --languages de,fr or set LOCIN_LANGUAGES.'));
      return new CommandFailure(EXIT_VALIDATION, 'No target languages specified. Use --languages de,fr or set LOCIN_LANGUAGES.');
    }
  }

  try {
    return await withAuthenticatedApiClient(
      {
        baseUrl: getStringArg(args, 'api-base-url'),
        token: getStringArg(args, 'token'),
        interactive: Boolean(process.stdin.isTTY) && !isJsonMode(),
        onInfo: (message) => note(pc.dim(message)),
      },
      async (client) => {
        if (sub === 'prepare') {
          const result = await prepareAgentTranslation(client, projectId, {
            languages: languages!,
            fileNames: getListArg(args, 'files', 'file'),
            onlyMissing: !args.all,
            limit: getNumberArg(args, 'limit'),
          });
          if (!isJsonMode()) {
            process.stdout.write(JSON.stringify(result, null, 2) + '\n');
            note(
              pc.dim(
                `${result.items.length} item(s), ${result.remaining} more after these. Translate each maskedText into its languages ` +
                  '(keep every ⟦n⟧ once), then: locin agent submit <file.json> --model <your-model> --agent <your-client>',
              ),
            );
          }
          return result;
        }

        const input = submitInput!;
        const sessionId = getStringArg(args, 'session', 'session-id') ?? input.sessionId;
        const merged: AgentSubmitResponse & { jobIds: string[] } = {
          jobId: '',
          jobIds: [],
          accepted: [],
          rejected: [],
          summary: { accepted: 0, rejected: 0, warnings: 0 },
        };
        for (const part of chunk(input.translations, SUBMIT_CHUNK)) {
          const res = await submitAgentTranslations(client, projectId, {
            sessionId,
            agent: getStringArg(args, 'agent'),
            model: getStringArg(args, 'model'),
            translations: part,
          });
          if (res.jobId) merged.jobIds.push(res.jobId);
          merged.accepted.push(...(res.accepted ?? []));
          merged.rejected.push(...(res.rejected ?? []));
          merged.summary.accepted += res.summary?.accepted ?? res.accepted?.length ?? 0;
          merged.summary.rejected += res.summary?.rejected ?? res.rejected?.length ?? 0;
          merged.summary.warnings += res.summary?.warnings ?? 0;
        }
        merged.jobId = merged.jobIds[merged.jobIds.length - 1] ?? '';

        if (!isJsonMode()) printSubmitResult(merged);
        if (merged.rejected.length > 0) {
          return new CommandFailure(
            EXIT_ERROR,
            `${merged.summary.rejected} translation(s) rejected. Fix them using the issues and submit them again.`,
            merged,
          );
        }
        return merged;
      },
    );
  } catch (error) {
    if (error instanceof DeviceAuthorizationError) {
      const message = error.code === 'auth_failed' && error.message ? error.message : 'Authentication failed. Run: locin auth login';
      logError(pc.red(message));
      return new CommandFailure(EXIT_AUTH_FAILURE, message);
    }
    throw error;
  }
}

function printSubmitResult(res: AgentSubmitResponse & { jobIds: string[] }) {
  const out = (line: string) => process.stdout.write(line + '\n');
  const { accepted, rejected, warnings } = res.summary;
  const issueText = (i: AgentIssue) => `${i.code}: ${i.message}`;
  out(
    `${rejected === 0 ? pc.green('✓') : pc.red('✗')} Stored ${accepted}, rejected ${rejected}, ${warnings} warning(s)` +
      (res.jobIds.length ? pc.dim(` (job ${res.jobIds.join(', ')})`) : ''),
  );
  if (res.rejected.length) {
    out('');
    out(pc.bold('Rejected (not stored):'));
    for (const r of res.rejected) out(`  ${pc.red('✗')} ${r.stringId} [${r.language}] ${r.issues.map(issueText).join('; ')}`);
  }
  const warned = res.accepted.filter((a) => a.warnings?.length);
  if (warned.length) {
    out('');
    out(pc.bold('Stored with warnings:'));
    for (const a of warned) out(`  ${pc.yellow('!')} ${a.stringId} [${a.language}] ${a.warnings.map(issueText).join('; ')}`);
  }
}
