import type { AxiosInstance } from 'axios';
import type { AgentTranslation } from '../agent/submitInput';

export type AgentIssue = { code: string; severity: 'error' | 'warning'; message: string };

export type AgentPrepareRequest = {
  languages: string[];
  fileNames?: string[];
  stringIds?: number[];
  onlyMissing?: boolean;
  limit?: number;
};

export type AgentPrepareResponse = {
  sessionId: string;
  sourceLanguage: string;
  tone: { summary: string; rules: string[] };
  glossary: Array<{ term: string; doNotTranslate: boolean; translations: Record<string, string> }>;
  instructions: string;
  items: Array<{
    stringId: number;
    key: string;
    sourceText: string;
    maskedText: string;
    placeholders: string[];
    maxLength: number | null;
    context: string | null;
    languages: string[];
  }>;
  remaining: number;
};

export type AgentSubmitRequest = {
  sessionId?: string;
  agent?: string;
  model?: string;
  translations: AgentTranslation[];
};

export type AgentSubmitResponse = {
  jobId: string;
  accepted: Array<{ stringId: number; language: string; warnings: AgentIssue[] }>;
  rejected: Array<{ stringId: number; language: string; issues: AgentIssue[] }>;
  summary: { accepted: number; rejected: number; warnings: number };
};

/** LocIn returns bodies as they are; this also accepts a `{ data: ... }` envelope. */
function unwrap<T>(body: unknown, field: string): T {
  if (body && typeof body === 'object' && !(field in body) && 'data' in body) {
    return (body as { data: T }).data;
  }
  return body as T;
}

export async function prepareAgentTranslation(client: AxiosInstance, projectId: number, body: AgentPrepareRequest) {
  const res = await client.post(`/api/v1/projects/${projectId}/agent/prepare`, body);
  return unwrap<AgentPrepareResponse>(res.data, 'sessionId');
}

export async function submitAgentTranslations(client: AxiosInstance, projectId: number, body: AgentSubmitRequest) {
  const res = await client.post(`/api/v1/projects/${projectId}/agent/submit`, body);
  return unwrap<AgentSubmitResponse>(res.data, 'summary');
}
