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
type Handler = (body: any) => { status?: number; body: unknown; headers?: Record<string, string> };
const routes = new Map<string, Handler>();
const requests: { method: string; url: string; body: any; apiKey?: string }[] = [];
let server: http.Server;
let baseUrl = '';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      // Multipart uploads are kept as the raw text.
      let body: any = raw || undefined;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {}
      requests.push({ method: req.method!, url: req.url!, body, apiKey: req.headers['x-api-key'] as string });
      const handler = routes.get(`${req.method} ${req.url}`);
      const out = handler ? handler(body) : { status: 404, body: { message: `no route ${req.method} ${req.url}` } };
      if (Buffer.isBuffer(out.body)) {
        res.writeHead(out.status ?? 200, { 'content-type': 'application/zip', ...out.headers });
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

describe('analyze', () => {
  it('uses the in-scope i18next import for input labels and leaves unsafe bindings for review', async () => {
    const search = 'export const Search = () => <input placeholder="Search receipts" aria-label="Search by invoice" />;';
    const alias = "import i18n from 'i18next';\nexport const locale = i18n.language;\n" + search;
    const named = "import { changeLanguage } from 'i18next';\nexport { changeLanguage };\n" + search;
    const shadowed = alias.replace('() =>', '(i18n: string) =>');
    const typeOnly = "import type i18n from 'i18next';\nexport type I18n = typeof i18n;\n" + search;
    const dir = fixture({
      'package.json': { name: 'invoice', dependencies: { i18next: '^25.0.0', 'react-i18next': '^16.0.0' } },
      'App.tsx': alias,
      'Named.tsx': named,
      'Shadowed.tsx': shadowed,
      'TypeOnly.tsx': typeOnly,
    });
    const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8');
    const fix = await run(['analyze', '--fix'], dir);
    expect(fix.code).toBe(0);
    expect(read('App.tsx')).toBe(alias
      .replace('"Search receipts"', "{i18n.t('app.searchReceipts')}")
      .replace('"Search by invoice"', "{i18n.t('app.searchByInvoice')}"));
    expect(read('Named.tsx')).toBe(named);
    expect(read('Shadowed.tsx')).toBe(shadowed);
    expect(read('TypeOnly.tsx')).toBe(typeOnly);
    expect(fix.stdout).toContain('remaining after autofix: 6');
    expect(Object.keys(JSON.parse(read('.locin/key-map.json'))).sort()).toEqual(['app.searchByInvoice', 'app.searchReceipts']);
  }, 60_000);

  it('previews and fixes literal input labels with or without JSX text in the file', async () => {
    const form = `export function Search({t}: {t: (k: string) => string}) {
  return <form>
    <input placeholder="Search receipts" aria-label="Search by invoice" />
    <input placeholder={t('search')} aria-label={t('invoice')} />
    <input type="search" name="search" id="search" data-testid="Search by order" />
  </form>
}`;
    const alone = "const config = { label: 'Unrelated value' };\n" + form;
    const mixed = form.replace('<form>', '<form><button>Find receipts</button>');
    const dir = fixture({
      'package.json': { name: 'invoice', dependencies: { i18next: '^25.0.0', 'react-i18next': '^16.0.0' } },
      'Alone.tsx': alone,
      'Mixed.tsx': mixed,
    });
    const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8');
    const map = '.locin/key-map.json';

    const preview = await run(['analyze', '--verbose'], dir);
    expect(preview.code).toBe(0);
    expect(preview.stdout).toContain('potential untranslated strings: 5');
    for (const file of ['Alone.tsx', 'Mixed.tsx']) {
      const lines = preview.stdout.split('\n').filter((line) => line.includes(file));
      expect(lines.some((line) => line.includes('Search receipts'))).toBe(true);
      expect(lines.some((line) => line.includes('Search by invoice'))).toBe(true);
    }
    expect(fs.existsSync(path.join(dir, map))).toBe(false);
    expect(read('Alone.tsx')).toBe(alone);
    expect(read('Mixed.tsx')).toBe(mixed);

    const fix = await run(['analyze', '--fix'], dir);
    expect(fix.code).toBe(0);
    expect(fix.stdout).toContain('auto-fixed occurrences: 5');
    expect(fix.stdout).toContain('remaining after autofix: 0');
    const translated = (source: string, component: string) => source
      .replace('"Search receipts"', `{t('${component}.searchReceipts')}`)
      .replace('"Search by invoice"', `{t('${component}.searchByInvoice')}`);
    expect(read('Alone.tsx')).toBe(translated(alone, 'alone'));
    expect(read('Mixed.tsx')).toBe(translated(mixed, 'mixed').replace('>Find receipts<', ">{t('mixed.findReceipts')}<"));
    const before = [read('Alone.tsx'), read('Mixed.tsx'), read(map)];
    expect(Object.keys(JSON.parse(before[2]))).toHaveLength(5);

    const again = await run(['analyze', '--fix'], dir);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('auto-fixed occurrences: 0');
    expect([read('Alone.tsx'), read('Mixed.tsx'), read(map)]).toEqual(before);
  }, 60_000);
});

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

  it('reports a missing occurrence of an unnumbered printf placeholder without reducing key coverage', async () => {
    const dir = fixture({
      ...validateConfig,
      'locales/en/translation.json': { trip: 'From %s to %s' },
      'locales/tr/translation.json': { trip: '%s kalkışlı' },
    });
    const r = await run(['validate', '--languages', 'tr', '--json'], dir);
    expect(r.code).toBe(3);
    expect(singleJson(r.stdout)).toMatchObject({
      ok: false,
      data: {
        languages: [{ code: 'tr', coverage: 100, errors: 1 }],
        issues: [{
          type: 'placeholder_mismatch', severity: 'error', key: 'trip',
          message: 'Placeholder %s from source is missing in tr translation',
        }],
      },
    });
  });

  it('accepts matching printf counts and ignores escaped and ordinary percentages', async () => {
    const dir = fixture({
      ...validateConfig,
      'locales/en/translation.json': { trip: '{{name}}: %s to %s, %%s, 100% sure' },
      'locales/de/translation.json': { trip: '{{name}}: %s nach %s, ganz sicher' },
    });
    const r = await run(['validate', '--ci'], dir);
    expect(r.code).toBe(0);
    expect(singleJson(r.stdout).data.issues).toEqual([]);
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

describe('upload', () => {
  type Sent = { fileName: string; sourceLanguage: string; data: any };

  /** A project that merges uploads by file name and key, as the upload route is documented to do. */
  function mockProject() {
    const source: Record<string, Record<string, string>> = {};
    const sent: Sent[] = [];
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: Object.keys(source) } }));
    routes.set('POST /api/v1/projects/42/strings/upload', (raw: string) => {
      const field = (name: string) => new RegExp(`name="${name}"[^\\r]*\\r\\n(?:Content-Type[^\\r]*\\r\\n)?\\r\\n([\\s\\S]*?)\\r\\n--`).exec(raw)![1]!;
      const upload = { fileName: field('fileName'), sourceLanguage: field('sourceLanguage'), data: JSON.parse(field('data')) };
      sent.push(upload);
      const file = upload.fileName.replace(/\.json$/, '');
      source[file] = { ...source[file], ...upload.data };
      return { status: 201, body: { count: 1 } };
    });
    routes.set('POST /api/v1/projects/42/translate/batch', () => ({ status: 201, body: { jobId: 'job-1' } }));
    routes.set('GET /api/v1/jobs/job-1', () => ({ body: { id: 'job-1', status: 'completed' } }));
    routes.set('POST /api/v1/projects/42/export', (body) => {
      const zip = new AdmZip();
      for (const language of body.languages) {
        for (const [file, strings] of Object.entries(source)) {
          const translated = Object.fromEntries(Object.entries(strings).map(([k, v]) => [k, `[${language}] ${v}`]));
          zip.addFile(`${language}/${file}.json`, Buffer.from(JSON.stringify(translated)));
        }
      }
      return { body: zip.toBuffer() };
    });
    return { source, sent };
  }
  const args = () => ['--project-id', '42', '--ci', '--api-base-url', baseUrl];

  it('sends only the source language and names the files it skipped', async () => {
    const { sent } = mockProject();
    const dir = fixture({
      'locales/en/common.json': { save: 'Save' },
      'locales/en/shop/cart.json': { pay: 'Pay' },
      'locales/de/common.json': { save: 'Speichern' },
      'locales/pt-BR/common.json': { save: 'Salvar' },
      'locales/en-XA/common.json': { save: '[Šåṽé]' },
    });
    const r = await run(['upload', ...args()], dir);
    expect(r.code).toBe(0);
    expect(sent.sort((a, b) => a.fileName.localeCompare(b.fileName))).toEqual([
      { fileName: 'cart.json', sourceLanguage: 'en', data: { pay: 'Pay' } },
      { fileName: 'common.json', sourceLanguage: 'en', data: { save: 'Save' } },
    ]);
    expect(singleJson(r.stdout)).toMatchObject({ ok: true, data: { uploadedFiles: 2 } });
    expect(singleJson(r.stdout).data.skippedFiles.sort()).toEqual([
      'locales/de/common.json',
      'locales/en-XA/common.json',
      'locales/pt-BR/common.json',
    ]);
  });

  it('uploads a configured file outside the usual locale folders', async () => {
    const { sent } = mockProject();
    const dir = fixture({
      '.locin-cli.json': { sourceLanguage: 'tr', localeOutputPath: './strings/tr.json' },
      'strings/tr.json': { save: 'Kaydet' },
      'strings/en.json': { save: 'Save' },
    });
    const r = await run(['upload', ...args()], dir);
    expect(r.code).toBe(0);
    expect(sent).toEqual([{ fileName: 'tr.json', sourceLanguage: 'tr', data: { save: 'Kaydet' } }]);
  });

  it('exits 3 without sending anything or touching the config when the source is unclear', async () => {
    const { sent } = mockProject();
    // sourceLanguage is left out, so it defaults to en while the configured file is German.
    const config = '{"localeOutputPath":"locales/de/translation.json"}';
    const dir = fixture({
      '.locin-cli.json': config,
      'locales/de/translation.json': { save: 'Speichern' },
      'locales/en/translation.json': { save: 'Save' },
    });
    const r = await run(['upload', ...args()], dir);
    expect(r.code).toBe(3);
    expect(singleJson(r.stdout)).toMatchObject({ ok: false, command: 'upload' });
    expect(singleJson(r.stdout).error).toContain('is de, but the source language is en');
    expect(sent).toEqual([]);
    expect(fs.readFileSync(path.join(dir, '.locin-cli.json'), 'utf8')).toBe(config);
  });

  it('flow --full twice leaves the source text and the translations unchanged', async () => {
    const { source, sent } = mockProject();
    const dir = fixture({
      'package.json': { name: 'shop', dependencies: { i18next: '^25.0.0', 'react-i18next': '^16.0.0' } },
      '.locin-cli.json': { projectId: 42, targetLanguages: ['de', 'fr'] },
      'locales/en/translation.json': { save: 'Save changes' },
      'src/App.tsx': "export const App = () => <b>{t('save')}</b>;\n",
    });
    for (let i = 0; i < 2; i++) {
      const r = await run(['flow', '--full', '--yes', '--languages', 'de,fr', ...args()], dir);
      expect(r.code).toBe(0);
      expect(source).toEqual({ translation: { save: 'Save changes' } });
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'locales/de/translation.json'), 'utf8'))).toEqual({ save: '[de] Save changes' });
    }
    expect(sent).toEqual(Array(2).fill({ fileName: 'translation.json', sourceLanguage: 'en', data: { save: 'Save changes' } }));
  }, 60_000);

  it.each([
    ['--source on a new project', {}, ['--source', 'tr'], { save: 'save' }],
    [
      'sourceLanguage in the config, with new keys',
      { '.locin-cli.json': { sourceLanguage: 'tr' }, 'locales/tr/translation.json': { title: 'Ayarlar' } },
      [],
      { title: 'Ayarlar', save: 'save' },
    ],
  ])('flow --full twice extracts, uploads and validates a source that is not English: %s', async (_name, files, extra, strings) => {
    const { source, sent } = mockProject();
    const dir = fixture({
      'package.json': { name: 'shop', dependencies: { i18next: '^25.0.0', 'react-i18next': '^16.0.0' } },
      'src/App.tsx': "export const App = () => <b>{t('save')}</b>;\n",
      ...files,
    });
    for (let i = 0; i < 2; i++) {
      const r = await run(['flow', '--full', '--yes', '--languages', 'de', ...extra, ...args()], dir);
      expect(r.code).toBe(0);
      expect(source).toEqual({ translation: strings });
    }
    expect(sent).toEqual(Array(2).fill({ fileName: 'translation.json', sourceLanguage: 'tr', data: strings }));
    // The check compares German with the Turkish file, not with an empty or stale English one.
    fs.writeFileSync(path.join(dir, 'locales/de/translation.json'), '{}');
    expect((await run(['validate', '--languages', 'de', '--ci'], dir)).code).toBe(3);
  }, 60_000);

  const app = {
    'package.json': { name: 'shop', dependencies: { i18next: '^25.0.0', 'react-i18next': '^16.0.0' } },
    'src/App.tsx': "export const App = () => <b>{t('pay')}</b>;\n",
  };
  const json = (dir: string, file: string) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  const sentTo = (end: string) => requests.filter((q) => q.url.endsWith(end)).length;

  it('leaves source text that an older flow wrote to locales/en alone, and sends nothing', async () => {
    const { source, sent } = mockProject();
    source.translation = { pay: 'Öde' };
    const dir = fixture({
      ...app,
      '.locin-cli.json': { sourceLanguage: 'tr' },
      'locales/en/translation.json': { pay: 'Öde' },
      'locales/tr/translation.json': {},
    });
    for (const command of [['extract'], ['upload'], ['flow', '--full', '--yes', '--languages', 'de']]) {
      const r = await run([...command, ...args()], dir);
      expect(r.code).toBe(command[0] === 'flow' ? 1 : 3);
      expect(r.stderr).toContain('locales/en/translation.json has 1 keys (pay) that locales/tr/translation.json lacks');
      expect(json(dir, 'locales/en/translation.json')).toEqual({ pay: 'Öde' });
      expect(json(dir, 'locales/tr/translation.json')).toEqual({});
    }
    expect([sent, sentTo('/translate/batch'), sentTo('/export')]).toEqual([[], 0, 0]);
    // validate still checks against the file with the text, not the empty one.
    expect((await run(['validate', '--languages', 'de', '--ci'], dir)).code).toBe(3);

    // Doing what the message says unblocks the project.
    fs.renameSync(path.join(dir, 'locales/en/translation.json'), path.join(dir, 'locales/tr/translation.json'));
    expect((await run(['flow', '--full', '--yes', '--languages', 'de', ...args()], dir)).code).toBe(0);
    expect(source).toEqual({ translation: { pay: 'Öde' } });
  }, 60_000);

  it('a real English translation of a Turkish project does not block the flow', async () => {
    const { source } = mockProject();
    const dir = fixture({ ...app, '.locin-cli.json': { sourceLanguage: 'tr' }, 'locales/tr/translation.json': { title: 'Ayarlar' } });
    for (let i = 0; i < 2; i++) {
      expect((await run(['flow', '--full', '--yes', '--languages', 'en,de', ...args()], dir)).code).toBe(0);
      expect(source).toEqual({ translation: { title: 'Ayarlar', pay: 'pay' } });
    }
    expect(json(dir, 'locales/en/translation.json').title).toBe('[en] Ayarlar');
    expect((await run(['pseudo', '--ci'], dir)).code).toBe(0);
    expect(json(dir, 'locales/en-XA/translation.json').title).toContain('Åý');
  }, 60_000);

  it.each([
    ['refused', { '.locin-cli.json': { localeOutputPath: 'locales/de/translation.json' }, 'locales/de/translation.json': { pay: 'Zahlen' } }, 201],
    ['rejected by the API', { 'locales/en/translation.json': { pay: 'Pay' } }, 500],
  ])('flow does not translate or export after an upload that was %s', async (_name, files, status) => {
    mockProject();
    if (status !== 201) routes.set('POST /api/v1/projects/42/strings/upload', () => ({ status, body: { message: 'down' } }));
    const dir = fixture({ ...app, ...files });
    const r = await run(['flow', '--full', '--yes', '--languages', 'de', ...args()], dir);
    expect(r.code).toBe(1);
    const steps = singleJson(r.stdout).data.steps;
    expect(steps.find((s: any) => s.label === 'upload').ok).toBe(false);
    expect(steps.map((s: any) => s.label)).not.toContain('translate');
    expect([sentTo('/translate/batch'), sentTo('/export')]).toEqual([0, 0]);
  }, 60_000);

  it('flow uploads a configured file outside the usual locale folders before it translates', async () => {
    const { sent } = mockProject();
    const dir = fixture({ ...app, '.locin-cli.json': { localeOutputPath: 'strings/en/app.json' }, 'strings/en/app.json': { pay: 'Pay' } });
    expect((await run(['flow', '--full', '--yes', '--languages', 'de', ...args()], dir)).code).toBe(0);
    expect(sent).toEqual([{ fileName: 'app.json', sourceLanguage: 'en', data: { pay: 'Pay' } }]);
  }, 60_000);

  it('keeps uploading every namespace of a project without language folders after an export', async () => {
    const { source, sent } = mockProject();
    const dir = fixture({
      '.locin-cli.json': { localeOutputPath: 'locales/translation.json' },
      'locales/translation.json': { save: 'Save' },
      'locales/nav.json': { home: 'Home' },
    });
    for (const command of [['upload'], ['export', '--languages', 'de'], ['upload']]) {
      expect((await run([...command, ...args()], dir)).code).toBe(0);
    }
    expect(json(dir, 'locales/de/nav.json')).toEqual({ home: '[de] Home' });
    expect(sent).toHaveLength(4);
    expect(source).toEqual({ translation: { save: 'Save' }, nav: { home: 'Home' } });
  }, 60_000);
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

// Copy the fixture so commands cannot mutate the checked-in example.
function vueFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locin-vue-i18n-'));
  fs.cpSync(path.resolve(__dirname, 'fixtures/vue-i18n-app'), dir, { recursive: true });
  return dir;
}

describe('vue-i18n JSON locales', () => {
  it('detects vue-i18n and reports its locale files without bootstrapping i18next', async () => {
    const dir = vueFixture();
    const before = fs.readFileSync(path.join(dir, 'package.json'), 'utf8');
    const r = await run(['analyze', '--yes', '--ci', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('vue-i18n dependency: yes');
    expect(r.stderr).toContain('locale files: 2');
    expect(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).toBe(before);
    expect(requests).toHaveLength(0);
  });

  it('flow uses existing locales without creating i18next setup or extracted files', async () => {
    const dir = vueFixture();
    const before = fs.readFileSync(path.join(dir, 'package.json'), 'utf8');
    const source = fs.readFileSync(path.join(dir, 'src/i18n/en.json'), 'utf8');
    const r = await run(['flow', '--ci', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('vue-i18n');
    expect(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).toBe(before);
    expect(fs.readFileSync(path.join(dir, 'src/i18n/en.json'), 'utf8')).toBe(source);
    expect(fs.existsSync(path.join(dir, 'locales'))).toBe(false);
    expect(requests).toHaveLength(0);
  });

  it('uploads only the selected source-language JSON and exports back to sibling locale files', async () => {
    const dir = vueFixture();
    routes.set('POST /api/v1/projects/42/strings/upload', () => ({ body: {} }));
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: ['en.json'] } }));
    const zip = new AdmZip();
    zip.addFile('de/en.json', Buffer.from('{"welcome":{"title":"Guten Tag"},"menu.settings":"Einstellungen"}'));
    routes.set('POST /api/v1/projects/42/export', () => ({ body: zip.toBuffer() }));
    const source = fs.readFileSync(path.join(dir, 'src/i18n/en.json'), 'utf8');
    const flags = ['--project-id', '42', '--ci', '--api-base-url', baseUrl];
    const upload = await run(['upload', ...flags], dir);
    expect(upload.code).toBe(0);
    expect(singleJson(upload.stdout)).toMatchObject({ ok: true, data: { uploadedFiles: 1 } });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.body).toContain('filename="en.json"');
    expect(requests[0]!.body).toContain('Welcome');
    expect(requests[0]!.body).not.toContain('Willkommen');
    const exp = await run(['export', ...flags, '--languages', 'de'], dir);
    expect(exp.code).toBe(0);
    expect(singleJson(exp.stdout)).toMatchObject({ ok: true, data: { writtenFiles: ['src/i18n/de.json'] } });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'src/i18n/de.json'), 'utf8'))).toEqual({ welcome: { title: 'Guten Tag' }, 'menu.settings': 'Einstellungen' });
    expect(fs.readFileSync(path.join(dir, 'src/i18n/en.json'), 'utf8')).toBe(source);
    expect(fs.existsSync(path.join(dir, 'locales'))).toBe(false);
  });

  it('recognizes devDependencies and messages/ while ignoring non-locale files', async () => {
    const dir = fixture({
      'package.json': { name: 'vue', devDependencies: { 'vue-i18n': '^11.0.0' } },
      'messages/en.json': { greeting: 'Hello' },
      'messages/de.json': { greeting: 'Hallo' },
      'messages/settings.json': {},
      'messages/fr.yaml': 'greeting: Bonjour',
    });
    const r = await run(['analyze', '--ci', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('vue-i18n dependency: yes');
    expect(r.stderr).toContain('locale files: 2');
    expect(r.stderr).not.toContain('settings.json');
    expect(requests).toHaveLength(0);
  });

  it('fails an ambiguous source without calling the API, and respects an explicitly configured locale file', async () => {
    const dir = vueFixture();
    fs.mkdirSync(path.join(dir, 'locales'));
    fs.writeFileSync(path.join(dir, 'locales/en.json'), '{"title":"Other messages"}');
    const flags = ['--project-id', '42', '--ci', '--api-base-url', baseUrl];
    const ambiguous = await run(['upload', ...flags], dir);
    expect(ambiguous.code).not.toBe(0);
    expect(ambiguous.stderr).toContain('Multiple vue-i18n JSON locales');
    expect(requests).toHaveLength(0);
    fs.writeFileSync(path.join(dir, '.locin-cli.json'), JSON.stringify({ localeOutputPath: 'src/i18n/en.json' }));
    routes.set('POST /api/v1/projects/42/strings/upload', () => ({ body: {} }));
    const selected = await run(['upload', ...flags], dir);
    expect(selected.code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.body).toContain('Welcome');
    expect(requests[0]!.body).not.toContain('Other messages');
  });

  it('uses existing Vue locale files in validation and the full mocked flow', async () => {
    const dir = vueFixture();
    const zip = new AdmZip();
    zip.addFile('de/en.json', Buffer.from('{"welcome":{"title":"Guten Tag"},"menu.settings":"Einstellungen"}'));
    routes.set('POST /api/v1/projects/42/strings/upload', () => ({ body: {} }));
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: ['en.json'] } }));
    routes.set('POST /api/v1/projects/42/translate/batch', () => ({ status: 201, body: { jobId: 'vue-job' } }));
    routes.set('GET /api/v1/jobs/vue-job', () => ({ body: { id: 'vue-job', status: 'completed' } }));
    routes.set('POST /api/v1/projects/42/export', () => ({ body: zip.toBuffer() }));
    const initial = await run(['validate', '--ci', '--api-base-url', baseUrl], dir);
    expect(initial.code).toBe(0);
    expect(singleJson(initial.stdout)).toMatchObject({ ok: true, data: { passed: true } });
    const r = await run(['flow', '--full', '--project-id', '42', '--languages', 'de', '--ci', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(0);
    expect(singleJson(r.stdout)).toMatchObject({ ok: true, data: { success: true } });
    expect(requests.find((entry) => entry.url.endsWith('/translate/batch'))?.body).toMatchObject({ fileNames: ['en.json'], languages: ['de'] });
    expect(requests.find((entry) => entry.url.endsWith('/export'))?.body).toMatchObject({ fileNames: ['en.json'], languages: ['de'] });
    expect(fs.existsSync(path.join(dir, 'locales'))).toBe(false);
  });

  it('uses an explicit source consistently in a partial flow without uploading', async () => {
    const dir = vueFixture();
    fs.writeFileSync(path.join(dir, 'src/i18n/en.json'), '{"welcome":{"title":"Welcome"},"enOnly":"English only"}');
    fs.writeFileSync(path.join(dir, 'src/i18n/de.json'), '{"welcome":{"title":"Willkommen"},"deOnly":"Nur Deutsch"}');
    const en = fs.readFileSync(path.join(dir, 'src/i18n/en.json'), 'utf8');
    const de = fs.readFileSync(path.join(dir, 'src/i18n/de.json'), 'utf8');
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: ['en.json', 'de.json'] } }));
    routes.set('POST /api/v1/projects/42/translate/batch', () => ({ status: 201, body: { jobId: 'vue-partial' } }));
    routes.set('POST /api/v1/projects/42/export', (body) => {
      const zip = new AdmZip();
      zip.addFile(`fr/${body.fileNames[0]}`, Buffer.from('{"welcome":{"title":"Bienvenue"},"deOnly":"Allemand seulement"}'));
      return { body: zip.toBuffer() };
    });
    const r = await run([
      'flow', '--translate', '--export', '--validate', '--source', 'de',
      '--project-id', '42', '--languages', 'fr', '--ci', '--api-base-url', baseUrl,
    ], dir);
    expect(r.code).toBe(0);
    expect(requests.find((entry) => entry.url.endsWith('/translate/batch'))?.body).toMatchObject({ fileNames: ['de.json'], languages: ['fr'] });
    expect(requests.find((entry) => entry.url.endsWith('/export'))?.body).toMatchObject({ fileNames: ['de.json'], languages: ['fr'] });
    expect(requests.some((entry) => entry.url.endsWith('/strings/upload'))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'src/i18n/fr.json'), 'utf8'))).toEqual({ welcome: { title: 'Bienvenue' }, deOnly: 'Allemand seulement' });
    expect(fs.readFileSync(path.join(dir, 'src/i18n/en.json'), 'utf8')).toBe(en);
    expect(fs.readFileSync(path.join(dir, 'src/i18n/de.json'), 'utf8')).toBe(de);
    expect(JSON.parse(fs.readFileSync(path.join(dir, '.locin-cli.json'), 'utf8')).sourceLanguage).toBe('en');
    const validation = await run(['validate', '--source-language', 'de', '--languages', 'fr', '--ci', '--api-base-url', baseUrl], dir);
    expect(singleJson(validation.stdout)).toMatchObject({ ok: true, data: { sourceLanguage: 'de', passed: true } });
  });

  it('validates sibling Vue locales when the effective source is the only saved target', async () => {
    const config = { sourceLanguage: 'en', targetLanguages: ['de'], localeOutputPath: 'locales/en.json' };
    const dir = fixture({
      'package.json': { name: 'vue', dependencies: { 'vue-i18n': '^11.0.0' } },
      '.locin-cli.json': config,
      'locales/de.json': { title: 'Titel', button: 'Knopf' },
      'locales/en.json': { title: 'Title' },
    });
    const saved = fs.readFileSync(path.join(dir, '.locin-cli.json'), 'utf8');
    const r = await run(['validate', '--ci', '--source', 'de', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(3);
    const out = singleJson(r.stdout);
    expect(out).toMatchObject({ ok: false, data: { sourceLanguage: 'de', passed: false, languages: [{ code: 'en', coverage: 50 }] } });
    expect(out.data.issues).toContainEqual(expect.objectContaining({ type: 'missing_key', language: 'en', key: 'button' }));
    const explicit = await run(['validate', '--ci', '--source', 'de', '--languages', 'en', '--api-base-url', baseUrl], dir);
    expect(explicit.code).toBe(3);
    expect(singleJson(explicit.stdout).data).toEqual(out.data);
    expect(fs.readFileSync(path.join(dir, '.locin-cli.json'), 'utf8')).toBe(saved);
    expect(requests).toHaveLength(0);
  });

  it('removes the effective source from saved Vue targets without adding other siblings', async () => {
    const config = { sourceLanguage: 'en', targetLanguages: ['DE', 'fr'], localeOutputPath: 'locales/en.json' };
    const dir = fixture({
      'package.json': { name: 'vue', dependencies: { 'vue-i18n': '^11.0.0' } },
      '.locin-cli.json': config,
      'locales/de.json': { title: 'Titel', button: 'Knopf' },
      'locales/en.json': { title: 'Title' },
      'locales/fr.json': { title: 'Titre', button: 'Bouton' },
    });
    const r = await run(['validate', '--ci', '--source', 'de', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(0);
    expect(singleJson(r.stdout)).toMatchObject({ ok: true, data: { sourceLanguage: 'de', passed: true, languages: [{ code: 'fr', coverage: 100 }] } });
    expect(JSON.parse(fs.readFileSync(path.join(dir, '.locin-cli.json'), 'utf8'))).toEqual(config);
    expect(requests).toHaveLength(0);
  });

  it.each(['vue-i18n', 'next-intl', 'react-intl'])('keeps existing i18next directory-based locale upload and export behavior with %s', async (adapter) => {
    const dir = fixture({
      'package.json': { name: 'mixed', dependencies: { i18next: '^23.0.0', 'react-i18next': '^15.0.0', [adapter]: '*' } },
      'locales/en/translation.json': { title: 'Hello' },
      'locales/de/translation.json': { title: 'Hallo' },
    });
    routes.set('POST /api/v1/projects/42/strings/upload', () => ({ body: {} }));
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: ['translation.json'] } }));
    const zip = new AdmZip();
    zip.addFile('de/translation.json', Buffer.from('{"title":"Guten Tag"}'));
    routes.set('POST /api/v1/projects/42/export', () => ({ body: zip.toBuffer() }));
    const flags = ['--project-id', '42', '--ci', '--api-base-url', baseUrl];
    const upload = await run(['upload', ...flags], dir);
    expect(singleJson(upload.stdout)).toMatchObject({ ok: true, data: { uploadedFiles: 1 } });
    const exp = await run(['export', ...flags, '--languages', 'de'], dir);
    expect(singleJson(exp.stdout)).toMatchObject({ ok: true, data: { writtenFiles: ['locales/de/translation.json'] } });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'locales/de/translation.json'), 'utf8'))).toEqual({ title: 'Guten Tag' });
  });

});

function nextIntlFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locin-next-intl-'));
  fs.cpSync(path.resolve(__dirname, 'fixtures/next-intl-app'), dir, { recursive: true });
  return dir;
}

describe('next-intl JSON locales', () => {
  it('detects next-intl and reports existing messages without setting up i18next', async () => {
    const dir = nextIntlFixture();
    const before = fs.readFileSync(path.join(dir, 'package.json'), 'utf8');
    const r = await run(['analyze', '--yes', '--ci', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('next-intl dependency: yes');
    expect(r.stderr).toContain('locale files: 2');
    expect(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).toBe(before);
    expect(requests).toHaveLength(0);
  });

  it('flow and extract do not bootstrap i18next or rewrite existing messages', async () => {
    const dir = nextIntlFixture();
    const before = fs.readFileSync(path.join(dir, 'package.json'), 'utf8');
    const source = fs.readFileSync(path.join(dir, 'messages/en.json'), 'utf8');
    const flags = ['--ci', '--api-base-url', baseUrl];
    const r = await run(['flow', '--yes', ...flags], dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('next-intl: using existing source locale messages/en.json');
    const extract = await run(['extract', ...flags], dir);
    expect(extract.code).toBe(3);
    expect(singleJson(extract.stdout)).toMatchObject({ ok: false, error: expect.stringContaining('Extraction is not supported for next-intl') });
    expect(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).toBe(before);
    expect(fs.readFileSync(path.join(dir, 'messages/en.json'), 'utf8')).toBe(source);
    expect(fs.existsSync(path.join(dir, 'locales'))).toBe(false);
    expect(requests).toHaveLength(0);
  });

  it('uploads only the source, exports sibling messages and validates the full mocked flow', async () => {
    const dir = nextIntlFixture();
    const before = fs.readFileSync(path.join(dir, 'messages/en.json'), 'utf8');
    const zip = new AdmZip();
    zip.addFile('de/en.json', Buffer.from('{"welcome":{"title":"Guten Tag"},"button":"Speichern"}'));
    routes.set('POST /api/v1/projects/42/strings/upload', () => ({ body: {} }));
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: ['en.json'] } }));
    routes.set('POST /api/v1/projects/42/translate/batch', () => ({ status: 201, body: { jobId: 'next-job' } }));
    routes.set('GET /api/v1/jobs/next-job', () => ({ body: { id: 'next-job', status: 'completed' } }));
    routes.set('POST /api/v1/projects/42/export', () => ({ body: zip.toBuffer() }));
    const flags = ['--project-id', '42', '--ci', '--api-base-url', baseUrl];
    const initial = await run(['validate', ...flags], dir);
    expect(initial.code).toBe(0);
    const r = await run(['flow', '--full', ...flags, '--languages', 'de'], dir);
    expect(r.code).toBe(0);
    expect(singleJson(r.stdout)).toMatchObject({ ok: true, data: { success: true } });
    const uploads = requests.filter((entry) => entry.url.endsWith('/strings/upload'));
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.body).toContain('filename="en.json"');
    expect(uploads[0]!.body).not.toContain('Willkommen');
    expect(requests.find((entry) => entry.url.endsWith('/translate/batch'))?.body).toMatchObject({ fileNames: ['en.json'], languages: ['de'] });
    expect(requests.find((entry) => entry.url.endsWith('/export'))?.body).toMatchObject({ fileNames: ['en.json'], languages: ['de'] });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'messages/de.json'), 'utf8'))).toEqual({ welcome: { title: 'Guten Tag' }, button: 'Speichern' });
    expect(fs.readFileSync(path.join(dir, 'messages/en.json'), 'utf8')).toBe(before);
    expect(fs.existsSync(path.join(dir, 'locales'))).toBe(false);
  });

  it('rejects ambiguous sources before upload and respects configuration', async () => {
    const dir = nextIntlFixture();
    fs.mkdirSync(path.join(dir, 'locales'));
    fs.writeFileSync(path.join(dir, 'locales/en.json'), '{"title":"Other messages"}');
    const flags = ['--project-id', '42', '--ci', '--api-base-url', baseUrl];
    const ambiguous = await run(['upload', ...flags], dir);
    expect(ambiguous.code).not.toBe(0);
    expect(ambiguous.stderr).toContain('Multiple next-intl JSON locales');
    expect(requests).toHaveLength(0);
    fs.writeFileSync(path.join(dir, '.locin-cli.json'), JSON.stringify({ localeOutputPath: 'messages/en.json' }));
    routes.set('POST /api/v1/projects/42/strings/upload', () => ({ body: {} }));
    expect((await run(['upload', ...flags], dir)).code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.body).toContain('Welcome');
    expect(requests[0]!.body).not.toContain('Other messages');
  });

  it('uses a non-English source consistently during a partial flow without upload', async () => {
    const dir = nextIntlFixture();
    const de = fs.readFileSync(path.join(dir, 'messages/de.json'), 'utf8');
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: ['en.json', 'de.json'] } }));
    routes.set('POST /api/v1/projects/42/translate/batch', () => ({ status: 201, body: { jobId: 'next-partial' } }));
    routes.set('POST /api/v1/projects/42/export', (body) => {
      const zip = new AdmZip();
      zip.addFile(`fr/${body.fileNames[0]}`, Buffer.from('{"welcome":{"title":"Bonjour"},"button":"Enregistrer"}'));
      return { body: zip.toBuffer() };
    });
    const r = await run(['flow', '--translate', '--export', '--validate', '--source', 'de',
      '--project-id', '42', '--languages', 'fr', '--ci', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(0);
    expect(requests.find((entry) => entry.url.endsWith('/translate/batch'))?.body).toMatchObject({ fileNames: ['de.json'], languages: ['fr'] });
    expect(requests.find((entry) => entry.url.endsWith('/export'))?.body).toMatchObject({ fileNames: ['de.json'], languages: ['fr'] });
    expect(requests.some((entry) => entry.url.endsWith('/strings/upload'))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'messages/fr.json'), 'utf8'))).toEqual({ welcome: { title: 'Bonjour' }, button: 'Enregistrer' });
    expect(fs.readFileSync(path.join(dir, 'messages/de.json'), 'utf8')).toBe(de);
    expect(JSON.parse(fs.readFileSync(path.join(dir, '.locin-cli.json'), 'utf8')).sourceLanguage).toBe('en');
  });

  it('preserves Vue precedence when both JSON frameworks are declared', async () => {
    const dir = fixture({
      'package.json': { name: 'mixed', dependencies: { 'vue-i18n': '^11.0.0', 'next-intl': '^4.0.0' } },
      'messages/en.json': { title: 'Title' },
      'messages/de.json': { title: 'Titel' },
    });
    const r = await run(['flow', '--ci', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('vue-i18n: using existing source locale messages/en.json');
    expect(requests).toHaveLength(0);
  });

  it('detects devDependencies, ignores non-locale JSON and uses a one-run source override', async () => {
    const dir = fixture({
      'package.json': { name: 'next-intl', devDependencies: { 'next-intl': '^4.0.0' } },
      'messages/de.json': { title: 'Titel', button: 'Knopf' },
      'messages/en.json': { title: 'Title' },
      'messages/settings.json': {},
      'messages/fr.yaml': 'title: Titre',
    });
    const flags = ['--ci', '--api-base-url', baseUrl];
    const analyzed = await run(['analyze', ...flags], dir);
    expect(analyzed.stderr).toContain('next-intl dependency: yes');
    expect(analyzed.stderr).toContain('locale files: 2');
    expect(analyzed.stderr).not.toContain('settings.json');
    const result = await run(['validate', '--source', 'de', '--languages', 'en', ...flags], dir);
    expect(result.code).toBe(3);
    expect(singleJson(result.stdout)).toMatchObject({ ok: false, data: { sourceLanguage: 'de', passed: false, languages: [{ code: 'en', coverage: 50 }] } });
    expect(requests).toHaveLength(0);
  });
});

describe('react-intl JSON locales', () => {
  function reactIntlFixture() {
    return fixture({
      'package.json': { name: 'formatjs-fixture', dependencies: { react: '^19.0.0', 'react-intl': '^7.0.0' } },
      'messages/en.json': { 'welcome.title': 'Welcome', 'button.save': 'Save changes' },
      'messages/de.json': { 'welcome.title': 'Willkommen', 'button.save': 'Änderungen speichern' },
      'messages/settings.json': { theme: 'dark' },
    });
  }

  it('detects react-intl without changing the app or adding i18next', async () => {
    const dir = reactIntlFixture();
    fs.writeFileSync(path.join(dir, 'App.tsx'), 'export const App = () => <button>Save changes</button>;');
    const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8');
    const before = ['package.json', 'App.tsx', 'messages/en.json'].map(read);
    const flags = ['--ci', '--api-base-url', baseUrl];
    const analyze = await run(['analyze', '--fix', '--yes', ...flags], dir);
    expect(analyze.code).toBe(0);
    expect(analyze.stderr).toContain('react-intl dependency: yes');
    expect(analyze.stderr).toContain('locale files: 2');
    expect(analyze.stderr).not.toContain('settings.json');
    const flow = await run(['flow', '--yes', ...flags], dir);
    expect(flow.code).toBe(0);
    expect(flow.stderr).toContain('react-intl: using existing source locale messages/en.json');
    const extract = await run(['extract', ...flags], dir);
    expect(extract.code).toBe(3);
    expect(singleJson(extract.stdout)).toMatchObject({ ok: false, error: expect.stringContaining('Extraction is not supported for react-intl') });
    expect(['package.json', 'App.tsx', 'messages/en.json'].map(read)).toEqual(before);
    expect(fs.existsSync(path.join(dir, 'locales'))).toBe(false);
    expect(requests).toHaveLength(0);
  }, 60_000);

  it('uploads and exports flat message IDs through a mocked full flow', async () => {
    const dir = reactIntlFixture();
    const source = fs.readFileSync(path.join(dir, 'messages/en.json'), 'utf8');
    const translated = { 'welcome.title': 'Guten Tag', 'button.save': 'Speichern' };
    const zip = new AdmZip();
    zip.addFile('de/en.json', Buffer.from(JSON.stringify(translated)));
    routes.set('POST /api/v1/projects/42/strings/upload', () => ({ body: {} }));
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: ['en.json'] } }));
    routes.set('POST /api/v1/projects/42/translate/batch', () => ({ status: 201, body: { jobId: 'intl-job' } }));
    routes.set('GET /api/v1/jobs/intl-job', () => ({ body: { id: 'intl-job', status: 'completed' } }));
    routes.set('POST /api/v1/projects/42/export', () => ({ body: zip.toBuffer() }));
    const flags = ['--project-id', '42', '--ci', '--api-base-url', baseUrl];
    expect((await run(['validate', ...flags], dir)).code).toBe(0);
    const r = await run(['flow', '--full', ...flags, '--languages', 'de'], dir);
    expect(r.code).toBe(0);
    expect(singleJson(r.stdout)).toMatchObject({ ok: true, data: { success: true } });
    const uploads = requests.filter((entry) => entry.url.endsWith('/strings/upload'));
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.body).toContain('filename="en.json"');
    expect(uploads[0]!.body).toContain('welcome.title');
    expect(uploads[0]!.body).not.toContain('Willkommen');
    expect(requests.find((entry) => entry.url.endsWith('/translate/batch'))?.body).toMatchObject({ fileNames: ['en.json'], languages: ['de'] });
    expect(requests.find((entry) => entry.url.endsWith('/export'))?.body).toMatchObject({ fileNames: ['en.json'], languages: ['de'] });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'messages/de.json'), 'utf8'))).toEqual(translated);
    expect(fs.readFileSync(path.join(dir, 'messages/en.json'), 'utf8')).toBe(source);
    expect(fs.existsSync(path.join(dir, 'locales'))).toBe(false);
  }, 60_000);

  it('detects devDependencies and checks a non-English source in existing locales', async () => {
    const dir = fixture({
      'package.json': { name: 'formatjs-dev', devDependencies: { 'react-intl': '^7.0.0' } },
      'locales/de.json': { 'title': 'Titel', 'button': 'Knopf' },
      'locales/en.json': { 'title': 'Title' },
    });
    const flags = ['--ci', '--api-base-url', baseUrl];
    const analyzed = await run(['analyze', ...flags], dir);
    expect(analyzed.stderr).toContain('react-intl dependency: yes');
    const result = await run(['validate', '--source', 'de', '--languages', 'en', ...flags], dir);
    expect(result.code).toBe(3);
    expect(singleJson(result.stdout)).toMatchObject({ ok: false, data: { sourceLanguage: 'de', passed: false, languages: [{ code: 'en', coverage: 50 }] } });
    expect(requests).toHaveLength(0);
  });

  it.each(['vue-i18n', 'next-intl'])('preserves %s precedence when react-intl is also declared', async (framework) => {
    const dir = fixture({
      'package.json': { name: 'mixed', dependencies: { [framework]: '*', 'react-intl': '^7.0.0' } },
      'messages/en.json': { title: 'Title' },
      'messages/de.json': { title: 'Titel' },
    });
    const r = await run(['flow', '--ci', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain(`${framework}: using existing source locale messages/en.json`);
    expect(requests).toHaveLength(0);
  });

  it('refuses to guess among multiple source locale files', async () => {
    const dir = reactIntlFixture();
    fs.mkdirSync(path.join(dir, 'locales'));
    fs.writeFileSync(path.join(dir, 'locales/en.json'), '{"title":"Other messages"}');
    const flags = ['--project-id', '42', '--ci', '--api-base-url', baseUrl];
    const r = await run(['upload', ...flags], dir);
    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain('Multiple react-intl JSON locales');
    expect(requests).toHaveLength(0);
    fs.writeFileSync(path.join(dir, '.locin-cli.json'), JSON.stringify({ localeOutputPath: 'messages/en.json' }));
    routes.set('POST /api/v1/projects/42/strings/upload', () => ({ body: {} }));
    expect((await run(['upload', ...flags], dir)).code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.body).toContain('Welcome');
    expect(requests[0]!.body).not.toContain('Other messages');
  }, 60_000);

  it.each([
    ['descriptor', '{"welcome":{"defaultMessage":"Hello","description":"Greeting"}}'],
    ['compiled AST', '{"welcome":[{"type":0,"value":"Hello"}]}'],
    ['malformed', '{"welcome":'],
  ])('rejects %s source files before requests or mutation', async (_name, contents) => {
    const dir = reactIntlFixture();
    const target = path.join(dir, 'messages/de.json');
    fs.writeFileSync(target, contents);
    const config = path.join(dir, '.locin-cli.json');
    fs.writeFileSync(config, JSON.stringify({ sourceLanguage: 'en', localeOutputPath: 'messages/de.json' }));
    const before = fs.readFileSync(config, 'utf8');
    const source = fs.readFileSync(path.join(dir, 'messages/en.json'), 'utf8');
    const flags = ['--source', 'de', '--languages', 'en', '--project-id', '42', '--ci', '--api-base-url', baseUrl];
    // Route would make a mistaken request observable even if later validation fails.
    routes.set('POST /api/v1/projects/42/strings/upload', () => ({ body: {} }));
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: ['de.json'] } }));
    for (const command of [['analyze', '--fix'], ['upload'], ['flow', '--full'], ['export'], ['validate']]) {
      const r = await run([...command, ...flags], dir);
      expect(r.code, command.join(' ')).not.toBe(0);
      expect(JSON.stringify(r), command.join(' ')).toContain('react-intl');
      expect(JSON.stringify(r), command.join(' ')).toContain('messages/de.json');
      expect(requests, command.join(' ')).toHaveLength(0);
      expect(fs.readFileSync(config, 'utf8')).toBe(before);
      expect(fs.readFileSync(target, 'utf8')).toBe(contents);
      expect(fs.readFileSync(path.join(dir, 'messages/en.json'), 'utf8')).toBe(source);
    }
  }, 60_000);

  it('refuses to overwrite or validate an existing unsupported target', async () => {
    const dir = reactIntlFixture();
    const target = path.join(dir, 'messages/de.json');
    const contents = '{"welcome.title":[{"type":0,"value":"Hallo"}]}';
    fs.writeFileSync(target, contents);
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: ['en.json'] } }));
    const zip = new AdmZip();
    zip.addFile('de/en.json', Buffer.from('{"welcome.title":"Hallo","button.save":"Speichern"}'));
    routes.set('POST /api/v1/projects/42/export', () => ({ body: zip.toBuffer() }));
    const flags = ['--project-id', '42', '--languages', 'de', '--ci', '--api-base-url', baseUrl];
    const r = await run(['export', ...flags], dir);
    expect(r.code).not.toBe(0);
    expect(requests).toHaveLength(0);
    expect(fs.readFileSync(target, 'utf8')).toBe(contents);
    const flow = await run(['flow', '--full', ...flags], dir);
    expect(flow.code).not.toBe(0);
    expect(requests).toHaveLength(0);
    expect(fs.readFileSync(target, 'utf8')).toBe(contents);
    const validation = await run(['validate', ...flags], dir);
    expect(validation.code).toBe(3);
    expect(singleJson(validation.stdout)).toMatchObject({ ok: false, data: { issues: [{ type: 'invalid_file', language: 'de' }] } });
  }, 60_000);

  it('checks all returned message maps before writing any target file', async () => {
    const dir = reactIntlFixture();
    const target = path.join(dir, 'messages/de.json');
    const before = fs.readFileSync(target, 'utf8');
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: ['en.json'] } }));
    const zip = new AdmZip();
    zip.addFile('de/en.json', Buffer.from('{"welcome.title":"Hallo","button.save":"Speichern"}'));
    zip.addFile('fr/en.json', Buffer.from('{"welcome.title":{"defaultMessage":"Salut"}}'));
    routes.set('POST /api/v1/projects/42/export', () => ({ body: zip.toBuffer() }));
    const r = await run(['export', '--project-id', '42', '--languages', 'de,fr', '--ci', '--api-base-url', baseUrl], dir);
    expect(r.code).not.toBe(0);
    expect(requests).toHaveLength(2);
    expect(fs.readFileSync(target, 'utf8')).toBe(before);
    expect(fs.existsSync(path.join(dir, 'messages/fr.json'))).toBe(false);
  }, 60_000);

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

describe('improve', () => {
  const strings = (text: string) => ({
    body: { data: [{ id: 7, key: 'home', fullKey: 'nav.home', fileName: 'common', translations: [{ language: 'de', translatedText: text }] }] },
  });
  const args = ['--project-id', '9', '--ci', '--api-base-url'];

  it('resolves keys to ids, starts one job and with --wait reports what changed', async () => {
    let reads = 0;
    routes.set('GET /api/v1/projects/9/strings?key=nav.home&limit=100', () => strings(reads++ ? 'Start' : 'Startseite'));
    routes.set('POST /api/v1/translate/improve/batch', () => ({ status: 201, body: { jobId: 'job-1' } }));
    routes.set('GET /api/v1/jobs/job-1', () => ({ body: { id: 'job-1', status: 'completed' } }));
    const r = await run(['improve', 'nav.home', '--lang', 'de', '--instruction', 'shorter', '--wait', ...args, baseUrl], fixture({}));
    expect(r.code).toBe(0);
    expect(requests.find((q) => q.method === 'POST')!.body).toEqual({ projectId: 9, stringIds: [7], languages: ['de'], instruction: 'shorter' });
    expect(singleJson(r.stdout).data).toMatchObject({
      jobId: 'job-1',
      status: 'completed',
      results: [{ key: 'nav.home', language: 'de', previous: 'Startseite', translation: 'Start', changed: true }],
    });
  });

  it('exits 3 without starting a job when a key does not exist', async () => {
    routes.set('GET /api/v1/projects/9/strings?key=nope&limit=100', () => ({ body: { data: [] } }));
    const r = await run(['improve', 'nope', '--lang', 'de', ...args, baseUrl], fixture({}));
    expect(r.code).toBe(3);
    expect(singleJson(r.stdout).error).toBe('No string with key: nope');
    expect(requests.some((q) => q.method === 'POST')).toBe(false);
  });

  it('exits 2 with the API message when the free daily limit is reached', async () => {
    routes.set('GET /api/v1/projects/9/strings?key=nav.home&limit=100', () => strings('Startseite'));
    routes.set('POST /api/v1/translate/improve/batch', () => ({
      status: 403,
      body: { message: 'Free plan includes 20 improvements a day. Upgrade for unlimited.' },
    }));
    const r = await run(['improve', 'nav.home', '--lang', 'de', ...args, baseUrl], fixture({}));
    expect(r.code).toBe(2);
    expect(singleJson(r.stdout).error).toBe('Improve failed: Free plan includes 20 improvements a day. Upgrade for unlimited.');
  });

  it('exits 3 without keys or languages', async () => {
    expect((await run(['improve', '--lang', 'de', '--ci'], fixture({}))).code).toBe(3);
    expect((await run(['improve', 'nav.home', '--ci'], fixture({}))).code).toBe(3);
  });
});

describe('style learn', () => {
  const mine = 'I keep things short and plain, and I never open with a greeting when one line will do. '.repeat(4);
  const claudeExport = [
    { chat_messages: [{ sender: 'human', text: mine }, { sender: 'assistant', text: 'Certainly! Here is a very long and polite assistant answer.' }] },
  ];
  const patch = { writing_style: { voice: 'plain and short' }, formality: { level: 'casual' } };

  it('sends only the user messages of a chat export and prints the patch; --apply saves it', async () => {
    routes.set('POST /api/v1/tone-profile/9/learn-from-writing', (body) => ({ status: 201, body: { patch, analyzedChars: body.text.length } }));
    routes.set('PATCH /api/v1/tone-profile/9', () => ({ body: {} }));
    const dir = fixture({ 'conversations.json': claudeExport });
    const r = await run(['style', 'learn', 'conversations.json', '--apply', '--project-id', '9', '--ci', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(0);
    const sent = requests.find((q) => q.method === 'POST')!.body.text as string;
    expect(sent).toContain('I keep things short');
    expect(sent).not.toContain('Certainly');
    expect(requests.find((q) => q.method === 'PATCH')!.body).toEqual({ profile: patch });
    expect(singleJson(r.stdout).data).toMatchObject({ patch, applied: true, sources: [{ kind: 'claude', samples: 1 }] });
  });

  it('does not save without --apply', async () => {
    routes.set('POST /api/v1/tone-profile/9/learn-from-writing', () => ({ status: 201, body: { patch, analyzedChars: 300 } }));
    const dir = fixture({ 'me.txt': mine });
    const r = await run(['style', 'learn', 'me.txt', '--project-id', '9', '--ci', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(0);
    expect(singleJson(r.stdout).data.applied).toBe(false);
    expect(requests.some((q) => q.method === 'PATCH')).toBe(false);
  });

  it('exits 3 without calling the API when there is too little writing', async () => {
    const dir = fixture({ 'me.txt': 'Too short.' });
    const r = await run(['style', 'learn', 'me.txt', '--project-id', '9', '--ci', '--api-base-url', baseUrl], dir);
    expect(r.code).toBe(3);
    expect(requests).toHaveLength(0);
  });
});

describe('documents', () => {
  const doc = (status: string) => ({ id: 'd0c', filename: 'paper.md', academic: true, wordCount: 3, total: 1, jobs: [{ language: 'de', current: 0, status }] });
  const args = ['--project-id', '9', '--ci', '--api-base-url'];

  it('translate uploads the file, waits and saves each language into --out', async () => {
    routes.set('POST /api/v1/projects/9/documents', () => ({ status: 202, body: doc('pending') }));
    routes.set('GET /api/v1/projects/9/documents/d0c', () => ({ body: doc('completed') }));
    routes.set('GET /api/v1/projects/9/documents/d0c/download/de', () => ({
      body: Buffer.from('# Hallo Welt'),
      headers: { 'content-disposition': 'attachment; filename="paper.de.md"' },
    }));
    const dir = fixture({ 'paper.md': '# Hello world' });
    const r = await run(['documents', 'translate', 'paper.md', '--lang', 'de', '--academic', '--out', 'out', ...args, baseUrl], dir);
    expect(r.code).toBe(0);
    const upload = requests[0]!.body as string;
    expect(upload).toContain('filename="paper.md"');
    expect(upload).toContain('# Hello world');
    expect(upload).toMatch(/name="languages"\r\n\r\nde\r\n/);
    expect(upload).toMatch(/name="academic"\r\n\r\ntrue\r\n/);
    expect(fs.readFileSync(path.join(dir, 'out/paper.de.md'), 'utf8')).toBe('# Hallo Welt');
    expect(singleJson(r.stdout).data).toMatchObject({ id: 'd0c', status: 'completed' });
  }, 20_000);

  it('translate without --wait returns the queued document; a failed language exits 1', async () => {
    routes.set('POST /api/v1/projects/9/documents', () => ({ status: 202, body: doc('pending') }));
    const dir = fixture({ 'paper.md': '# Hello world' });
    const started = await run(['documents', 'translate', 'paper.md', '--lang', 'de', ...args, baseUrl], dir);
    expect(started.code).toBe(0);
    expect(singleJson(started.stdout).data).toMatchObject({ id: 'd0c', status: 'started' });

    routes.set('POST /api/v1/projects/9/documents', () => ({ status: 202, body: doc('failed') }));
    const failed = await run(['documents', 'translate', 'paper.md', '--lang', 'de', '--wait', ...args, baseUrl], dir);
    expect(failed.code).toBe(1);
    expect(singleJson(failed.stdout).error).toBe('Document translation failed for: de');
  });

  it('list prints the documents; download saves one language; a server file name cannot leave --out', async () => {
    routes.set('GET /api/v1/projects/9/documents', () => ({ body: { wordsPerCredit: 250, documents: [doc('completed')] } }));
    routes.set('GET /api/v1/projects/9/documents/d0c/download/de', () => ({
      body: Buffer.from('x'),
      headers: { 'content-disposition': 'attachment; filename="../../evil.md"' },
    }));
    const dir = fixture({});
    const list = await run(['documents', 'list', ...args, baseUrl], dir);
    expect(singleJson(list.stdout).data.documents[0].id).toBe('d0c');
    const dl = await run(['documents', 'download', 'd0c', '--lang', 'de', '--out', 'out', ...args, baseUrl], dir);
    expect(dl.code).toBe(0);
    expect(fs.existsSync(path.join(dir, 'out/evil.md'))).toBe(true);
  });

  it('exits 3 on a missing file, language or subcommand', async () => {
    expect((await run(['documents', 'translate', 'nope.md', '--lang', 'de', '--ci'], fixture({}))).code).toBe(3);
    expect((await run(['documents', 'download', 'd0c', '--ci'], fixture({}))).code).toBe(3);
    expect((await run(['documents', 'sync', '--ci'], fixture({}))).code).toBe(3);
  });
});

describe('refused requests', () => {
  const LIMIT = { message: 'Translation limit reached (200). Upgrade your plan for unlimited translations.', error: 'Forbidden', statusCode: 403 };
  const args = () => ['--project-id', '42', '--ci', '--api-base-url', baseUrl];
  const files = { 'locales/en/translation.json': { save: 'Save' } };
  const cases = [
    ['translate', ['translate', '--languages', 'de'], 'POST /api/v1/projects/42/translate/batch'],
    ['upload', ['upload'], 'POST /api/v1/projects/42/strings/upload'],
    ['export', ['export', '--languages', 'de'], 'POST /api/v1/projects/42/export'],
    ['project', ['project', 'list'], 'GET /api/v1/projects'],
    ['agent', ['agent', 'prepare', '--languages', 'de'], 'POST /api/v1/projects/42/agent/prepare'],
  ] as const;

  it.each(cases)('%s: a plan limit exits 2 with the API reason in one result, after one request', async (command, argv, route) => {
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: [] } }));
    routes.set(route, () => ({ status: 403, body: LIMIT }));
    const r = await run([...argv, ...args()], fixture(files));
    expect(r.code).toBe(2);
    const out = singleJson(r.stdout);
    expect(out).toMatchObject({ ok: false, command });
    expect(out.error).toContain('Translation limit reached (200)');
    expect(out.error).not.toContain('rejected');
    expect(requests.filter((q) => `${q.method} ${q.url}` === route)).toHaveLength(1);
  });

  it.each(cases)('%s: a bad key exits 2 and blames the key', async (command, argv, route) => {
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: [] } }));
    routes.set(route, () => ({ status: 401, body: { message: 'Unauthorized' } }));
    const r = await run([...argv, ...args()], fixture(files));
    expect(r.code).toBe(2);
    expect(singleJson(r.stdout)).toMatchObject({ ok: false, command });
    expect(singleJson(r.stdout).error).toContain('The API key was rejected (401)');
  });

  it('a network failure still exits 1 and is not called an authentication problem', async () => {
    const r = await run(['translate', '--languages', 'de', '--project-id', '42', '--ci', '--api-base-url', 'http://127.0.0.1:1'], fixture({}));
    expect(r.code).toBe(1);
    expect(singleJson(r.stdout).error).toContain('ECONNREFUSED');
  });

  it('flow --ci reports the limit in its steps and asks for the translation once', async () => {
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: [] } }));
    routes.set('POST /api/v1/projects/42/strings/upload', () => ({ status: 201, body: {} }));
    routes.set('POST /api/v1/projects/42/translate/batch', () => ({ status: 403, body: LIMIT }));
    const dir = fixture({ ...files, 'package.json': { name: 'shop', dependencies: { i18next: '^25.0.0', 'react-i18next': '^16.0.0' } } });
    const r = await run(['flow', '--upload', '--translate', '--languages', 'de', ...args()], dir);
    expect(r.code).toBe(1);
    const step = singleJson(r.stdout).data.steps.find((s: any) => s.label === 'translate');
    expect(step.error).toContain('Translation limit reached (200)');
    expect(requests.filter((q) => q.url.endsWith('/translate/batch'))).toHaveLength(1);
  }, 30_000);

  const flowFiles = {
    ...files,
    'package.json': { name: 'shop', dependencies: { i18next: '^25.0.0', 'react-i18next': '^16.0.0' } },
    'src/main.ts': 'export const ready = true;\n',
  };
  const UPLOAD = 'POST /api/v1/projects/42/strings/upload';
  const TRANSLATE = 'POST /api/v1/projects/42/translate/batch';

  it.each([
    ['a plan-limit 403', 403, LIMIT, 'Translation limit reached (200)'],
    ['a permission 403', 403, { message: 'You need edit access to this project', error: 'Forbidden', statusCode: 403 }, 'You need edit access to this project'],
    ['a 401', 401, { message: 'Unauthorized', statusCode: 401 }, 'The API key was rejected (401)'],
  ])('flow --ci: %s on upload sends no translate or export request', async (_name, status, body, reason) => {
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: [] } }));
    routes.set(UPLOAD, () => ({ status, body }));
    routes.set(TRANSLATE, () => ({ status: 201, body: { jobId: 'j1' } }));
    const r = await run(['flow', '--upload', '--translate', '--export', '--languages', 'de', ...args()], fixture(flowFiles));
    expect(requests.map((q) => `${q.method} ${q.url}`)).toEqual([UPLOAD]);
    expect(r.code).toBe(1);
    const out = singleJson(r.stdout);
    expect(out).toMatchObject({ ok: false, command: 'flow', data: { success: false, failedSteps: ['upload'] } });
    expect(out.data.steps.find((s: any) => s.label === 'upload').error).toContain(reason);
  }, 30_000);

  it('flow --ci translates after a successful upload', async () => {
    routes.set('GET /api/v1/projects/42', () => ({ body: { id: 42, files: [] } }));
    routes.set(UPLOAD, () => ({ status: 201, body: {} }));
    routes.set(TRANSLATE, () => ({ status: 201, body: { jobId: 'j1' } }));
    const r = await run(['flow', '--upload', '--translate', '--languages', 'de', ...args()], fixture(flowFiles));
    expect(r.code).toBe(0);
    const out = singleJson(r.stdout);
    expect(out).toMatchObject({ ok: true, command: 'flow', data: { success: true } });
    expect(out.data.steps.slice(-2)).toEqual([{ ok: true, label: 'upload' }, { ok: true, label: 'translate' }]);
    expect(requests.filter((q) => q.method === 'POST').map((q) => `${q.method} ${q.url}`)).toEqual([UPLOAD, TRANSLATE]);
  }, 30_000);
});

describe('unknown command', () => {
  it('exits 3', async () => {
    const r = await run(['nope', '--ci'], fixture({}));
    expect(r.code).toBe(3);
    expect(singleJson(r.stdout)).toMatchObject({ ok: false, command: 'nope' });
  });
});
