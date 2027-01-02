import * as path from 'node:path';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { detectI18next } from '../services/detect/i18next';
import { jsonLocaleFramework, readReactIntlMessages } from '../services/detect/jsonLocales';
import { scanRawStringsWithEslint } from '../services/detect/rawStrings';
import { type DeepScanResult } from '../services/detect/candidates';
import { offerDeepScan, type OfferDeepScanOutcome } from '../services/detect/offerDeepScan';
import { ensureI18nextSupport } from '../services/i18next/setup';
import { confirm, isCancel } from '@clack/prompts';
import { extractCommand } from './extract';
import { toErrorMessage } from '../utils/errors';
import { isJsonMode, logHuman, logError, CommandFailure } from '../cli/output';
import { EXIT_VALIDATION } from '../cli/exitCodes';
import { debugLog } from '../cli/debug';

function hasFlag(args: ParsedArgs, ...names: string[]) {
  return names.some((name) => Boolean(args[name]));
}

export async function analyzeCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const root = path.resolve(repoRoot);
  const shouldFix = hasFlag(args, 'fix', 'write');

  try {
    const i18next = await detectI18next(root);
    const hasSomeI18nSignals =
      i18next.hasI18nextDependency ||
      i18next.hasReactI18nextDependency ||
      i18next.foundInitFiles.length > 0 ||
      i18next.foundLocaleFiles.length > 0;

    logHuman(pc.bold('\nProject i18n signals'));
    logHuman(`- i18next dependency: ${i18next.hasI18nextDependency ? 'yes' : 'no'}`);
    logHuman(`- react-i18next dependency: ${i18next.hasReactI18nextDependency ? 'yes' : 'no'}`);
    logHuman(`- vue-i18n dependency: ${i18next.hasVueI18nDependency ? 'yes' : 'no'}`);
    logHuman(`- next-intl dependency: ${i18next.hasNextIntlDependency ? 'yes' : 'no'}`);
    logHuman(`- react-intl dependency: ${i18next.hasReactIntlDependency ? 'yes' : 'no'}`);
    logHuman(`- i18n init files: ${i18next.foundInitFiles.length}`);
    logHuman(`- locale files: ${i18next.foundLocaleFiles.length}`);

    const framework = jsonLocaleFramework(i18next);
    if (framework) {
      if (framework === 'react-intl') {
        try {
          for (const file of i18next.foundLocaleFiles) await readReactIntlMessages(root, file);
        } catch (error) {
          return new CommandFailure(EXIT_VALIDATION, toErrorMessage(error));
        }
      }
      for (const file of i18next.foundLocaleFiles) logHuman(`  - ${file}`);
      logHuman(`${framework}: existing JSON locales detected; i18next setup, raw string scanning and autofix are not supported for ${framework === 'vue-i18n' ? 'Vue' : framework}.`);
      if (i18next.foundLocaleFiles.length === 0) {
        logHuman(pc.yellow(`No supported ${framework} JSON locale files found.`));
      }
      return;
    }

    if (!hasSomeI18nSignals) {
      logHuman(
        pc.yellow('\nNo strong i18next setup signals found. You can still fix flagged strings and then run extract.'),
      );

      let shouldSetup = hasFlag(args, 'yes', 'y');
      if (!shouldSetup && process.stdin.isTTY && !isJsonMode()) {
        const confirmed = await confirm({
          message: 'No i18next setup found. Inject i18next config/dependencies now?',
          initialValue: true,
        });
        if (!isCancel(confirmed)) {
          shouldSetup = Boolean(confirmed);
        }
      }

      if (shouldSetup) {
        const setup = await ensureI18nextSupport(root);
        if (setup.packageJsonUpdated) {
          logHuman(pc.yellow('Updated package.json with i18next dependencies. Run npm install before runtime usage.'));
        }
        if (setup.createdFiles.length > 0) {
          logHuman(pc.green(`Created ${setup.createdFiles.length} i18n support files.`));
        }
        if (setup.skippedI18nFile) {
          logHuman(pc.dim(`Left existing ${setup.skippedI18nFile} untouched (no locin marker — treated as user-owned).`));
        }
        if (setup.tsconfigUpdated) {
          logHuman(pc.green('Enabled resolveJsonModule in tsconfig.json for locale imports.'));
        }
        if (setup.tsconfigError) {
          logHuman(pc.yellow(`Could not update tsconfig.json (${setup.tsconfigError}). Add "resolveJsonModule": true manually.`));
        }
        if (setup.entryFileUpdated) {
          logHuman(pc.green(`Wired i18n init into ${setup.entryFileUpdated}.`));
        }
        if (setup.entryFileMissing) {
          logHuman(
            pc.yellow(
              "Could not find an entry file (main.* / index.*) to import i18n. Add `import './i18n';` to your app entry manually, or translations will render as blanks.",
            ),
          );
        }
      }
    }

    const scan = await scanRawStringsWithEslint(root, { fix: shouldFix });

    logHuman(pc.bold('\nRaw string scan'));
    logHuman(`- files scanned: ${scan.filesScanned}`);
    if (shouldFix) {
      logHuman(`- potential untranslated strings (before fix): ${scan.initialIssueCount}`);
      logHuman(`- remaining after autofix: ${scan.issueCount}`);
      logHuman(`- files with findings (before/after): ${scan.initialFilesWithIssues}/${scan.finalFilesWithIssues}`);
      logHuman(`- fix mode: enabled (auto-fixed occurrences: ${scan.fixedCount})`);
    } else {
      logHuman(`- potential untranslated strings: ${scan.issueCount}`);
    }

    if (scan.issueCount > 0) {
      const verbose = hasFlag(args, 'verbose', 'v');
      if (verbose) {
        const preview = scan.issues.slice(0, 10);
        logHuman(pc.dim(`\nTop ${preview.length} findings:`));
        for (const issue of preview) {
          const rel = path.relative(root, issue.filePath);
          logHuman(`  - ${rel}:${issue.line}:${issue.column} ${issue.message}`);
        }
        if (scan.issues.length > preview.length) {
          logHuman(pc.dim(`  ... and ${scan.issues.length - preview.length} more`));
        }
      } else {
        logHuman(pc.dim('Use --verbose to view sample findings.'));
      }
    }

    if (shouldFix && scan.fixedCount > 0 && process.stdin.isTTY && !isJsonMode()) {
      try {
        const runExtract = await confirm({
          message: 'Auto-fix applied. Would you like to run extraction now? ',
        });
        if (!isCancel(runExtract) && runExtract) {
          logHuman(pc.dim('\nRunning extract...'));
          if (scan.keyMapPath) {
            await extractCommand({ map: true }, root);
          } else {
            await extractCommand({}, root);
          }
        }
      } catch (e) {}
    }

    // ─── Pass 2: deep scan offer ───────────────────────────────────────────
    // Always offered to entitled users after the main fixer step. The flag
    // toggles the prompt's default to Yes (and is the gate in non-TTY); the
    // helper silently skips users without entitlement or candidates.
    //
    // Short-circuit: if there are no remaining raw strings (either nothing
    // was ever found, OR --fix cleaned every potential one), skip the whole
    // section. --deep still forces the offer (Pass 2 catches non-JSX
    // positions Pass 1 misses, so a power user may want it even at count 0).
    const deepFlagSet = hasFlag(args, 'deep', 'deep-scan');
    if (scan.issueCount === 0 && !deepFlagSet) {
      debugLog('deep-scan', 'skipped: remaining raw-string count is 0 and --deep not set', {
        initialIssueCount: scan.initialIssueCount,
        issueCount: scan.issueCount,
        fixedCount: scan.fixedCount,
      });
      return;
    }

    const outcome = await offerDeepScan(root, {
      flagSet: deepFlagSet,
      acceptCloudClassifier: hasFlag(args, 'accept-cloud-classifier'),
      interactive: process.stdin.isTTY && !isJsonMode(),
      apiBaseUrl: typeof args['api-base-url'] === 'string' ? (args['api-base-url'] as string) : undefined,
      apiToken: typeof args.token === 'string' ? (args.token as string) : undefined,
      onLog: (m) => logHuman(m),
      onProgress: ({ message }) => logHuman(pc.dim(`  ${message}`)),
    });
    reportOfferOutcome(outcome);
  } catch (error) {
    logError(pc.red(`Analyze failed: ${toErrorMessage(error)}`));
  }
}

function reportOfferOutcome(outcome: OfferDeepScanOutcome) {
  switch (outcome.kind) {
    case 'not-entitled':
    case 'no-candidates':
    case 'skipped-non-tty':
    case 'declined':
    case 'consent-declined':
    case 'consent-required':
      // Silent — these are the boring "don't bother the user" cases. The
      // consent helper already emits a yellow hint when --deep was set.
      return;
    case 'project-missing':
      logError(pc.yellow(`Deep scan: ${outcome.message}`));
      return;
    case 'completed':
      logHuman(pc.bold('\nDeep scan (Pass 2)'));
      reportDeepScanResult(outcome.result);
      return;
  }
}

function reportDeepScanResult(result: DeepScanResult) {
  switch (result.reason) {
    case 'no-candidates':
      logHuman(pc.dim('  No additional candidates found beyond Pass 1.'));
      return;
    case 'project-missing':
      logError(pc.yellow(`  Skipped: ${result.message}`));
      return;
    case 'auth-failed':
      logError(pc.yellow(`  Skipped: authentication required (${result.message ?? 'unknown'}).`));
      return;
    case 'project-not-found':
      logError(pc.yellow(`  Skipped: project not found or you are not a member.`));
      return;
    case 'classifier-failed': {
      const detail = result.errors[0]?.message ?? 'unknown error';
      logError(pc.yellow(`  Classifier unavailable: ${detail}. Pass 1 results are unaffected.`));
      logHuman(pc.dim(`  Candidates collected: ${result.candidatesFound}`));
      return;
    }
    case 'no-confirmed':
      logHuman(`  Candidates collected: ${result.candidatesFound}`);
      logHuman(`  Classified: ${result.candidatesClassified}`);
      logHuman(pc.dim('  Server confirmed 0 user-facing strings — nothing to fix.'));
      return;
    case 'fixed':
      logHuman(`  Candidates collected: ${result.candidatesFound}`);
      logHuman(`  Classified: ${result.candidatesClassified}`);
      logHuman(`  Confirmed user-facing: ${result.candidatesConfirmed}`);
      logHuman(pc.green(`  Fixes applied: ${result.fixesApplied}`));
      if (result.errors.length > 0) {
        logHuman(pc.dim(`  (${result.errors.length} batch error(s) — see above)`));
      }
      return;
  }
}
