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
