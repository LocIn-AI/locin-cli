import type { AxiosInstance } from 'axios';

type JobStatus = 'pending' | 'processing' | 'completed' | 'failed' | string;

type JobInfo = {
  id: string;
  status: JobStatus;
  progress?: number;
  [key: string]: unknown;
};

export async function fetchJob(client: AxiosInstance, jobId: string): Promise<JobInfo> {
  const res = await client.get<JobInfo>(`/api/v1/jobs/${jobId}`);
  return res.data;
}

export async function pollJobUntilDone(
  client: AxiosInstance,
  jobId: string,
  options: { timeoutMs?: number; intervalMs?: number; onProgress?: (job: JobInfo) => void } = {},
): Promise<JobInfo> {
  const timeout = options.timeoutMs ?? 0;
  const interval = options.intervalMs ?? 3000;
  const start = Date.now();

  while (true) {
    const job = await fetchJob(client, jobId);
    options.onProgress?.(job);

    if (job.status === 'completed' || job.status === 'failed') {
      return job;
    }

    if (timeout > 0 && Date.now() - start >= timeout) {
      throw new Error(`Job ${jobId} timed out after ${Math.round(timeout / 1000)}s (status: ${job.status})`);
    }

    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}
