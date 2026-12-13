import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import AdmZip from 'adm-zip';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { withAuthenticatedApiClient } from '../services/api/session';
import { DeviceAuthorizationError } from '../services/api/auth';
import { downloadFastlaneZip, fetchStoreListings, putSourceListing } from '../services/api/store';
import {
  localeDirs,
  pickSourceDir,
  readListingDir,
  resolveMetadataDir,
  safeEntryPath,
  type StorePlatform,
} from '../services/store/fastlane';
import { readCliConfig } from '../services/fs/config';
import { isJsonMode, logError, logHuman, CommandFailure } from '../cli/output';
import { EXIT_AUTH_FAILURE, EXIT_ERROR, EXIT_VALIDATION } from '../cli/exitCodes';
import { toErrorMessage } from '../utils/errors';

const USAGE = `Usage:
  locin store pull [--platform ios|android] [--out fastlane] [--project-id <id>]
  locin store push <fastlane-dir> [--platform ios|android] [--locale <code>] [--project-id <id>]`;

const PLATFORMS: StorePlatform[] = ['ios', 'android'];

function getStringArg(args: ParsedArgs, ...names: string[]): string | undefined {
  for (const name of names) {
    const val = args[name];
    if (typeof val === 'string' && val.trim()) return val.trim();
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

function fail(code: number, message: string, data?: unknown) {
  logError(pc.red(message));
  return new CommandFailure(code, message, data);
}

/** The API's own message for a 4xx (e.g. "No store listings to export"), else the generic text. */
function apiMessage(error: unknown): string {
  const data = (error as { response?: { data?: unknown } })?.response?.data;
  let body: unknown = data;
  if (data instanceof ArrayBuffer || Buffer.isBuffer(data)) {
    try {
      body = JSON.parse(Buffer.from(data as ArrayBuffer).toString('utf8'));
    } catch {
      body = undefined;
    }
  }
  const message = (body as { message?: unknown } | undefined)?.message;
  if (typeof message === 'string') return message;
  if (Array.isArray(message)) return message.join('; ');
  return toErrorMessage(error);
}

/**
 * A 401 goes back to withAuthenticatedApiClient (it can refresh a login). Anything else,
 * a 403 included, ends the command with the API's own reason ("store listings need edit
 * access", a missing key scope, an over-limit field).
 */
function apiFailure(error: unknown, what: string, data?: unknown) {
  const status = (error as { response?: { status?: number } })?.response?.status;
  if (status === 401 || (status === undefined && !(error as { isAxiosError?: boolean })?.isAxiosError)) throw error;
  const code = status === 403 ? EXIT_AUTH_FAILURE : status !== undefined && status < 500 ? EXIT_VALIDATION : EXIT_ERROR;
  return fail(code, `${what} failed: ${apiMessage(error)}`, data);
}

export async function storeCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const sub = String((args._ ?? [])[1] ?? '').toLowerCase();
  if (sub !== 'pull' && sub !== 'push') {
    logError(USAGE);
    return fail(EXIT_VALIDATION, sub ? `Unknown store subcommand: ${sub}` : 'Missing store subcommand (pull or push).');
  }

  const platformArg = getStringArg(args, 'platform')?.toLowerCase();
  if (platformArg && !PLATFORMS.includes(platformArg as StorePlatform)) {
    return fail(EXIT_VALIDATION, `--platform must be ios or android, not ${platformArg}.`);
  }
  const platform = platformArg as StorePlatform | undefined;

  const cfg = await readCliConfig(repoRoot);
  const projectId =
    getNumberArg(args, 'project-id', 'project') ??
    cfg.projectId ??
    (process.env.LOCIN_PROJECT_ID ? Number(process.env.LOCIN_PROJECT_ID) : undefined);
  if (!projectId || !Number.isInteger(projectId)) {
    return fail(EXIT_VALIDATION, 'No project specified. Use --project-id <id> or set LOCIN_PROJECT_ID.');
  }

  // push: read the folder before authenticating, so a wrong path fails fast.
  let metadataDir: string | null = null;
  if (sub === 'push') {
    const input = (args._ ?? [])[2];
    if (input == null || String(input).trim() === '') {
      logError(USAGE);
      return fail(EXIT_VALIDATION, 'Give the fastlane folder to push, e.g. locin store push fastlane');
    }
    metadataDir = await resolveMetadataDir(String(input));
    if (!metadataDir) return fail(EXIT_VALIDATION, `No fastlane metadata folder in ${String(input)} (looked for metadata/).`);
  }

  try {
    return await withAuthenticatedApiClient(
      {
        baseUrl: getStringArg(args, 'api-base-url'),
        token: getStringArg(args, 'token'),
        interactive: Boolean(process.stdin.isTTY) && !isJsonMode(),
        onInfo: (message) => logHuman(pc.dim(message)),
      },
      async (client) => {
        if (sub === 'pull') {
          // Paths are relative to where the command runs (the app folder), like fastlane's own.
          const outDir = path.resolve(getStringArg(args, 'out') ?? 'fastlane');
          let zip: Buffer;
          try {
            zip = await downloadFastlaneZip(client, projectId, platform);
          } catch (error) {
            return apiFailure(error, 'Store pull');
          }
          const written: string[] = [];
          for (const entry of new AdmZip(zip).getEntries()) {
            if (entry.isDirectory) continue;
            const target = safeEntryPath(outDir, entry.entryName);
            if (!target) continue;
            await fs.mkdir(path.dirname(target), { recursive: true });
            await fs.writeFile(target, entry.getData());
            written.push(path.relative(outDir, target));
          }
          logHuman(pc.green(`✓ Wrote ${written.length} file(s) to ${path.relative(process.cwd(), outDir) || '.'}`));
          return { outDir, writtenFiles: written.sort() };
        }

        // push
        let listings: Awaited<ReturnType<typeof fetchStoreListings>>['listings'];
        try {
          ({ listings } = await fetchStoreListings(client, projectId));
        } catch (error) {
          return apiFailure(error, 'Store push');
        }
        const pushed: Array<{ platform: StorePlatform; folder: string; locale: string; fields: string[] }> = [];
        const skipped: string[] = [];
        for (const p of platform ? [platform] : PLATFORMS) {
          const dirs = await localeDirs(metadataDir!, p);
          if (dirs.length === 0) {
            skipped.push(`${p}: no locale folders`);
            continue;
          }
          const source =
            getStringArg(args, 'locale', 'source') ?? listings.find((l) => l.platform === p && l.isSource)?.locale ?? 'en';
          const folder = pickSourceDir(dirs, p, source);
          if (!folder) {
            skipped.push(`${p}: no folder for source locale ${source} (found ${dirs.join(', ')})`);
            continue;
          }
          const root = p === 'ios' ? metadataDir! : path.join(metadataDir!, 'android');
          const fields = await readListingDir(path.join(root, folder), p);
          if (!Object.values(fields).some(Boolean)) {
            skipped.push(`${p}: ${folder} has only empty files`);
            continue;
          }
          try {
            const saved = await putSourceListing(client, projectId, { platform: p, locale: folder, fields });
            pushed.push({ platform: p, folder, locale: saved.locale, fields: Object.keys(fields) });
            logHuman(`${pc.green('✓')} ${p === 'ios' ? 'App Store' : 'Google Play'} source ← ${folder} (${Object.keys(fields).length} field(s))`);
          } catch (error) {
            return apiFailure(error, `Store push (${p}, ${folder})`, { pushed });
          }
        }
        for (const s of skipped) logHuman(pc.dim(`- skipped ${s}`));
        if (pushed.length === 0) return fail(EXIT_VALIDATION, `Nothing to push from ${metadataDir}.`, { skipped });
        return { pushed, skipped };
      },
    );
  } catch (error) {
    if (error instanceof DeviceAuthorizationError) {
      return fail(EXIT_AUTH_FAILURE, error.code === 'auth_failed' && error.message ? error.message : 'Authentication failed. Run: locin auth login');
    }
    throw error;
  }
}
