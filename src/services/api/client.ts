import axios from 'axios';

export const DEFAULT_API_BASE_URL = 'http://192.168.1.169:5000';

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
  });
}

export function createLocalApiClient(token?: string) {
  return createApiClient(DEFAULT_API_BASE_URL, token);
}
