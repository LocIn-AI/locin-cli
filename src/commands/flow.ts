import { cancel, confirm, isCancel } from '@clack/prompts';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { detectI18next } from '../services/detect/i18next';
import { scanRawStringsWithEslint } from '../services/detect/rawStrings';
import { extractI18nextResources } from '../services/i18next/parser';
import { ensureI18nextSupport } from '../services/i18next/setup';
import { toErrorMessage } from '../utils/errors';
import { uploadCommand } from './upload';
import { isJsonMode, logHuman, logError } from '../cli/output';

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

export async function flowCommand(args: ParsedArgs = {}, repoRoot = process.cwd()) {
  const isTTY = process.stdin.isTTY && !isJsonMode();

  try {
    const detection = await detectI18next(repoRoot);
    const hasAnyI18nextSignal =
      detection.hasI18nextDependency || detection.hasReactI18nextDependency || detection.foundInitFiles.length > 0;

    if (!hasAnyI18nextSignal) {
      let shouldSetup = hasFlag(args, 'yes', 'y');

      if (!shouldSetup) {
        if (!isTTY) {
          logHuman(
            pc.yellow('No i18next config found. Re-run with --yes to scan, bootstrap i18next support, and create locale files.'),
          );
          return;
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

    const scan = await scanRawStringsWithEslint(repoRoot, { fix: false });
    logHuman(pc.bold(`Raw string scan complete: ${scan.issueCount} potential untranslated strings.`));

    const setup = await ensureI18nextSupport(repoRoot);
    if (setup.packageJsonUpdated) {
      logHuman(pc.yellow('Updated package.json with i18next dependencies. Run npm install before runtime usage.'));
    }

    if (setup.createdFiles.length > 0) {
      logHuman(pc.green(`Created ${setup.createdFiles.length} i18n support files.`));
    }

    const verification = await detectI18next(repoRoot);
    if (hasCompleteI18nextSetup(verification)) {
      logHuman(pc.green('i18next setup verified (dependencies + init file).'));
    } else {
      logHuman(pc.yellow('i18next setup still looks partial. Please verify package.json deps and src/i18n.ts manually.'));
    }

    const extraction = await extractI18nextResources({ repoRoot });
    logHuman(pc.green(`Generated translation file: ${extraction.outputPath}`));

    const redetected = await detectI18next(repoRoot);
    if (redetected.foundLocaleFiles.length > 0) {
      logHuman(pc.green(`Detected ${redetected.foundLocaleFiles.length} translation files ready for sync.`));
    }

    if (redetected.foundLocaleFiles.length > 0) {
      let shouldUpload = hasFlag(args, 'upload');

      if (!shouldUpload && isTTY) {
        const answer = await confirm({
          message: 'Upload extracted locale files to API now?',
          initialValue: false,
        });
        if (isCancel(answer)) onCancel();
        shouldUpload = Boolean(answer);
      }

      if (shouldUpload) {
        await uploadCommand(args, repoRoot);
      }
    }
  } catch (error) {
    logError(pc.red(`Flow failed: ${toErrorMessage(error)}`));
    throw error;
  }
}
