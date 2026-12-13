let _jsonMode = false;

export function setJsonMode(enabled: boolean) {
  _jsonMode = enabled;
}

export function isJsonMode(): boolean {
  return _jsonMode;
}

export function logHuman(message: string) {
  if (_jsonMode) {
    process.stderr.write(message + '\n');
  } else {
    // eslint-disable-next-line no-console
    console.log(message);
  }
}

export function logError(message: string) {
  process.stderr.write(message + '\n');
}

export function outputJson(data: unknown) {
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
}

export type CliResult = {
  ok: boolean;
  command: string;
  data?: unknown;
  error?: string;
};

/**
 * Returned by a command that ran but did not succeed (validation failed, a job failed,
 * translations were rejected). runCli prints it as the one final JSON result and exits
 * with its code; `data` keeps the details in that result.
 */
export class CommandFailure {
  constructor(
    readonly exitCode: number,
    readonly error: string,
    readonly data?: unknown,
  ) {}
}

/** The process exit code and the final JSON result for a command's return value. */
export function resolveOutcome(command: string, result: unknown): { exitCode: number; json: CliResult } {
  if (result instanceof CommandFailure) {
    const json: CliResult = { ok: false, command, error: result.error };
    if (result.data !== undefined) json.data = result.data;
    return { exitCode: result.exitCode, json };
  }
  if (result === false) {
    return { exitCode: 1, json: { ok: false, command, error: 'Command failed' } };
  }
  return { exitCode: 0, json: { ok: true, command, data: result ?? null } };
}
