import type { AxiosInstance } from 'axios';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { spawn } from 'node:child_process';

const DEVICE_START_ENDPOINT = 'api/v1/auth/cli/device/start';
const DEVICE_AUTHORIZE_ENDPOINT = 'api/v1/auth/cli/device/authorize';
const DEVICE_TOKEN_ENDPOINT = 'api/v1/auth/cli/device/token';
const REFRESH_ENDPOINT = 'api/v1/auth/refresh/cli';

const DEFAULT_POLL_INTERVAL_MS = 5000;
const DEFAULT_POLL_TIMEOUT_MS = 5 * 60 * 1000;

export type DeviceStartResponse = {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
  [key: string]: unknown;
};

export type DeviceTokenPendingResponse = {
  error: 'authorization_pending' | 'slow_down';
  error_description?: string;
  [key: string]: unknown;
};

export type DeviceTokenApprovedResponse = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  [key: string]: unknown;
};

export type DeviceTokenDeniedResponse = {
  error: 'invalid_grant' | 'access_denied' | 'expired_token';
  error_description?: string;
  [key: string]: unknown;
};

export type DeviceTokenResponse =
  | DeviceTokenPendingResponse
  | DeviceTokenApprovedResponse
  | DeviceTokenDeniedResponse;

export type CliAuthSession = {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  expiresAt?: string;
  obtainedAt: string;
};

export type RunDeviceFlowOptions = {
  pollIntervalMs?: number;
  timeoutMs?: number;
  openBrowser?: boolean;
  cachePath?: string;
  onVerificationUrl?: (url: string) => void;
  onInfo?: (message: string) => void;
};

export class DeviceAuthorizationError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getStringField(record: JsonRecord, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return '';
}

function getNumberField(record: JsonRecord, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
      return Number(value.trim());
    }
  }
  return undefined;
}

function extractDeviceStartPayload(raw: unknown): JsonRecord {
  if (!isRecord(raw)) {
    throw new DeviceAuthorizationError('invalid_start_response', 'start endpoint returned non-object payload');
  }

  const candidates: JsonRecord[] = [raw];
  if (isRecord(raw.data)) candidates.push(raw.data);
  if (isRecord(raw.result)) candidates.push(raw.result);
  if (isRecord(raw.payload)) candidates.push(raw.payload);

  for (const candidate of candidates) {
    const deviceCode = getStringField(candidate, ['device_code', 'deviceCode']);
    if (deviceCode) {
      return candidate;
    }
  }

  return raw;
}

function normalizeDeviceStartResponse(raw: unknown): DeviceStartResponse {
  const payload = extractDeviceStartPayload(raw);
  const deviceCode = getStringField(payload, ['device_code', 'deviceCode']);
  const userCode = getStringField(payload, ['user_code', 'userCode']);
  const verificationUri = getStringField(payload, ['verification_uri', 'verification_url', 'verificationUri', 'verificationUrl']);
  const verificationUriComplete = getStringField(payload, [
    'verification_uri_complete',
    'verification_url_complete',
    'verificationUriComplete',
    'verificationUrlComplete',
  ]);

  if (!deviceCode) {
    throw new DeviceAuthorizationError('missing_device_code', 'start endpoint returned no device_code');
  }

  return {
    ...payload,
    device_code: deviceCode,
    user_code: userCode,
    verification_uri: verificationUri,
    verification_uri_complete: verificationUriComplete,
    expires_in: getNumberField(payload, ['expires_in', 'expiresIn']) ?? 0,
    interval: getNumberField(payload, ['interval', 'poll_interval', 'pollInterval']) ?? 0,
  };
}

function wait(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function toAuthSession(response: DeviceTokenApprovedResponse): CliAuthSession {
  const now = new Date();
  const expiresAt =
    typeof response.expires_in === 'number' && Number.isFinite(response.expires_in)
      ? new Date(now.getTime() + response.expires_in * 1000).toISOString()
      : undefined;

  return {
    accessToken: String(response.access_token),
    refreshToken: String(response.refresh_token),
    tokenType: 'Bearer',
    expiresAt,
    obtainedAt: now.toISOString(),
  };
}

export function getDefaultCliAuthCachePath() {
  return path.resolve(os.homedir(), '.locin', 'auth.json');
}

export async function readCliAuthSession(cachePath = getDefaultCliAuthCachePath()): Promise<CliAuthSession | null> {
  try {
    const raw = await fs.readFile(cachePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<CliAuthSession>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (!parsed.accessToken || !parsed.obtainedAt) return null;

    return {
      accessToken: String(parsed.accessToken),
      refreshToken: String(parsed.refreshToken),
      tokenType: 'Bearer',
      expiresAt: parsed.expiresAt ? String(parsed.expiresAt) : undefined,
      obtainedAt: String(parsed.obtainedAt),
    };
  } catch {
    return null;
  }
}

export async function writeCliAuthSession(
  session: CliAuthSession,
  cachePath = getDefaultCliAuthCachePath(),
): Promise<string> {
  // The file holds a bearer token: only the owner may read it.
  await fs.mkdir(path.dirname(cachePath), { recursive: true, mode: 0o700 });
  await fs.writeFile(cachePath, `${JSON.stringify(session, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await fs.chmod(cachePath, 0o600); // writeFile's mode only applies when the file is created
  return cachePath;
}

export async function clearCliAuthSession(cachePath = getDefaultCliAuthCachePath()) {
  try {
    await fs.unlink(cachePath);
  } catch {
    return;
  }
}

export async function startDeviceAuthorization(client: AxiosInstance): Promise<DeviceStartResponse> {
  const response = await client.post<unknown>(DEVICE_START_ENDPOINT, {});
  return normalizeDeviceStartResponse(response.data);
}

export async function authorizeDeviceCode(
  client: AxiosInstance,
  payload: { device_code?: string; user_code?: string } = {},
): Promise<Record<string, unknown>> {
  const response = await client.post<Record<string, unknown>>(DEVICE_AUTHORIZE_ENDPOINT, payload);
  return response.data;
}

export async function requestDeviceToken(
  client: AxiosInstance,
  payload: { device_code: string },
): Promise<DeviceTokenResponse> {
  try {
    const response = await client.post<DeviceTokenResponse>(DEVICE_TOKEN_ENDPOINT, payload);
    return response.data;
  } catch (err) {
    const e = err as { response?: { data?: unknown } };
    if (e?.response && e.response.data && typeof e.response.data === 'object') {
      return e.response.data as DeviceTokenResponse;
    }
    throw err;
  }
}

export async function refreshCliToken(
  client: AxiosInstance,
  refreshToken: string,
): Promise<CliAuthSession> {
  const response = await client.post<DeviceTokenApprovedResponse>(REFRESH_ENDPOINT, {
    refresh_token: refreshToken,
  });

  return toAuthSession({
    ...response.data,
    status: 'approved',
  });
}

type OpenBrowserAttempt = {
  command: string;
  args: string[];
};

function buildBrowserAttempts(url: string): OpenBrowserAttempt[] {
  const attempts: OpenBrowserAttempt[] = [];
  const browserEnv = String(process.env.BROWSER ?? '').trim();

  if (browserEnv) {
    attempts.push({ command: browserEnv, args: [url] });
  }

  if (process.platform === 'win32') {
    attempts.push({ command: 'cmd', args: ['/c', 'start', '', url] });
  } else if (process.platform === 'darwin') {
    attempts.push({ command: '/usr/bin/open', args: [url] });
    attempts.push({ command: 'open', args: [url] });
  } else {
    attempts.push({ command: 'xdg-open', args: [url] });
    attempts.push({ command: 'gio', args: ['open', url] });
    attempts.push({ command: 'sensible-browser', args: [url] });
  }

  return attempts;
}

function openVerificationUrlWithAttempt(attempt: OpenBrowserAttempt): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(attempt.command, attempt.args, {
      detached: true,
      stdio: 'ignore',
      shell: false,
      env: process.env,
    });

    let handled = false;
    child.once('error', (err) => {
      if (handled) return;
      handled = true;
      reject(new DeviceAuthorizationError('open_failed', err.message));
    });

    child.once('spawn', () => {
      if (handled) return;
      handled = true;
      child.unref();
      resolve();
    });
  });
}

export async function openVerificationUrl(
  url: string,
): Promise<{ opened: boolean; errorMessage?: string }> {
  const trimmedUrl = String(url ?? '').trim();
  if (!trimmedUrl) {
    throw new DeviceAuthorizationError('missing_verification_url', 'verification url is required');
  }

  const attempts = buildBrowserAttempts(trimmedUrl);
  const errors: string[] = [];

  for (const attempt of attempts) {
    try {
      await openVerificationUrlWithAttempt(attempt);
      return { opened: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${attempt.command}: ${message}`);
    }
  }

  return {
    opened: false,
    errorMessage: errors.join(' | '),
  };
}

export async function pollForDeviceToken(
  client: AxiosInstance,
  deviceCode: string,
  options: { intervalMs?: number; timeoutMs?: number } = {},
): Promise<DeviceTokenApprovedResponse> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
  let intervalMs = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const startedAt = Date.now();

  while (Date.now() - startedAt <= timeoutMs) {
    const tokenResponse = await requestDeviceToken(client, { device_code: deviceCode });

    if (tokenResponse.error === undefined && 'access_token' in tokenResponse && 'refresh_token' in tokenResponse) {
      return tokenResponse as DeviceTokenApprovedResponse;
    }

    if (tokenResponse.error === 'invalid_grant' || tokenResponse.error === 'access_denied' || tokenResponse.error === 'expired_token') {
      throw new DeviceAuthorizationError('access_denied', 'device authorization denied');
    }

    if (tokenResponse.error === 'slow_down') {
      intervalMs += 2000;
    }

    await wait(intervalMs);
  }

  throw new DeviceAuthorizationError('timeout', 'device authorization timed out');
}

export async function runDeviceAuthorizationFlow(
  client: AxiosInstance,
  options: RunDeviceFlowOptions = {},
): Promise<CliAuthSession> {
  const started = await startDeviceAuthorization(client);

  const verificationUrl =
    typeof started.verification_uri_complete === 'string' && started.verification_uri_complete
      ? started.verification_uri_complete
      : typeof started.verification_uri === 'string'
        ? started.verification_uri
        : '';

  if (!verificationUrl) {
    const availableKeys = Object.keys(started).join(', ');
    throw new DeviceAuthorizationError(
      'missing_verification_url',
      `start endpoint returned no verification URL (keys: ${availableKeys || 'none'})`,
    );
  }

  options.onVerificationUrl?.(verificationUrl);
  if (started.user_code) {
    options.onInfo?.(`User code: ${started.user_code}`);
  }

  if (options.openBrowser !== false) {
    const openResult = await openVerificationUrl(verificationUrl);
    if (openResult.opened) {
      options.onInfo?.('Browser launch requested.');
    } else {
      options.onInfo?.('Could not open a browser automatically. Continue by opening the URL manually.');
      if (openResult.errorMessage) {
        options.onInfo?.(`Browser launch details: ${openResult.errorMessage}`);
      }
    }
  }

  options.onInfo?.('Waiting for authorization confirmation...');

  const approved = await pollForDeviceToken(client, String(started.device_code), {
    intervalMs: options.pollIntervalMs ?? (typeof started.interval === 'number' ? started.interval * 1000 : undefined),
    timeoutMs: options.timeoutMs,
  });

  const session = toAuthSession(approved);
  await writeCliAuthSession(session, options.cachePath);
  return session;
}
