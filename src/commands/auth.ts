import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { authenticateCli } from '../services/api/session';
import { clearCliAuthSession, readCliAuthSession } from '../services/api/auth';
import { findProjectRoot } from '../services/fs/project';
import { readCliConfig, writeCliConfig } from '../services/fs/config';
import { toErrorMessage } from '../utils/errors';

type JwtPayload = Record<string, unknown>;

function decodeBase64Url(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(`${normalized}${padding}`, 'base64').toString('utf8');
}

function getJwtPayload(token: string): JwtPayload | null {
  const parts = String(token || '').split('.');
  if (parts.length < 2) return null;

  try {
    const raw = decodeBase64Url(parts[1]);
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as JwtPayload;
  } catch {
    return null;
  }
}

function getSessionIdentity(accessToken: string): string | null {
  const payload = getJwtPayload(accessToken);
  if (!payload) return null;

  const sub = payload.sub;
  if (typeof sub === 'string' && sub.trim().length > 0) return sub.trim();

  const id = payload.id;
  if (typeof id === 'string' && id.trim().length > 0) return id.trim();
  if (typeof id === 'number' && Number.isFinite(id)) return String(id);

  const userId = payload.userId;
  if (typeof userId === 'string' && userId.trim().length > 0) return userId.trim();
  if (typeof userId === 'number' && Number.isFinite(userId)) return String(userId);

  const email = payload.email;
  if (typeof email === 'string' && email.trim().length > 0) return email.trim().toLowerCase();

  return null;
}

async function resetAccountScopedConfig(repoRoot: string) {
  const config = await readCliConfig(repoRoot);
  config.projectId = undefined;
  config.targetLanguages = [];
  await writeCliConfig(repoRoot, config);
}

function getSubcommand(args: ParsedArgs) {
  const list = Array.isArray(args._) ? args._ : [];
  const candidate = list[1];
  return candidate == null ? 'login' : String(candidate);
}

export async function authCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const subcommand = getSubcommand(args);
  const baseUrl = typeof args['api-base-url'] === 'string' ? String(args['api-base-url']) : undefined;

  try {
    if (subcommand === 'logout') {
      await clearCliAuthSession();
      // eslint-disable-next-line no-console
      console.log(pc.green('Logged out.'));
      return true;
    }

    if (subcommand === 'status' || subcommand === 'whoami') {
      const session = await readCliAuthSession();
      if (!session) {
        // eslint-disable-next-line no-console
        console.log(pc.yellow('Not authenticated.'));
        return true;
      }

      // eslint-disable-next-line no-console
      console.log(pc.green('Authenticated session found.'));
      // eslint-disable-next-line no-console
      console.log(`- token type: ${session.tokenType}`);
      // eslint-disable-next-line no-console
      console.log(`- obtained at: ${session.obtainedAt}`);
      if (session.expiresAt) {
        // eslint-disable-next-line no-console
        console.log(`- expires at: ${session.expiresAt}`);
      }
      return true;
    }

    const previousSession = await readCliAuthSession();
    const authResult = await authenticateCli({
      baseUrl,
      interactive: process.stdin.isTTY,
      onInfo: (message) => {
        // eslint-disable-next-line no-console
        const isUrl = typeof message === 'string' && /^https?:\/\//.test(message);
        // eslint-disable-next-line no-console
        console.log(isUrl ? pc.cyan(message) : pc.dim(message));
      },
    });

    const previousIdentity = previousSession?.accessToken
      ? getSessionIdentity(previousSession.accessToken)
      : null;
    const currentIdentity = getSessionIdentity(authResult.session.accessToken);

    if (previousIdentity && currentIdentity && previousIdentity !== currentIdentity) {
      const project = await findProjectRoot(repoRoot);
      if (project) {
        await resetAccountScopedConfig(project.repoRoot);
      }
    }

    // eslint-disable-next-line no-console
    console.log(pc.green('Authentication successful.'));
    return true;
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error(pc.red(`Auth failed: ${toErrorMessage(error)}`));
    return false;
  }
}
