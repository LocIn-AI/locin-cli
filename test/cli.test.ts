// Runs the built CLI (dist/index.js) as a child process: exit codes and stdout are what CI sees.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import AdmZip from 'adm-zip';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const CLI = path.resolve(__dirname, '../dist/index.js');

type Run = { code: number | null; stdout: string; stderr: string };

function run(args: string[], cwd: string, opts: { stdin?: string; env?: Record<string, string> } = {}): Promise<Run> {
  return new Promise((resolve) => {
    const env = { ...process.env } as NodeJS.ProcessEnv;
    for (const name of ['CI', 'LOCIN_PROJECT_ID', 'LOCIN_LANGUAGES', 'LOCIN_API_BASE_URL']) delete env[name];
    Object.assign(env, { LOCIN_API_KEY: 'lk_test', ...opts.env });
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(opts.stdin ?? '');
  });
}

/** stdout in --json/--ci mode must be exactly one JSON value. */
function singleJson(stdout: string) {
  return JSON.parse(stdout);
}

function fixture(files: Record<string, unknown>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locin-cli-test-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"fixture","version":"1.0.0"}');
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return dir;
}

// ─── Mock LocIn API ───
type Handler = (body: any) => { status?: number; body: unknown };
const routes = new Map<string, Handler>();
const requests: { method: string; url: string; body: any; apiKey?: string }[] = [];
let server: http.Server;
let baseUrl = '';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : undefined;
      requests.push({ method: req.method!, url: req.url!, body, apiKey: req.headers['x-api-key'] as string });
      const handler = routes.get(`${req.method} ${req.url}`);
      const out = handler ? handler(body) : { status: 404, body: { message: `no route ${req.method} ${req.url}` } };
      if (Buffer.isBuffer(out.body)) {
        res.writeHead(out.status ?? 200, { 'content-type': 'application/zip' });
        res.end(out.body);
        return;
      }
      res.writeHead(out.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  routes.clear();
  requests.length = 0;
});

const validateConfig = {
  '.locin-cli.json': { localeOutputPath: 'locales/en/translation.json', sourceLanguage: 'en', targetLanguages: ['de'] },
  'locales/en/translation.json': { greeting: 'Hello {{name}}', title: 'Settings' },
};

describe('validate', () => {
  it('--ci exits 3 and prints one ok:false result when a check fails', async () => {
    const dir = fixture({ ...validateConfig, 'locales/de/translation.json': { greeting: 'Hallo', title: 'Einstellungen' } });
    const r = await run(['validate', '--ci'], dir);
    expect(r.code).toBe(3);
    const out = singleJson(r.stdout);
    expect(out.ok).toBe(false);
    expect(out.command).toBe('validate');
    expect(out.error).toBe('Validation failed: 1 error');
    expect(out.data.passed).toBe(false);
    expect(out.data.issues[0].type).toBe('placeholder_mismatch');
  });

  it('--ci exits 0 and prints one ok:true result when everything passes', async () => {
    const dir = fixture({ ...validateConfig, 'locales/de/translation.json': { greeting: 'Hallo {{name}}', title: 'Einstellungen' } });
    const r = await run(['validate', '--ci'], dir);
    expect(r.code).toBe(0);
    const out = singleJson(r.stdout);
    expect(out).toMatchObject({ ok: true, command: 'validate', data: { passed: true } });
  });

  it('exits 3 without --ci too, and when a target file is not valid JSON', async () => {
    const dir = fixture({ ...validateConfig, 'locales/de/translation.json': '{broken' });
    const r = await run(['validate'], dir);
    expect(r.code).toBe(3);
  });

  it('exits 3 with one result when the source file is missing', async () => {
    const dir = fixture({ '.locin-cli.json': validateConfig['.locin-cli.json'] });
    const r = await run(['validate', '--ci'], dir);
    expect(r.code).toBe(3);
    expect(singleJson(r.stdout)).toMatchObject({ ok: false, error: 'Source file not found: locales/en/translation.json' });
  });
});

describe('translate --wait', () => {
  it('exits 1 with one ok:false result when the job fails', async () => {
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: ['common'] } }));
    routes.set('POST /api/v1/projects/42/translate/batch', () => ({ status: 201, body: { jobId: 'job-1' } }));
    routes.set('GET /api/v1/jobs/job-1', () => ({ body: { id: 'job-1', status: 'failed' } }));
    const dir = fixture({});
    const r = await run(['translate', '--project-id', '42', '--languages', 'de', '--wait', '--ci', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(1);
    const out = singleJson(r.stdout);
    expect(out).toMatchObject({ ok: false, command: 'translate', error: 'Translation job job-1 failed', data: { status: 'failed' } });
  });

  it('exits 0 when the job completes', async () => {
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: ['common'] } }));
    routes.set('POST /api/v1/projects/42/translate/batch', () => ({ status: 201, body: { jobId: 'job-2' } }));
    routes.set('GET /api/v1/jobs/job-2', () => ({ body: { id: 'job-2', status: 'completed' } }));
    const r = await run(['translate', '--project-id', '42', '--languages', 'de', '--wait', '--ci', '--api-base-url', baseUrl], fixture({}));
    expect(r.code).toBe(0);
    expect(singleJson(r.stdout)).toMatchObject({ ok: true, data: { status: 'completed' } });
  });

  it('exits 3 when no languages are given in CI', async () => {
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: ['common'] } }));
    const r = await run(['translate', '--project-id', '42', '--ci', '--api-base-url', baseUrl], fixture({}));
    expect(r.code).toBe(3);
    expect(singleJson(r.stdout)).toMatchObject({ ok: false, command: 'translate' });
  });
});

describe('flow', () => {
  it('--ci without --yes and without i18next exits 3 instead of doing nothing', async () => {
    const r = await run(['flow', '--full', '--ci'], fixture({}));
    expect(r.code).toBe(3);
    expect(singleJson(r.stdout)).toMatchObject({ ok: false, command: 'flow' });
  });
});

describe('agent', () => {
  const prepareBody = {
    sessionId: 'sess-1',
    sourceLanguage: 'en',
    tone: { summary: 'Friendly', rules: [] },
    glossary: [],
    instructions: 'Keep ⟦n⟧.',
    items: [{ stringId: 5, key: 'a', sourceText: 'Hi {{n}}', maskedText: 'Hi ⟦0⟧', placeholders: ['{{n}}'], maxLength: null, context: null, languages: ['de'] }],
    remaining: 0,
  };

  it('prepare prints the prepare JSON on stdout and sends the options', async () => {
    routes.set('POST /api/v1/projects/9/agent/prepare', () => ({ status: 201, body: prepareBody }));
    const r = await run(['agent', 'prepare', '--project-id', '9', '--languages', 'de,fr', '--files', 'common', '--limit', '50', '--all', '--api-base-url', baseUrl], fixture({}));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual(prepareBody);
    expect(requests[0]).toMatchObject({
      apiKey: 'lk_test',
      body: { languages: ['de', 'fr'], fileNames: ['common'], onlyMissing: false, limit: 50 },
    });
  });

  it('prepare works outside a package.json project and reads the project from the env', async () => {
    routes.set('POST /api/v1/projects/9/agent/prepare', () => ({ status: 201, body: prepareBody }));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locin-cli-nopkg-'));
    const r = await run(['agent', 'prepare', '--languages', 'de', '--json', '--api-base-url', baseUrl], dir, { env: { LOCIN_PROJECT_ID: '9' } });
    expect(r.code).toBe(0);
    expect(singleJson(r.stdout)).toEqual({ ok: true, command: 'agent', data: prepareBody });
    expect(requests[0]!.body.onlyMissing).toBe(true);
  });

  const submitOk = { jobId: 'j1', accepted: [{ stringId: 5, language: 'de', warnings: [] }], rejected: [], summary: { accepted: 1, rejected: 0, warnings: 0 } };
  const submitRejected = {
    jobId: 'j2',
    accepted: [],
    rejected: [{ stringId: 5, language: 'de', issues: [{ code: 'placeholder_missing', severity: 'error', message: '⟦0⟧ is missing' }] }],
    summary: { accepted: 0, rejected: 1, warnings: 0 },
  };

  it('submit from a file exits 0 when nothing is rejected, with sessionId, model and agent', async () => {
    routes.set('POST /api/v1/projects/9/agent/submit', () => ({ status: 201, body: submitOk }));
    const dir = fixture({ 'out.json': { sessionId: 'sess-1', translations: [{ stringId: 5, language: 'de', text: 'Hallo ⟦0⟧' }] } });
    const r = await run(['agent', 'submit', 'out.json', '--project-id', '9', '--model', 'm-1', '--agent', 'claude-code', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Stored 1, rejected 0');
    expect(requests[0]!.body).toEqual({ sessionId: 'sess-1', agent: 'claude-code', model: 'm-1', translations: [{ stringId: 5, language: 'de', text: 'Hallo ⟦0⟧' }] });
  });

  it('submit from stdin exits 1 and lists the rejected items', async () => {
    routes.set('POST /api/v1/projects/9/agent/submit', () => ({ status: 201, body: submitRejected }));
    const r = await run(['agent', 'submit', '-', '--project-id', '9', '--api-base-url', baseUrl], fixture({}), {
      stdin: JSON.stringify([{ stringId: 5, language: 'de', text: 'Hallo' }]),
    });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('Stored 0, rejected 1');
    expect(r.stdout).toContain('5 [de] placeholder_missing: ⟦0⟧ is missing');
  });

  it('submit --json exits 1 with one ok:false result that carries the rejections', async () => {
    routes.set('POST /api/v1/projects/9/agent/submit', () => ({ status: 201, body: submitRejected }));
    const r = await run(['agent', 'submit', '-', '--project-id', '9', '--json', '--api-base-url', baseUrl], fixture({}), {
      stdin: JSON.stringify({ translations: [{ stringId: 5, language: 'de', text: 'Hallo' }] }),
    });
    expect(r.code).toBe(1);
    const out = singleJson(r.stdout);
    expect(out.ok).toBe(false);
    expect(out.data.rejected).toHaveLength(1);
    expect(out.data.summary).toEqual({ accepted: 0, rejected: 1, warnings: 0 });
  });

  it('submit splits more than 200 translations into several calls', async () => {
    let n = 0;
    routes.set('POST /api/v1/projects/9/agent/submit', (body) => ({
      status: 201,
      body: { jobId: `j${++n}`, accepted: body.translations.map((t: any) => ({ ...t, warnings: [] })), rejected: [], summary: { accepted: body.translations.length, rejected: 0, warnings: 0 } },
    }));
    const many = Array.from({ length: 450 }, (_, i) => ({ stringId: i + 1, language: 'de', text: 'x' }));
    const r = await run(['agent', 'submit', '-', '--project-id', '9', '--json', '--api-base-url', baseUrl], fixture({}), { stdin: JSON.stringify(many) });
    expect(r.code).toBe(0);
    expect(requests.map((q) => q.body.translations.length)).toEqual([200, 200, 50]);
    expect(singleJson(r.stdout).data).toMatchObject({ jobIds: ['j1', 'j2', 'j3'], summary: { accepted: 450, rejected: 0 } });
  });

  it('submit exits 3 on invalid input without calling the API', async () => {
    const r = await run(['agent', 'submit', '-', '--project-id', '9', '--ci', '--api-base-url', baseUrl], fixture({}), {
      stdin: '[{"stringId": 0, "language": "de", "text": "x"}]',
    });
    expect(r.code).toBe(3);
    expect(singleJson(r.stdout).error).toMatch(/#0: stringId must be a positive integer/);
    expect(requests).toHaveLength(0);
  });

  it('exits 3 on an unknown subcommand', async () => {
    const r = await run(['agent', 'translate', '--ci'], fixture({}));
    expect(r.code).toBe(3);
  });
});

describe('store', () => {
  function metadataZip() {
    const zip = new AdmZip();
    zip.addFile('metadata/en-US/name.txt', Buffer.from('Pennywise'));
    zip.addFile('metadata/de-DE/keywords.txt', Buffer.from('haushaltsbuch,ausgaben'));
    zip.addFile('metadata/android/ja-JP/title.txt', Buffer.from('Pennywise 家計簿'));
    return zip.toBuffer();
  }

  it('pull writes the fastlane tree into --out, outside a package.json project', async () => {
    routes.set('GET /api/v1/projects/9/store-listings/export?format=fastlane', () => ({ body: metadataZip() }));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locin-store-'));
    const r = await run(['store', 'pull', '--out', 'fl', '--json', '--api-base-url', baseUrl], dir, { env: { LOCIN_PROJECT_ID: '9' } });
    expect(r.code).toBe(0);
    expect(singleJson(r.stdout).data.writtenFiles).toEqual([
      'metadata/android/ja-JP/title.txt',
      'metadata/de-DE/keywords.txt',
      'metadata/en-US/name.txt',
    ]);
    expect(fs.readFileSync(path.join(dir, 'fl/metadata/android/ja-JP/title.txt'), 'utf8')).toBe('Pennywise 家計簿');
    expect(requests[0]!.apiKey).toBe('lk_test');
  });

  it('pull --platform android asks for that platform only; an API 404 exits 3 with its message', async () => {
    routes.set('GET /api/v1/projects/9/store-listings/export?format=fastlane&platform=android', () => ({
      status: 404,
      body: { message: 'No store listings to export' },
    }));
    const r = await run(['store', 'pull', '--platform', 'android', '--project-id', '9', '--ci', '--api-base-url', baseUrl], fixture({}));
    expect(r.code).toBe(3);
    expect(singleJson(r.stdout).error).toBe('Store pull failed: No store listings to export');
  });

  it('push uploads the source-locale folder of each platform', async () => {
    routes.set('GET /api/v1/projects/9/store-listings', () => ({
      body: { limits: {}, listings: [{ platform: 'ios', locale: 'en', isSource: true }, { platform: 'ios', locale: 'de', isSource: false }] },
    }));
    routes.set('PUT /api/v1/projects/9/store-listings', (body) => ({ body: { id: 1, platform: body.platform, locale: 'en', isSource: true } }));
    const dir = fixture({
      'fastlane/metadata/en-US/name.txt': 'Pennywise\n',
      'fastlane/metadata/en-US/subtitle.txt': 'Budget without the spreadsheet',
      'fastlane/metadata/de-DE/name.txt': 'Pennywise DE',
      'fastlane/metadata/android/en-US/title.txt': 'Pennywise',
      'fastlane/metadata/android/en-US/short_description.txt': 'Track spending.',
    });
    const r = await run(['store', 'push', 'fastlane', '--project-id', '9', '--json', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(0);
    const puts = requests.filter((q) => q.method === 'PUT').map((q) => q.body);
    expect(puts).toEqual([
      { platform: 'ios', locale: 'en-US', fields: { name: 'Pennywise', subtitle: 'Budget without the spreadsheet' } },
      { platform: 'android', locale: 'en-US', fields: { title: 'Pennywise', shortDescription: 'Track spending.' } },
    ]);
  });

  it('push exits 3 with the API reason when a field is over the limit', async () => {
    routes.set('GET /api/v1/projects/9/store-listings', () => ({ body: { limits: {}, listings: [] } }));
    routes.set('PUT /api/v1/projects/9/store-listings', () => ({
      status: 400,
      body: { message: 'Over the store limit: name 41/30', error: 'store_limit_exceeded' },
    }));
    const dir = fixture({ 'fastlane/metadata/en-US/name.txt': 'A name that is much too long for the store' });
    const r = await run(['store', 'push', 'fastlane', '--platform', 'ios', '--project-id', '9', '--ci', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(3);
    expect(singleJson(r.stdout).error).toBe('Store push (ios, en-US) failed: Over the store limit: name 41/30');
  });

  it('push exits 3 without calling the API when the folder has no metadata', async () => {
    const r = await run(['store', 'push', 'nowhere', '--project-id', '9', '--ci', '--api-base-url', baseUrl], fixture({}));
    expect(r.code).toBe(3);
    expect(requests).toHaveLength(0);
  });

  it('exits 3 on a bad --platform or subcommand', async () => {
    expect((await run(['store', 'pull', '--platform', 'web', '--project-id', '9', '--ci'], fixture({}))).code).toBe(3);
    expect((await run(['store', 'sync', '--ci'], fixture({}))).code).toBe(3);
  });
});

describe('unknown command', () => {
  it('exits 3', async () => {
    const r = await run(['nope', '--ci'], fixture({}));
    expect(r.code).toBe(3);
    expect(singleJson(r.stdout)).toMatchObject({ ok: false, command: 'nope' });
  });
});
