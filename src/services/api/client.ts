import axios from 'axios';

// Production API. Override with the LOCIN_API_BASE_URL env var or the
// --api-base-url flag for local/dev work (e.g. http://localhost:5000).
export const DEFAULT_API_BASE_URL = 'https://api.locin.dev';
const DEFAULT_API_TIMEOUT_MS = 20_000;

function resolveApiTimeoutMs() {
  const raw = Number(process.env.LOCIN_HTTP_TIMEOUT_MS ?? '');
  if (Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  return DEFAULT_API_TIMEOUT_MS;
}

function buildAuthHeaders(token?: string): Record<string, string> | undefined {
  if (!token) return undefined;
  if (token.startsWith('lk_')) {
    return { 'X-API-Key': token };
  }
  return { Authorization: `Bearer ${token}` };
}

export function createApiClient(baseUrl = DEFAULT_API_BASE_URL, token?: string) {
  return axios.create({
    baseURL: baseUrl,
    headers: buildAuthHeaders(token),
    timeout: resolveApiTimeoutMs(),
  });
}

export function createLocalApiClient(token?: string) {
  return createApiClient(DEFAULT_API_BASE_URL, token);
}
