import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { authenticateCli } from '../services/api/session';
import { clearCliAuthSession, readCliAuthSession } from '../services/api/auth';
import { toErrorMessage } from '../utils/errors';

function getSubcommand(args: ParsedArgs) {
  const list = Array.isArray(args._) ? args._ : [];
  const candidate = list[1];
  return candidate == null ? 'login' : String(candidate);
}

export async function authCommand(args: ParsedArgs = {}) {
  const subcommand = getSubcommand(args);
  const baseUrl = typeof args['api-base-url'] === 'string' ? String(args['api-base-url']) : undefined;

  try {
    if (subcommand === 'logout') {
      await clearCliAuthSession();
      // eslint-disable-next-line no-console
      console.log(pc.green('Logged out.'));
      return;
    }

    if (subcommand === 'status' || subcommand === 'whoami') {
      const session = await readCliAuthSession();
      if (!session) {
        // eslint-disable-next-line no-console
        console.log(pc.yellow('Not authenticated.'));
        return;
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
      return;
    }

    await authenticateCli({
      baseUrl,
      interactive: process.stdin.isTTY,
      onInfo: (message) => {
        // eslint-disable-next-line no-console
        const isUrl = typeof message === 'string' && /^https?:\/\//.test(message);
        // eslint-disable-next-line no-console
        console.log(isUrl ? pc.cyan(message) : pc.dim(message));
      },
    });

    // eslint-disable-next-line no-console
    console.log(pc.green('Authentication successful.'));
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error(pc.red(`Auth failed: ${toErrorMessage(error)}`));
  }
}
