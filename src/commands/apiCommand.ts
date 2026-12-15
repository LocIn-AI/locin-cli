// Shared by the commands that are thin wrappers over one API area (improve, style, documents).
import pc from 'picocolors';
import type { AxiosInstance } from 'axios';
import type { ParsedArgs } from '../cli/types';
import { withAuthenticatedApiClient } from '../services/api/session';
import { DeviceAuthorizationError } from '../services/api/auth';
import { readCliConfig } from '../services/fs/config';
import { isJsonMode, logError, logHuman, CommandFailure } from '../cli/output';
import { EXIT_AUTH_FAILURE, EXIT_ERROR, EXIT_VALIDATION } from '../cli/exitCodes';
import { toErrorMessage } from '../utils/errors';

export function getStringArg(args: ParsedArgs, ...names: string[]): string | undefined {
  for (const name of names) {
    const val = args[name];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

export function getListArg(args: ParsedArgs, ...names: string[]): string[] | undefined {
  for (const name of names) {
    const val = args[name];
    const parts = (Array.isArray(val) ? val : typeof val === 'string' ? [val] : [])
      .flatMap((s) => String(s).split(','))
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length) return parts;
  }
  return undefined;
}

export function getNumberArg(args: ParsedArgs, ...names: string[]): number | undefined {
  for (const name of names) {
    const val = args[name];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && /^\d+$/.test(val.trim())) return Number(val.trim());
  }
  return undefined;
}

/** Positional arguments after the command (and subcommand), as strings. */
export function positionals(args: ParsedArgs, from: number): string[] {
  return (args._ ?? []).slice(from).map((v) => String(v).trim()).filter(Boolean);
}

export function fail(code: number, message: string, data?: unknown) {
  logError(pc.red(message));
  return new CommandFailure(code, message, data);
}

/** The API's own message for an error response, else the generic text. */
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
 * A 401 goes back to withAuthenticatedApiClient (it can refresh a login). Anything else ends
 * the command with the API's own reason: 403 (plan limit, missing key scope) exits 2, other
 * 4xx exit 3, 5xx and network errors exit 1.
 */
export function apiFailure(error: unknown, what: string, data?: unknown) {
  const status = (error as { response?: { status?: number } })?.response?.status;
  if (status === 401 || (status === undefined && !(error as { isAxiosError?: boolean })?.isAxiosError)) throw error;
  const code = status === 403 ? EXIT_AUTH_FAILURE : status !== undefined && status < 500 ? EXIT_VALIDATION : EXIT_ERROR;
  return fail(code, `${what} failed: ${apiMessage(error)}`, data);
}

/** --project-id, then .locin-cli.json, then LOCIN_PROJECT_ID. */
export async function resolveProjectId(args: ParsedArgs, repoRoot: string): Promise<number | CommandFailure> {
  const cfg = await readCliConfig(repoRoot);
  const id =
    getNumberArg(args, 'project-id', 'project') ??
    cfg.projectId ??
    (process.env.LOCIN_PROJECT_ID ? Number(process.env.LOCIN_PROJECT_ID) : undefined);
  if (!id || !Number.isInteger(id)) {
    return fail(EXIT_VALIDATION, 'No project specified. Use --project-id <id> or set LOCIN_PROJECT_ID.');
  }
  return id;
}

export async function withClient<T>(args: ParsedArgs, run: (client: AxiosInstance) => Promise<T>) {
  try {
    return await withAuthenticatedApiClient(
      {
        baseUrl: getStringArg(args, 'api-base-url'),
        token: getStringArg(args, 'token'),
        interactive: Boolean(process.stdin.isTTY) && !isJsonMode(),
        onInfo: (message) => logHuman(pc.dim(message)),
      },
      run,
    );
  } catch (error) {
    if (error instanceof DeviceAuthorizationError) {
      return fail(EXIT_AUTH_FAILURE, error.code === 'auth_failed' && error.message ? error.message : 'Authentication failed. Run: locin auth login');
    }
    throw error;
  }
}

/** --timeout <seconds> for --wait; 0 or absent means no limit. */
export const waitTimeoutMs = (args: ParsedArgs) => (getNumberArg(args, 'timeout') ?? 0) * 1000;
