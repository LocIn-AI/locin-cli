import { confirm, isCancel } from '@clack/prompts';
import pc from 'picocolors';
import { ensureAuthenticatedApiClient } from '../api/session';
import { checkStringClassifierEntitlement } from '../api/entitlements';
import { readCliConfig, writeCliConfig } from '../fs/config';
import { debugLog } from '../../cli/debug';
import { didCollectionHitCap, getCandidateCap } from '../../reports/candidateStrings';
import {
  applyDeepClassification,
  collectDeepCandidates,
  type DeepScanResult,
} from './candidates';

export type OfferDeepScanOutcome =
  | { kind: 'not-entitled' }            // user is on free plan or check failed — silent skip
  | { kind: 'no-candidates' }           // nothing to offer
  | { kind: 'project-missing'; message: string }
  | { kind: 'declined' }                // user said no to the main prompt
  | { kind: 'consent-declined' }        // user said no to the cloud-classifier consent prompt (persisted)
  | { kind: 'consent-required' }        // non-TTY: consent not yet granted, no flag/env override
  | { kind: 'skipped-non-tty' }         // CI/non-TTY without --deep
  | { kind: 'completed'; result: DeepScanResult };

export type OfferDeepScanOptions = {
  /**
   * `--deep` / `--deep-scan` flag value. In TTY this just changes the prompt's
   * default to Yes. In non-TTY this is the gate: true → run, false → skip.
   */
  flagSet?: boolean;
  /**
   * `--accept-cloud-classifier` flag value. Non-interactively grants
   * cloud-classifier consent for this run AND persists it to .locin-cli.json
   * so subsequent runs don't re-prompt. Equivalent to setting
   * LOCIN_ACCEPT_CLOUD_CLASSIFIER=1.
   */
  acceptCloudClassifier?: boolean;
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

const CONSENT_HEADER = pc.bold('Cloud classifier consent (one-time)');

function readEnvAccept(): boolean {
  const raw = (process.env.LOCIN_ACCEPT_CLOUD_CLASSIFIER ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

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

  debugLog('deep-scan', 'offerDeepScan invoked', { repoRoot, flagSet, interactive });

  const config = await readCliConfig(repoRoot);
  debugLog('deep-scan', 'config loaded', {
    offerDeepScan: config.offerDeepScan,
    projectId: config.projectId,
    hasToken: Boolean(config.token),
    apiBaseUrl: config.apiBaseUrl,
  });

  // Config opt-out: respect `offerDeepScan: false` unless the user passed
  // --deep explicitly this run. The flag is "I want this *now*"; the config
  // is "stop pestering me by default."
  if (config.offerDeepScan === false && !flagSet) {
    debugLog('deep-scan', 'gate: config opt-out (offerDeepScan=false) and flag not set → not-entitled');
    return { kind: 'not-entitled' };
  }

  if (typeof config.projectId !== 'number' || !Number.isFinite(config.projectId)) {
    // Without a project we can't even authorize; don't probe entitlement, just
    // tell the user how to fix it. Only surface this when the flag was set —
    // otherwise we'd be nagging users who never asked for the feature.
    debugLog('deep-scan', 'gate: projectId missing or invalid', {
      projectId: config.projectId,
      flagSet,
    });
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
    debugLog('deep-scan', 'gate: non-TTY without --deep → skipped-non-tty');
    return { kind: 'skipped-non-tty' };
  }

  let client;
  try {
    debugLog('deep-scan', 'authenticating', {
      baseUrl: options.apiBaseUrl ?? config.apiBaseUrl,
      hasToken: Boolean(options.apiToken ?? config.token),
      interactiveAuth: interactive && flagSet,
    });
    const auth = await ensureAuthenticatedApiClient({
      baseUrl: options.apiBaseUrl ?? config.apiBaseUrl,
      token: options.apiToken ?? config.token,
      // Only auto-prompt for device auth when the user explicitly asked for
      // deep scan via the flag. Otherwise we'd hijack a normal `analyze` run
      // with a browser popup just to probe entitlement.
      interactive: interactive && flagSet,
    });
    client = auth.client;
    debugLog('deep-scan', 'auth ok', {
      hasSession: Boolean(auth.session),
      baseUrl: auth.baseUrl,
    });
  } catch (err) {
    // Not authenticated → silently skip. No point offering a feature the
    // user can't use without a separate `locin auth` step; if they want it
    // they can authenticate first and re-run.
    debugLog('deep-scan', 'auth failed → not-entitled', {
      error: err instanceof Error ? err.message : String(err),
    });
    return { kind: 'not-entitled' };
  }

  debugLog('deep-scan', 'probing entitlement endpoint');
  const entitlement = await checkStringClassifierEntitlement(client);
  debugLog('deep-scan', 'entitlement result', {
    entitled: entitlement.entitled,
    reason: entitlement.reason,
  });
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

  // ── Cloud-classifier consent gate ─────────────────────────────────────────
  // First-run opt-in: deep scan sends candidate strings (text + snippet +
  // file path + enclosing function) to the classifier endpoint. We persist
  // the answer in .locin-cli.json so subsequent runs don't re-prompt.
  // Precedence:
  //   1. Flag/env override → treat as explicit Yes; persist as true (even
  //      if a previous No was stored — the user is overriding their decision).
  //   2. Stored true  → proceed silently.
  //   3. Stored false → skip with consent-declined.
  //   4. Undefined    → prompt in TTY; require flag/env in non-TTY.
  const envAccept = readEnvAccept();
  const flagAccept = Boolean(options.acceptCloudClassifier);
  const explicitAccept = envAccept || flagAccept;
  debugLog('deep-scan', 'consent state', {
    stored: config.cloudClassifierConsent,
    envAccept,
    flagAccept,
  });

  if (explicitAccept) {
    if (config.cloudClassifierConsent !== true) {
      debugLog('deep-scan', 'consent: persisting explicit accept');
      await writeCliConfig(repoRoot, { ...config, cloudClassifierConsent: true });
    }
  } else if (config.cloudClassifierConsent === false) {
    debugLog('deep-scan', 'consent: previously declined → consent-declined');
    if (flagSet) {
      log(
        pc.yellow(
          '  Cloud classifier consent was previously declined. Re-enable with --accept-cloud-classifier or by editing .locin-cli.json.',
        ),
      );
    }
    return { kind: 'consent-declined' };
  } else if (config.cloudClassifierConsent === undefined) {
    if (!interactive) {
      debugLog('deep-scan', 'consent: undefined in non-TTY without override → consent-required');
      if (flagSet) {
        log(
          pc.yellow(
            '  Deep scan needs cloud-classifier consent. Re-run with --accept-cloud-classifier or set LOCIN_ACCEPT_CLOUD_CLASSIFIER=1.',
          ),
        );
      }
      return { kind: 'consent-required' };
    }

    log('');
    log(CONSENT_HEADER);
    log(
      pc.dim(
        '  Deep scan sends candidate strings — including the surrounding code snippet,',
      ),
    );
    log(
      pc.dim(
        '  enclosing function name, file path, and line/column — to the LocIn classifier',
      ),
    );
    log(
      pc.dim(
        '  endpoint (Pro feature) to determine which strings are user-facing.',
      ),
    );
    log(pc.dim('  Your answer will be saved to .locin-cli.json (cloudClassifierConsent).'));
    log('');

    const consent = await confirm({
      message: 'Allow sending candidate snippets to the LocIn classifier?',
      initialValue: false,
    });
    if (isCancel(consent)) {
      debugLog('deep-scan', 'consent: prompt cancelled');
      return { kind: 'declined' };
    }
    const accepted = Boolean(consent);
    debugLog('deep-scan', 'consent: prompt answered', { accepted });
    await writeCliConfig(repoRoot, { ...config, cloudClassifierConsent: accepted });
    if (!accepted) {
      return { kind: 'consent-declined' };
    }
  }

  // ── Collect candidates ────────────────────────────────────────────────────
  debugLog('deep-scan', 'collecting candidates');
  const candidates = await collectDeepCandidates(repoRoot);
  const cappedAt = didCollectionHitCap() ? getCandidateCap() : null;
  debugLog('deep-scan', 'candidates collected', {
    count: candidates.length,
    cappedAt,
  });
  if (candidates.length === 0) {
    return { kind: 'no-candidates' };
  }
  if (cappedAt !== null) {
    log(
      pc.yellow(
        `  Note: candidate scan stopped at the safety cap (${cappedAt}). Narrow sourcePatterns in .locin-cli.json to scan only the directories you want classified.`,
      ),
    );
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
    if (isCancel(answer)) {
      debugLog('deep-scan', 'user cancelled prompt');
      return { kind: 'declined' };
    }
    proceed = Boolean(answer);
    debugLog('deep-scan', 'prompt answered', { proceed });
  } else {
    // Non-TTY: --deep is the only way in.
    proceed = flagSet;
    debugLog('deep-scan', 'non-interactive proceed decision', { proceed });
  }

  if (!proceed) return { kind: 'declined' };

  // ── Classify + fix ────────────────────────────────────────────────────────
  debugLog('deep-scan', 'starting classify+fix', {
    projectId,
    candidates: candidates.length,
  });
  const result = await applyDeepClassification(repoRoot, candidates, projectId, {
    client,
    apiBaseUrl: options.apiBaseUrl ?? config.apiBaseUrl,
    apiToken: options.apiToken ?? config.token,
    interactive,
    onProgress: options.onProgress,
  });
  debugLog('deep-scan', 'classify+fix complete', {
    reason: result.reason,
    candidatesFound: result.candidatesFound,
    candidatesClassified: result.candidatesClassified,
    candidatesConfirmed: result.candidatesConfirmed,
    fixesApplied: result.fixesApplied,
    errors: result.errors.length,
  });

  return { kind: 'completed', result };
}
