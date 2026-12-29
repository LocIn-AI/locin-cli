import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withAuthenticatedApiClient } from '../src/services/api/session';
import * as auth from '../src/services/api/auth';

vi.mock('../src/services/api/auth', async (original) => ({
  ...(await original<typeof auth>()),
  runDeviceAuthorizationFlow: vi.fn(),
}));

const login = vi.mocked(auth.runDeviceAuthorizationFlow);
const http = (status: number, data?: unknown) => Object.assign(new Error(`status ${status}`), { isAxiosError: true, response: { status, data } });
const LIMIT = { message: 'Translation limit reached (200). Upgrade your plan for unlimited translations.', error: 'Forbidden', statusCode: 403 };
let cachePath: string;

beforeEach(() => {
  vi.stubEnv('CI', '');
  vi.stubEnv('LOCIN_API_KEY', '');
  cachePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'locin-session-')), 'auth.json');
  const session = { accessToken: 'old', refreshToken: 'r', tokenType: 'Bearer', obtainedAt: new Date().toISOString() };
  fs.writeFileSync(cachePath, JSON.stringify(session));
  login.mockReset().mockResolvedValue({ ...session, accessToken: 'new' });
});
afterEach(() => vi.unstubAllEnvs());

/** Runs a task that fails with each error in turn, then succeeds. */
async function attempt(errors: unknown[], options: { token?: string; interactive?: boolean } = {}) {
  const queue = [...errors];
  const task = vi.fn(async () => {
    if (queue.length) throw queue.shift();
    return 'done';
  });
  const outcome: any = await withAuthenticatedApiClient({ interactive: true, cachePath, ...options }, task).catch((e) => e);
  return { outcome, calls: task.mock.calls.length, logins: login.mock.calls.length };
}

describe('withAuthenticatedApiClient', () => {
  it('logs in again once on a 401 and repeats the request', async () => {
    expect(await attempt([http(401)])).toEqual({ outcome: 'done', calls: 2, logins: 1 });
  });

  it.each([
    ['plan limit', LIMIT, 'LocIn refused the request (403): Translation limit reached (200). Upgrade your plan for unlimited translations. See your plan and credits at https://app.locin.dev.'],
    ['credits', { message: 'Insufficient tokens. You need 40 tokens but have 3.' }, 'LocIn refused the request (403): Insufficient tokens. You need 40 tokens but have 3. See your plan and credits at https://app.locin.dev.'],
    ['key scope', { message: 'API key missing required scopes: translate' }, 'LocIn refused the request (403): API key missing required scopes: translate. Create a key with that scope at https://app.locin.dev (Settings > Developer).'],
    ['permission', { message: 'You need edit access to this project' }, 'LocIn refused the request (403): You need edit access to this project.'],
    ['bytes, as export gets them', Buffer.from(JSON.stringify({ message: ['No export', 'today'] })), 'LocIn refused the request (403): No export; today.'],
  ])('403 %s: shows the reason, without a login or a second request', async (_name, body, message) => {
    const { outcome, calls, logins } = await attempt([http(403, body)]);
    expect(outcome).toBeInstanceOf(auth.DeviceAuthorizationError);
    expect(outcome.message).toBe(message);
    expect([calls, logins]).toEqual([1, 0]);
  });

  it.each([['missing', undefined], ['empty', ''], ['no message', {}], ['HTML', '<html>Blocked</html>'], ['bad bytes', Buffer.from('{')]])(
    '403 with a body that is %s claims neither a bad key nor a plan limit',
    async (_name, body) => {
      const { outcome, logins } = await attempt([http(403, body)], { token: 'lk_test' });
      expect(outcome.message).toMatch(/^LocIn refused the request \(403\) without giving a reason\./);
      expect(outcome.message).not.toMatch(/rejected|upgrade|Blocked/i);
      expect(logins).toBe(0);
    },
  );

  it('cleans the API message: no escape codes, line breaks, credentials or endless text', async () => {
    const message = `\u001b[31mDenied\u001b[0m\nfor lk_${'a'.repeat(40)} and eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl ${'x'.repeat(2000)}`;
    const { outcome } = await attempt([http(403, { message })]);
    expect(outcome.message).toMatch(/^LocIn refused the request \(403\): Denied for lk_\*\*\* and \*\*\* x+/);
    expect(outcome.message.length).toBeLessThan(600);
  });

  it('a rejected API key (401) names the key and never logs in', async () => {
    const { outcome, calls, logins } = await attempt([http(401)], { token: 'lk_bad' });
    expect(outcome.message).toMatch(/^The API key was rejected \(401\)/);
    expect([calls, logins]).toEqual([1, 0]);
  });

  it('a non-interactive 401 fails without a login', async () => {
    const { outcome, logins } = await attempt([http(401)], { interactive: false });
    expect(outcome.message).toMatch(/^Authentication failed \(401\)/);
    expect(logins).toBe(0);
  });

  it('after a login, reports what actually went wrong', async () => {
    expect((await attempt([http(401), http(401)])).outcome.message).toBe('Authentication failed. Please start authentication again and retry.');
    expect((await attempt([http(401), http(403, LIMIT)])).outcome.message).toContain('Translation limit reached (200)');
    const down = http(500);
    expect((await attempt([http(401), down])).outcome).toBe(down);
  });

  it('a failed login ends as an authentication failure', async () => {
    login.mockRejectedValue(new Error('timeout'));
    expect((await attempt([http(401)])).outcome).toMatchObject({ code: 'auth_failed', message: 'Authentication failed. Please start authentication again and retry.' });
  });

  it('passes network and server errors through', async () => {
    for (const error of [Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }), http(500)]) {
      login.mockClear();
      expect(await attempt([error])).toEqual({ outcome: error, calls: 1, logins: 0 });
    }
  });
});
