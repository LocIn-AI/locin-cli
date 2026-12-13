import type { AxiosInstance } from 'axios';
import type { StorePlatform } from '../store/fastlane';

export type StoreListing = {
  id: number;
  platform: StorePlatform;
  locale: string;
  storeLocale: string;
  isSource: boolean;
  status: 'draft' | 'approved';
  fields: Record<string, string | null>;
  trimmedFields: string[];
  updatedAt: string;
};

export async function fetchStoreListings(client: AxiosInstance, projectId: number, platform?: StorePlatform) {
  const res = await client.get(`/api/v1/projects/${projectId}/store-listings`, { params: platform ? { platform } : undefined });
  return res.data as { limits: Record<StorePlatform, Record<string, number>>; listings: StoreListing[] };
}

export async function downloadFastlaneZip(client: AxiosInstance, projectId: number, platform?: StorePlatform): Promise<Buffer> {
  const res = await client.get(`/api/v1/projects/${projectId}/store-listings/export`, {
    params: { format: 'fastlane', ...(platform ? { platform } : {}) },
    responseType: 'arraybuffer',
  });
  return Buffer.from(res.data as ArrayBuffer);
}

export async function putSourceListing(
  client: AxiosInstance,
  projectId: number,
  body: { platform: StorePlatform; locale: string; fields: Record<string, string> },
) {
  const res = await client.put(`/api/v1/projects/${projectId}/store-listings`, body);
  return res.data as StoreListing;
}
