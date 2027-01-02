import * as path from 'node:path';
import { cancel, confirm, isCancel } from '@clack/prompts';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { detectI18next } from '../services/detect/i18next';
import { resolveJsonLocaleSource, jsonLocaleFramework, jsonSourceLanguage, checkReactIntlTargets } from '../services/detect/jsonLocales';
import { readCliConfig } from '../services/fs/config';
import { scanRawStringsWithEslint } from '../services/detect/rawStrings';
import { offerDeepScan, type OfferDeepScanOutcome } from '../services/detect/offerDeepScan';
import { type DeepScanResult } from '../services/detect/candidates';
import { extractI18nextResources } from '../services/i18next/parser';
import { legacySourceConflict } from '../services/i18next/sourceFiles';
import { ensureI18nextSupport, updateI18nConfig } from '../services/i18next/setup';
import { toErrorMessage } from '../utils/errors';
import { uploadCommand } from './upload';
import { translateCommand } from './translate';
import { exportCommand, requestedExportLanguages } from './export';
import { validateCommand } from './validate';
import { isJsonMode, logHuman, logError, CommandFailure } from '../cli/output';
import { EXIT_ERROR, EXIT_VALIDATION } from '../cli/exitCodes';
import { debugLog } from '../cli/debug';

function hasFlag(args: ParsedArgs, ...names: string[]) {
  return names.some((name) => Boolean(args[name]));
}

function onCancel(): never {
  cancel('Operation cancelled.');
  process.exit(0);
}

function hasCompleteI18nextSetup(detection: {
  hasI18nextDependency: boolean;
  hasReactI18nextDependency: boolean;
  foundInitFiles: string[];
}) {
  return (
    detection.hasI18nextDependency && detection.hasReactI18nextDependency && detection.foundInitFiles.length > 0
  );
}

export type StepResult = { ok: true; label: string } | { ok: false; label: string; error: string };

export async function flowCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const isTTY = process.stdin.isTTY && !isJsonMode();
  const fullPipeline = hasFlag(args, 'full', 'all');
  const steps: StepResult[] = [];

  // A step fails when it throws or when its command returns a CommandFailure.
  function step(label: string, fn: () => Promise<unknown>): Promise<void> {
    return fn().then(
      (result) => {
        if (result instanceof CommandFailure) {
          steps.push({ ok: false, label, error: result.error });
          logError(pc.red(`[${label}] failed: ${result.error}`));
        } else {
          steps.push({ ok: true, label });
        }
      },
      (err) => {
        const msg = toErrorMessage(err);
        steps.push({ ok: false, label, error: msg });
        logError(pc.red(`[${label}] failed: ${msg}`));
      },
    );
  }

  const detection = await detectI18next(repoRoot);
  const framework = jsonLocaleFramework(detection);
  const hasAnyI18nextSignal =
    detection.hasI18nextDependency || detection.hasReactI18nextDependency || detection.foundInitFiles.length > 0;

  if (!framework && !hasAnyI18nextSignal) {
    let shouldSetup = hasFlag(args, 'yes', 'y');

    if (!shouldSetup) {
      if (!isTTY) {
        const message = 'No i18next config found. Re-run with --yes to scan, bootstrap i18next support, and create locale files.';
        logHuman(pc.yellow(message));
        return new CommandFailure(EXIT_VALIDATION, message);
      }

      const confirmed = await confirm({
        message: 'No i18next config found. Scan app, add i18next support, and create translation file?',
        initialValue: true,
      });
      if (isCancel(confirmed)) onCancel();
      shouldSetup = Boolean(confirmed);
    }

    if (!shouldSetup) {
      logHuman(pc.dim('Setup skipped.'));
      return;
    }
  }

  let jsonSource: string | undefined;
  if (framework) {
    const config = await readCliConfig(repoRoot);
    const sourceLanguage = jsonSourceLanguage(args, config.sourceLanguage);
    try {
      jsonSource = await resolveJsonLocaleSource(repoRoot, detection.foundLocaleFiles, sourceLanguage, config.localeOutputPath, framework);
      if (framework === 'react-intl' && (fullPipeline || hasFlag(args, 'export'))) {
        await checkReactIntlTargets(repoRoot, jsonSource, requestedExportLanguages(args) ?? []);
      }
      logHuman(pc.green(`${framework}: using existing source locale ${jsonSource}; skipping i18next scan, setup and extraction.`));
      steps.push({ ok: true, label: 'detect locales' });
    } catch (error) {
      return new CommandFailure(EXIT_VALIDATION, toErrorMessage(error));
    }
  } else {
    let scanRemainingCount = 0;
    await step('scan', async () => {
      const scan = await scanRawStringsWithEslint(repoRoot, { fix: false });
      scanRemainingCount = scan.issueCount;
      logHuman(pc.bold(`Raw string scan complete: ${scan.issueCount} potential untranslated strings.`));
    });

    // ─── Deep scan offer (after Pass 1) ───────────────────────────────────────
    // Same UX as `analyze`: silently skipped for non-Pro / non-entitled users.
    // In TTY we prompt; in non-TTY the --deep flag is the gate.
    // Short-circuit: skip when no raw strings are left to find (flow doesn't
    // run --fix here, so this is just "Pass 1 found zero"). --deep overrides.
    const deepFlagSet = hasFlag(args, 'deep', 'deep-scan');
    if (scanRemainingCount === 0 && !deepFlagSet) {
      debugLog('deep-scan', 'skipped: remaining raw-string count is 0 and --deep not set');
    } else {
      const deepOutcome = await offerDeepScan(repoRoot, {
        flagSet: deepFlagSet,
        acceptCloudClassifier: hasFlag(args, 'accept-cloud-classifier'),
        interactive: isTTY,
        apiBaseUrl: typeof args['api-base-url'] === 'string' ? (args['api-base-url'] as string) : undefined,
        apiToken: typeof args.token === 'string' ? (args.token as string) : undefined,
        onLog: (m) => logHuman(m),
        onProgress: ({ message }) => logHuman(pc.dim(`  ${message}`)),
      });
      reportFlowDeepScanOutcome(deepOutcome);
    }

    await step('setup', async () => {
      const setup = await ensureI18nextSupport(repoRoot);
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

      const verification = await detectI18next(repoRoot);
      if (hasCompleteI18nextSetup(verification)) {
        logHuman(pc.green('i18next setup verified (dependencies + init file).'));
      } else {
        logHuman(pc.yellow('i18next setup still looks partial. Verify package.json deps and src/i18n.ts manually.'));
      }
    });

    await step('extract', async () => {
      // Same source language as `upload`, which only sends that language's files.
      const sourceArg = [args.source, args['source-language']].find((v) => typeof v === 'string' && v.trim());
      const config = await readCliConfig(repoRoot);
      const sourceLanguage = String(sourceArg ?? config.sourceLanguage).trim();
      const conflict = await legacySourceConflict(repoRoot, config.localeOutputPath, sourceLanguage);
      if (conflict) return new CommandFailure(EXIT_VALIDATION, conflict);
      const extraction = await extractI18nextResources({ repoRoot, sourceLanguage, useKeyMap: true });
      logHuman(pc.green(`Generated translation file: ${extraction.outputPath}`));
    });
  }

  const redetected = framework ? detection : await detectI18next(repoRoot);
  if (redetected.foundLocaleFiles.length > 0) {
    logHuman(pc.green(`Detected ${redetected.foundLocaleFiles.length} translation files ready for sync.`));
  }

  const shouldUpload = fullPipeline || hasFlag(args, 'upload');
  const wantsUpload = shouldUpload || (isTTY && await askConfirm('Upload extracted locale files to API now?'));

  if (wantsUpload) {
    await step('upload', () => uploadCommand(args, repoRoot));
  }

  // LocIn still has the previous source text, so translating it or exporting its translations would be stale.
  const uploadFailed = steps.some((s) => s.label === 'upload' && !s.ok);
  if (uploadFailed) logError(pc.yellow('Upload failed: translate and export are skipped.'));

  const shouldTranslate = fullPipeline || hasFlag(args, 'translate');
  const wantsTranslate = !uploadFailed && (shouldTranslate || (isTTY && wantsUpload && await askConfirm('Start translation now?')));

  if (wantsTranslate) {
    const translateArgs = { ...args };
    if (jsonSource) translateArgs.files = path.basename(jsonSource);
    if (fullPipeline && !hasFlag(args, 'wait', 'w')) {
      translateArgs.wait = true;
    }
    await step('translate', () => translateCommand(translateArgs, repoRoot));
  }

  const shouldExport = fullPipeline || hasFlag(args, 'export');
  const translateOk = steps.some((s) => s.label === 'translate' && s.ok);
  const wantsExport = !uploadFailed && (shouldExport || (isTTY && translateOk && await askConfirm('Export translated files back to project?')));

  if (wantsExport) {
    await step('export', async () => {
      const result = await exportCommand(args, repoRoot);
      if (result instanceof CommandFailure) return result;
      if (!framework) await updateI18nConfig(repoRoot);
      return result;
    });
  }

  // Run validation after export to catch broken translations before they ship
  const exportOk = steps.some((s) => s.label === 'export' && s.ok);
  const shouldValidate = fullPipeline || hasFlag(args, 'validate');
  const wantsValidate = shouldValidate || (isTTY && exportOk && await askConfirm('Validate translations before shipping?'));

  if (wantsValidate) {
    await step('validate', () => validateCommand(args, repoRoot));
  }

  printSummary(steps);

  return flowOutcome(steps);

  async function askConfirm(message: string): Promise<boolean> {
    if (!isTTY) return false;
    const answer = await confirm({ message, initialValue: true });
    if (isCancel(answer)) onCancel();
    return Boolean(answer);
  }
}

/**
 * The flow's result. Any failed step makes the flow fail: exit 3 when validation is the only
 * failed step (same as `locin validate`), exit 1 otherwise.
 */
export function flowOutcome(steps: StepResult[]) {
  const failed = steps.filter((s) => !s.ok);
  if (failed.length === 0) return { success: true, steps };
  const failedSteps = failed.map((s) => s.label);
  const code = failedSteps.every((label) => label === 'validate') ? EXIT_VALIDATION : EXIT_ERROR;
  return new CommandFailure(code, `Flow step(s) failed: ${failedSteps.join(', ')}`, { success: false, steps, failedSteps });
}

function reportFlowDeepScanOutcome(outcome: OfferDeepScanOutcome) {
  switch (outcome.kind) {
    case 'not-entitled':
    case 'no-candidates':
    case 'skipped-non-tty':
    case 'declined':
    case 'consent-declined':
    case 'consent-required':
      return;
    case 'project-missing':
      logError(pc.yellow(`Deep scan: ${outcome.message}`));
      return;
    case 'completed':
      logHuman(pc.bold('\nDeep scan (Pass 2)'));
      reportFlowDeepScanResult(outcome.result);
      return;
  }
}

function reportFlowDeepScanResult(result: DeepScanResult) {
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
      logError(pc.yellow(`  Classifier unavailable: ${detail}.`));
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

function printSummary(steps: StepResult[]) {
  if (steps.length === 0) return;
  logHuman('');
  logHuman(pc.bold('Pipeline summary:'));
  for (const s of steps) {
    if (s.ok) {
      logHuman(`  ${pc.green('✓')} ${s.label}`);
    } else {
      logHuman(`  ${pc.red('✗')} ${s.label} — ${s.error}`);
    }
  }
  const passed = steps.filter((s) => s.ok).length;
  const failed = steps.filter((s) => !s.ok).length;
  if (failed > 0) {
    logHuman(pc.yellow(`\n${passed}/${steps.length} steps passed, ${failed} failed.`));
  } else {
    logHuman(pc.green(`\nAll ${steps.length} steps completed successfully.`));
  }
}
