import axios from 'axios';

export const DEFAULT_API_BASE_URL = 'http://192.168.1.169:5000';

export function createApiClient(baseUrl = DEFAULT_API_BASE_URL, token?: string) {
  return axios.create({
    baseURL: baseUrl,
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
}

export function createLocalApiClient(token?: string) {
  return createApiClient(DEFAULT_API_BASE_URL, token);
}
