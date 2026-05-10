import type { AxiosInstance } from 'axios';
import { ESLint } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import {
  candidateStringsRule,
  clearCollectedCandidates,
  didCollectionHitCap,
  getCandidateCap,
  getCollectedCandidates,
  type Candidate,
} from '../../reports/candidateStrings';
import { debugLog } from '../../cli/debug';
import { readCliConfig } from '../fs/config';
import { withAuthenticatedApiClient } from '../api/session';
import {
  ClassifierApiError,
  classifyCandidates,
  type ClassifierError,
  type ClassifyResult,
  type WireCandidate,
} from '../api/classifier';

const JS_TS_PATTERNS = ['**/*.{js,jsx,ts,tsx}'];
const DEFAULT_IGNORES = ['**/node_modules/**', '**/dist/**', '**/.git/**', '**/*.d.ts'];
const RULE_ID = 'internalization/candidate-strings';

/**
 * Split user-configured sourcePatterns into positive globs (for lintFiles)
 * and negation globs (rolled into the ignore list). lintFiles only accepts
 * positive patterns; ignores need to live on the flat-config side.
 */
function partitionSourcePatterns(patterns: readonly string[] | undefined): {
  positives: string[];
  negations: string[];
} {
  if (!patterns || patterns.length === 0) {
    return { positives: JS_TS_PATTERNS, negations: [] };
  }
  const positives: string[] = [];
  const negations: string[] = [];
  for (const p of patterns) {
    if (typeof p !== 'string' || p.length === 0) continue;
    if (p.startsWith('!')) {
      negations.push(p.slice(1));
    } else {
      positives.push(p);
    }
  }
  return {
    positives: positives.length > 0 ? positives : JS_TS_PATTERNS,
    negations,
  };
}

export type DeepScanReason =
  | 'no-candidates'        // candidate rule found nothing — no work, no error
  | 'no-confirmed'         // server confirmed zero, no fix pass needed
  | 'fixed'                // happy path
  | 'classifier-failed'    // every batch errored
  | 'auth-failed'          // 401 / forbidden — couldn't even start
  | 'project-missing'      // no projectId in .locin-cli.json
  | 'project-not-found';   // 404 from server

export type DeepScanResult = {
  reason: DeepScanReason;
  candidatesFound: number;
  candidatesClassified: number;
  candidatesConfirmed: number;
  fixesApplied: number;
  errors: ClassifierError[];
  message?: string;
};

type ApplyOptions = {
  onProgress?: (event: { stage: 'classify' | 'fix'; message: string }) => void;
  apiBaseUrl?: string;
  apiToken?: string;
  interactive?: boolean;
  /**
   * Pre-authenticated client. Skips the device-auth flow entirely. Used by
   * callers that already had to authenticate for a prior step (entitlement
   * probe, etc.) so we don't pay for a second round-trip / re-prompt.
   */
  client?: AxiosInstance;
};

function buildEslint(
  repoRoot: string,
  allowedHashes: string[] = [],
  filePatterns: string[] = JS_TS_PATTERNS,
  extraIgnores: string[] = [],
): ESLint {
  return new ESLint({
    cwd: repoRoot,
    fix: allowedHashes.length > 0,
    overrideConfigFile: true,
    overrideConfig: [
      // Global ignore block (flat-config requirement: ignores act globally
      // only when they're the sole key in a config object).
      { ignores: [...DEFAULT_IGNORES, ...extraIgnores] },
      {
        files: filePatterns,
        languageOptions: {
          parser: tsParser as never,
          parserOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            ecmaFeatures: { jsx: true },
          },
        },
        plugins: {
          internalization: {
            rules: {
              'candidate-strings': candidateStringsRule,
            },
          },
        },
        rules: {
          [RULE_ID]: ['warn', { allowedHashes }],
        },
      },
    ],
  });
}

function toWireCandidate(c: Candidate, repoRoot: string): WireCandidate {
  const rel = c.filePath.startsWith(repoRoot)
    ? c.filePath.slice(repoRoot.length).replace(/^[\\/]+/, '')
    : c.filePath;
  return {
    hash: c.hash,
    text: c.text,
    snippet: c.snippet,
    context: c.context,
    enclosingFunction: c.enclosingFunction,
    filePath: rel,
    line: c.line,
    column: c.column,
  };
}

/**
 * Run the candidate rule in detection mode and return what it found.
 * No network, no fixes. Cheap enough to call before prompting the user
 * about whether to proceed with classification.
 *
 * Honors `sourcePatterns` from .locin-cli.json so users can scope the
 * walk (default narrows to `src/**`). Without this, an unconfigured project
 * walks the whole repo and the candidate rule can OOM ESLint on large
 * codebases.
 */
export async function collectDeepCandidates(repoRoot: string): Promise<Candidate[]> {
  clearCollectedCandidates();

  const config = await readCliConfig(repoRoot);
  const { positives, negations } = partitionSourcePatterns(config.sourcePatterns);
  debugLog('deep-scan', 'lint patterns', {
    positives,
    negations,
    cap: getCandidateCap(),
  });

  const detectEslint = buildEslint(repoRoot, [], positives, negations);
  await detectEslint.lintFiles(positives);
  const collected = getCollectedCandidates();
  if (didCollectionHitCap()) {
    debugLog('deep-scan', 'candidate cap hit — stopped collecting early', {
      cap: getCandidateCap(),
      collected: collected.length,
    });
  }
  return collected;
}

export type ApplyDeepClassificationResult = Omit<DeepScanResult, 'candidatesFound'> & {
  candidatesFound: number;
};

/**
 * Given an already-collected candidate list and a confirmed projectId, run
 * the classifier and apply fixes for confirmed candidates. Pulled out from
 * runDeepScan so the offer flow can collect first, prompt, then act.
 */
export async function applyDeepClassification(
  repoRoot: string,
  candidates: Candidate[],
  projectId: number,
  options: ApplyOptions = {},
): Promise<ApplyDeepClassificationResult> {
  if (candidates.length === 0) {
    return {
      reason: 'no-candidates',
      candidatesFound: 0,
      candidatesClassified: 0,
      candidatesConfirmed: 0,
      fixesApplied: 0,
      errors: [],
    };
  }

  options.onProgress?.({
    stage: 'classify',
    message: `Classifying ${candidates.length} candidate(s)...`,
  });

  const wireCandidates = candidates.map((c) => toWireCandidate(c, repoRoot));

  let classifyResults: ClassifyResult[] = [];
  let classifyErrors: ClassifierError[] = [];

  try {
    if (options.client) {
      const apiResult = await classifyCandidates(options.client, projectId, wireCandidates);
      classifyResults = apiResult.results;
      classifyErrors = apiResult.errors;
    } else {
      const apiResult = await withAuthenticatedApiClient(
        {
          baseUrl: options.apiBaseUrl,
          token: options.apiToken,
          interactive: options.interactive,
        },
        (client) => classifyCandidates(client, projectId, wireCandidates),
      );
      classifyResults = apiResult.results;
      classifyErrors = apiResult.errors;
    }
  } catch (err) {
    if (err instanceof ClassifierApiError) {
      const reason: DeepScanReason =
        err.code === 'auth_required'
          ? 'auth-failed'
          : err.code === 'not_found'
            ? 'project-not-found'
            : 'classifier-failed';
      return {
        reason,
        candidatesFound: candidates.length,
        candidatesClassified: 0,
        candidatesConfirmed: 0,
        fixesApplied: 0,
        errors: [{ status: err.status, code: err.code, message: err.message }],
        message: err.message,
      };
    }
    const message = err instanceof Error ? err.message : String(err);
    return {
      reason: 'classifier-failed',
      candidatesFound: candidates.length,
      candidatesClassified: 0,
      candidatesConfirmed: 0,
      fixesApplied: 0,
      errors: [{ message, code: 'unknown' }],
      message,
    };
  }

  if (classifyResults.length === 0) {
    return {
      reason: 'classifier-failed',
      candidatesFound: candidates.length,
      candidatesClassified: 0,
      candidatesConfirmed: 0,
      fixesApplied: 0,
      errors: classifyErrors,
      message: classifyErrors[0]?.message ?? 'Classifier returned no results.',
    };
  }

  const confirmedHashes = classifyResults
    .filter((r) => r.isUserFacing && r.highConfidence)
    .map((r) => r.hash);

  if (confirmedHashes.length === 0) {
    return {
      reason: 'no-confirmed',
      candidatesFound: candidates.length,
      candidatesClassified: classifyResults.length,
      candidatesConfirmed: 0,
      fixesApplied: 0,
      errors: classifyErrors,
    };
  }

  options.onProgress?.({
    stage: 'fix',
    message: `Applying fixes to ${confirmedHashes.length} confirmed candidate(s)...`,
  });

  const config = await readCliConfig(repoRoot);
  const { positives, negations } = partitionSourcePatterns(config.sourcePatterns);
  const fixEslint = buildEslint(repoRoot, confirmedHashes, positives, negations);
  const fixResults = await fixEslint.lintFiles(positives);
  await ESLint.outputFixes(fixResults);

  let fixesApplied = 0;
  for (const result of fixResults) {
    for (const message of result.messages) {
      if (typeof message.message === 'string' && message.message.startsWith('candidate-string-fix:')) {
        fixesApplied++;
      }
    }
  }

  return {
    reason: 'fixed',
    candidatesFound: candidates.length,
    candidatesClassified: classifyResults.length,
    candidatesConfirmed: confirmedHashes.length,
    fixesApplied,
    errors: classifyErrors,
  };
}

type RunDeepScanOptions = ApplyOptions;

/**
 * Backwards-compatible single-call orchestrator. Reads projectId from config,
 * collects, classifies, fixes. The newer offerDeepScan flow uses
 * collectDeepCandidates + applyDeepClassification directly so it can prompt
 * between the two stages.
 */
export async function runDeepScan(
  repoRoot: string,
  options: RunDeepScanOptions = {},
): Promise<DeepScanResult> {
  const config = await readCliConfig(repoRoot);

  if (typeof config.projectId !== 'number' || !Number.isFinite(config.projectId)) {
    return {
      reason: 'project-missing',
      candidatesFound: 0,
      candidatesClassified: 0,
      candidatesConfirmed: 0,
      fixesApplied: 0,
      errors: [],
      message:
        'No projectId in .locin-cli.json. Run `locin projects` to link this repo to a project before using --deep.',
    };
  }

  const candidates = await collectDeepCandidates(repoRoot);
  return applyDeepClassification(repoRoot, candidates, config.projectId, {
    ...options,
    apiBaseUrl: options.apiBaseUrl ?? config.apiBaseUrl,
    apiToken: options.apiToken ?? config.token,
  });
}
