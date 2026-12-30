import type { AxiosInstance } from 'axios';
import { apiErrorReason } from '../../utils/errors';
import { createApiClient, DEFAULT_API_BASE_URL } from './client';
import {
  DeviceAuthorizationError,
  clearCliAuthSession,
  readCliAuthSession,
  refreshCliToken,
  runDeviceAuthorizationFlow,
  type CliAuthSession,
} from './auth';

export type ApiAuthOptions = {
  baseUrl?: string;
  token?: string;
  interactive?: boolean;
  cachePath?: string;
  onInfo?: (message: string) => void;
};

function getHttpStatus(error: unknown): number | undefined {
  const candidate = error as { response?: { status?: number } };
  return candidate?.response?.status;
}

/**
 * A 403 is a plan limit, a missing key scope, a dashboard-only endpoint or missing project access, and
 * only the API's message says which. A new login fixes none of them.
 */
function forbiddenError(error: unknown) {
  const reason = apiErrorReason(error)?.replace(/[.\s]+$/, '');
  let message = 'LocIn refused the request (403) without giving a reason. Check your access to the project, your plan and, for an API key, its scopes.';
  if (reason) {
    message = `LocIn refused the request (403): ${reason}.`;
    if (/limit reached|insufficient (tokens|credits)|free plan includes/i.test(reason)) {
      message += ' See your plan and credits at https://app.locin.dev.';
    } else if (/missing required scopes: |endpoint requires: /i.test(reason)) {
      message += ' Create a key with that scope at https://app.locin.dev (Settings > Developer).';
    }
  }
  // Commands print the message of an auth_failed error and exit 2, the documented code for a 403.
  return new DeviceAuthorizationError('auth_failed', message);
}

function isSessionExpired(session: CliAuthSession) {
  if (!session.expiresAt) return false;
  const expiresAtMs = new Date(session.expiresAt).getTime();
  if (!Number.isFinite(expiresAtMs)) return false;
  return Date.now() >= expiresAtMs - 30_000;
}

async function refreshIfPossible(
  anonymousClient: AxiosInstance,
  session: CliAuthSession | null,
  options: ApiAuthOptions,
): Promise<CliAuthSession | null> {
  if (!session?.refreshToken) return null;
  try {
    const refreshed = await refreshCliToken(anonymousClient, session.refreshToken);
    await runWriteSession(refreshed, options.cachePath);
    return refreshed;
  } catch {
    return null;
  }
}

async function runWriteSession(session: CliAuthSession, cachePath?: string) {
  const { writeCliAuthSession } = await import('./auth.js');
  await writeCliAuthSession(session, cachePath);
}

export async function authenticateCli(
  options: ApiAuthOptions = {},
): Promise<{ client: AxiosInstance; session: CliAuthSession; baseUrl: string }> {
  const baseUrl = String(options.baseUrl ?? process.env.LOCIN_API_BASE_URL ?? DEFAULT_API_BASE_URL).trim() || DEFAULT_API_BASE_URL;
  const anonymousClient = createApiClient(baseUrl);

  const session = await runDeviceAuthorizationFlow(anonymousClient, {
    openBrowser: options.interactive !== false,
    cachePath: options.cachePath,
    onInfo: options.onInfo,
    onVerificationUrl: (url) => {
      options.onInfo?.('Open this URL in your browser (or copy if it did not open):');
      options.onInfo?.(url);
    },
  });

  options.onInfo?.('Authentication completed.');

  return {
    client: createApiClient(baseUrl, session.accessToken),
    session,
    baseUrl,
  };
}

export async function ensureAuthenticatedApiClient(
  options: ApiAuthOptions = {},
): Promise<{ client: AxiosInstance; session: CliAuthSession | null; baseUrl: string }> {
  const baseUrl = String(options.baseUrl ?? process.env.LOCIN_API_BASE_URL ?? DEFAULT_API_BASE_URL).trim() || DEFAULT_API_BASE_URL;

  const effectiveToken = (typeof options.token === 'string' && options.token.trim().length > 0)
    ? options.token.trim()
    : (process.env.LOCIN_API_KEY ?? '').trim() || undefined;

  if (effectiveToken) {
    return {
      client: createApiClient(baseUrl, effectiveToken),
      session: null,
      baseUrl,
    };
  }

  const anonymousClient = createApiClient(baseUrl);
  const cachedSession = await readCliAuthSession(options.cachePath);

  if (cachedSession && !isSessionExpired(cachedSession)) {
    return {
      client: createApiClient(baseUrl, cachedSession.accessToken),
      session: cachedSession,
      baseUrl,
    };
  }

  const refreshed = await refreshIfPossible(anonymousClient, cachedSession, options);
  if (refreshed) {
    return {
      client: createApiClient(baseUrl, refreshed.accessToken),
      session: refreshed,
      baseUrl,
    };
  }

  if (cachedSession) {
    await clearCliAuthSession(options.cachePath);
  }

  if (options.interactive === false) {
    throw new DeviceAuthorizationError('auth_required', 'Authentication is required. Please run the auth flow again.');
  }

  options.onInfo?.('Authentication required. Opening browser...');
  return authenticateCli(options);
}

export async function withAuthenticatedApiClient<T>(
  options: ApiAuthOptions,
  task: (client: AxiosInstance) => Promise<T>,
): Promise<T> {
  const first = await ensureAuthenticatedApiClient(options);

  try {
    return await task(first.client);
  } catch (error) {
    const status = getHttpStatus(error);
    if (status === 403) throw forbiddenError(error);
    if (status !== 401) throw error;

    // An API key (first.session is null) or a non-interactive run (CI) can't be fixed by a
    // browser login; starting the device flow there just polls for minutes before failing.
    if (first.session === null || options.interactive === false || process.env.CI) {
      throw new DeviceAuthorizationError(
        'auth_failed',
        first.session === null
          ? `The API key was rejected (${status}). Check --token or LOCIN_API_KEY.`
          : `Authentication failed (${status}). Run "locin auth" on your machine, or set LOCIN_API_KEY in CI.`,
      );
    }

    const loginFailed = () =>
      new DeviceAuthorizationError('auth_failed', 'Authentication failed. Please start authentication again and retry.');
    const retried = await authenticateCli(options).catch(() => {
      throw loginFailed();
    });
    try {
      return await task(retried.client);
    } catch (retryError) {
      const retryStatus = getHttpStatus(retryError);
      if (retryStatus === 403) throw forbiddenError(retryError);
      if (retryStatus === 401) throw loginFailed();
      throw retryError;
    }
  }
}
