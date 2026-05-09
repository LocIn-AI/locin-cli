import type { AxiosInstance } from 'axios';
import * as crypto from 'node:crypto';
import type { CandidateContext } from '../../reports/candidateStrings';

const CLASSIFY_ENDPOINT = 'api/v1/cli/string-classifier/classify';

// Server caps batches at 200 (ArrayMaxSize on ClassifyRequestDto).
const MAX_BATCH_SIZE = 200;

// Wire shape — matches the server's CandidateDto exactly. The local Candidate
// type carries snippet/enclosingFunction too; we serialize the same fields
// on the wire.
export type WireCandidate = {
  hash: string;
  text: string;
  snippet: string;
  context: CandidateContext;
  enclosingFunction?: string;
  filePath: string;
  line: number;
  column: number;
};

export type ClassifyResult = {
  hash: string;
  isUserFacing: boolean;
  highConfidence: boolean;
  suggestedKey?: string;
};

export type ClassifyMeta = {
  elapsedMs: number;
  cached: number;
  ruleClassified: number;
  aiClassified: number;
};

export type ClassifyResponse = {
  results: ClassifyResult[];
  meta: ClassifyMeta;
};

export type ClassifierError = {
  status?: number;
  message: string;
  code:
    | 'auth_required'      // 401
    | 'forbidden'          // 403 (free plan, scope missing)
    | 'not_found'          // 404 (project not member, etc.)
    | 'conflict'           // 409 (idem replay mismatch)
    | 'rate_limited'       // 429
    | 'bad_request'        // 400
    | 'server_error'       // 5xx
    | 'network'            // no response
    | 'unknown';
};

export class ClassifierApiError extends Error {
  status?: number;
  code: ClassifierError['code'];

  constructor(info: ClassifierError) {
    super(info.message);
    this.name = 'ClassifierApiError';
    this.status = info.status;
    this.code = info.code;
  }
}

function classifyHttpError(error: unknown): ClassifierError {
  const e = error as { response?: { status?: number; data?: any }; message?: string };
  const status = e?.response?.status;
  const serverMessage =
    typeof e?.response?.data?.message === 'string'
      ? e.response.data.message
      : Array.isArray(e?.response?.data?.message)
        ? e.response.data.message.join('; ')
        : (e?.message ?? 'Classify request failed');

  if (status === 400) return { status, message: serverMessage, code: 'bad_request' };
  if (status === 401) return { status, message: serverMessage, code: 'auth_required' };
  if (status === 403) return { status, message: serverMessage, code: 'forbidden' };
  if (status === 404) return { status, message: serverMessage, code: 'not_found' };
  if (status === 409) return { status, message: serverMessage, code: 'conflict' };
  if (status === 429) return { status, message: serverMessage, code: 'rate_limited' };
  if (status && status >= 500) return { status, message: serverMessage, code: 'server_error' };
  if (!status) return { message: serverMessage, code: 'network' };
  return { status, message: serverMessage, code: 'unknown' };
}

function chunk<T>(items: T[], size: number): T[][] {
  if (items.length === 0) return [];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function newIdempotencyKey(): string {
  // UUID v4, no hyphens stripped — matches the server's printable-ASCII
  // no-whitespace pattern with room to spare.
  return crypto.randomUUID();
}

function shouldRetry(code: ClassifierError['code']): boolean {
  return code === 'rate_limited' || code === 'server_error' || code === 'network';
}

async function postBatch(
  client: AxiosInstance,
  projectId: number,
  batch: WireCandidate[],
): Promise<ClassifyResponse> {
  const idempotencyKey = newIdempotencyKey();
  const body = { projectId, version: 1, candidates: batch };

  let attempt = 0;
  // One retry for transient classes. Two attempts total — beyond that we'd be
  // hammering an already-struggling server. Orchestrator can decide whether to
  // skip Pass 2 entirely if every batch fails.
  while (true) {
    try {
      const response = await client.post<ClassifyResponse>(CLASSIFY_ENDPOINT, body, {
        headers: { 'Idempotency-Key': idempotencyKey },
      });
      return response.data;
    } catch (err) {
      const info = classifyHttpError(err);
      if (attempt < 1 && shouldRetry(info.code)) {
        attempt++;
        // Short, fixed backoff. The 429 path on the server already has a
        // throttler-driven Retry-After window; we just need to not pile on.
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      throw new ClassifierApiError(info);
    }
  }
}

export type ClassifyAllResult = {
  results: ClassifyResult[];
  totalRequested: number;
  successfulBatches: number;
  failedBatches: number;
  errors: ClassifierError[];
  meta: { elapsedMs: number };
};

/**
 * Classify a list of candidates by chunking into server-sized batches and
 * posting each. Per-batch failures are recorded but don't abort the whole
 * run — the orchestrator gets back a partial-results object and decides
 * whether the result set is usable.
 */
export async function classifyCandidates(
  client: AxiosInstance,
  projectId: number,
  candidates: WireCandidate[],
): Promise<ClassifyAllResult> {
  const start = Date.now();
  if (candidates.length === 0) {
    return {
      results: [],
      totalRequested: 0,
      successfulBatches: 0,
      failedBatches: 0,
      errors: [],
      meta: { elapsedMs: 0 },
    };
  }

  const batches = chunk(candidates, MAX_BATCH_SIZE);
  const results: ClassifyResult[] = [];
  const errors: ClassifierError[] = [];
  let successfulBatches = 0;
  let failedBatches = 0;

  for (const batch of batches) {
    try {
      const res = await postBatch(client, projectId, batch);
      results.push(...res.results);
      successfulBatches++;
    } catch (err) {
      failedBatches++;
      if (err instanceof ClassifierApiError) {
        errors.push({ status: err.status, code: err.code, message: err.message });
        // Non-recoverable fatal classes — abort fast rather than retry every
        // batch with the same broken auth/plan/project state.
        if (err.code === 'auth_required' || err.code === 'forbidden' || err.code === 'not_found') {
          throw err;
        }
      } else {
        const message = err instanceof Error ? err.message : String(err);
        errors.push({ message, code: 'unknown' });
      }
    }
  }

  return {
    results,
    totalRequested: candidates.length,
    successfulBatches,
    failedBatches,
    errors,
    meta: { elapsedMs: Date.now() - start },
  };
}
