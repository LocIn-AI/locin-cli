import { confirm, isCancel } from '@clack/prompts';
import pc from 'picocolors';
import { ensureAuthenticatedApiClient } from '../api/session';
import { checkStringClassifierEntitlement } from '../api/entitlements';
import { readCliConfig } from '../fs/config';
import {
  applyDeepClassification,
  collectDeepCandidates,
  type DeepScanResult,
} from './candidates';

export type OfferDeepScanOutcome =
  | { kind: 'not-entitled' }            // user is on free plan or check failed — silent skip
  | { kind: 'no-candidates' }           // nothing to offer
  | { kind: 'project-missing'; message: string }
  | { kind: 'declined' }                // user said no
  | { kind: 'skipped-non-tty' }         // CI/non-TTY without --deep
  | { kind: 'completed'; result: DeepScanResult };

export type OfferDeepScanOptions = {
  /**
   * `--deep` / `--deep-scan` flag value. In TTY this just changes the prompt's
   * default to Yes. In non-TTY this is the gate: true → run, false → skip.
   */
  flagSet?: boolean;
  interactive?: boolean;       // false in --json/--ci/non-TTY
  apiBaseUrl?: string;
  apiToken?: string;
  onLog?: (message: string) => void;
  /**
   * Hook so callers can show their own "applying..." indicators without us
   * dictating the format.
   */
  onProgress?: (event: { stage: 'classify' | 'fix'; message: string }) => void;
};

const HEADER = pc.bold('Deep scan available');

/**
 * Single entry point for the Pass 2 offering. Used by both `analyze` and
 * `flow` so the UX is identical wherever the main fixer runs.
 *
 * Order of operations is important:
 *   1. Resolve config / projectId. If absent, bail with a hint — don't even
 *      authenticate, since this is a hard-stop on configuration anyway.
 *   2. Authenticate. We have to do this before the entitlement check, but
 *      we keep the resulting client so we don't authenticate twice.
 *   3. Probe entitlement. Anything other than 'ok' → silent skip; we don't
 *      surface "you're not a Pro user" unsolicited.
 *   4. Collect candidates. If zero, silent skip.
 *   5. Prompt (or honor flag in non-TTY).
 *   6. Classify + fix using the already-authenticated client.
 */
export async function offerDeepScan(
  repoRoot: string,
  options: OfferDeepScanOptions = {},
): Promise<OfferDeepScanOutcome> {
  const log = options.onLog ?? (() => undefined);
  const interactive = Boolean(options.interactive);
  const flagSet = Boolean(options.flagSet);

  const config = await readCliConfig(repoRoot);

  // Config opt-out: respect `offerDeepScan: false` unless the user passed
  // --deep explicitly this run. The flag is "I want this *now*"; the config
  // is "stop pestering me by default."
  if (config.offerDeepScan === false && !flagSet) {
    return { kind: 'not-entitled' };
  }

  if (typeof config.projectId !== 'number' || !Number.isFinite(config.projectId)) {
    // Without a project we can't even authorize; don't probe entitlement, just
    // tell the user how to fix it. Only surface this when the flag was set —
    // otherwise we'd be nagging users who never asked for the feature.
    if (!flagSet) return { kind: 'not-entitled' };
    return {
      kind: 'project-missing',
      message:
        'Deep scan needs a projectId in .locin-cli.json. Run `locin projects` to link this repo first.',
    };
  }
  const projectId = config.projectId;

  // ── Auth + entitlement probe ──────────────────────────────────────────────
  // ensureAuthenticatedApiClient does NOT trigger the device flow when there's
  // no cached session and interactive: false — it throws. That's exactly what
  // we want here: in non-TTY without --deep we shouldn't be poking auth at all.
  if (!flagSet && !interactive) {
    return { kind: 'skipped-non-tty' };
  }

  let client;
  try {
    const auth = await ensureAuthenticatedApiClient({
      baseUrl: options.apiBaseUrl ?? config.apiBaseUrl,
      token: options.apiToken ?? config.token,
      // Only auto-prompt for device auth when the user explicitly asked for
      // deep scan via the flag. Otherwise we'd hijack a normal `analyze` run
      // with a browser popup just to probe entitlement.
      interactive: interactive && flagSet,
    });
    client = auth.client;
  } catch {
    // Not authenticated → silently skip. No point offering a feature the
    // user can't use without a separate `locin auth` step; if they want it
    // they can authenticate first and re-run.
    return { kind: 'not-entitled' };
  }

  const entitlement = await checkStringClassifierEntitlement(client);
  if (!entitlement.entitled) {
    // Silent skip. Don't surface "this is a Pro feature" unless they explicitly
    // asked for it via the flag — that's the line between informing and
    // upselling.
    if (flagSet) {
      log(
        pc.yellow(
          entitlement.reason === 'unsupported'
            ? '  Deep scan endpoint not available on this server build. Skipping.'
            : '  Deep scan requires a Pro plan. Skipping.',
        ),
      );
    }
    return { kind: 'not-entitled' };
  }

  // ── Collect candidates ────────────────────────────────────────────────────
  const candidates = await collectDeepCandidates(repoRoot);
  if (candidates.length === 0) {
    return { kind: 'no-candidates' };
  }

  // ── Prompt or honor flag ──────────────────────────────────────────────────
  let proceed: boolean;
  if (interactive) {
    log('');
    log(HEADER);
    log(
      pc.dim(
        `  Found ${candidates.length} candidate string(s) outside JSX (objects, function args, returns, etc.).`,
      ),
    );
    log(
      pc.dim(
        '  Sending to the classifier to identify user-facing ones, then auto-wrapping the confirmed matches in t().',
      ),
    );
    log('');

    const answer = await confirm({
      message: `Run deep scan on ${candidates.length} candidate(s)?`,
      initialValue: flagSet,
    });
    if (isCancel(answer)) return { kind: 'declined' };
    proceed = Boolean(answer);
  } else {
    // Non-TTY: --deep is the only way in.
    proceed = flagSet;
  }

  if (!proceed) return { kind: 'declined' };

  // ── Classify + fix ────────────────────────────────────────────────────────
  const result = await applyDeepClassification(repoRoot, candidates, projectId, {
    client,
    apiBaseUrl: options.apiBaseUrl ?? config.apiBaseUrl,
    apiToken: options.apiToken ?? config.token,
    interactive,
    onProgress: options.onProgress,
  });

  return { kind: 'completed', result };
}
