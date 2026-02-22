import * as path from 'node:path';
import pc from 'picocolors';
import type { ParsedArgs } from '../cli/types';
import { detectI18next } from '../services/detect/i18next';
import { scanRawStringsWithEslint } from '../services/detect/rawStrings';
import { ensureI18nextSupport } from '../services/i18next/setup';
import { confirm, isCancel } from '@clack/prompts';
import { extractCommand } from './extract';
import { toErrorMessage } from '../utils/errors';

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

    // eslint-disable-next-line no-console
    console.log(pc.bold('\nProject i18n signals'));
    // eslint-disable-next-line no-console
    console.log(`- i18next dependency: ${i18next.hasI18nextDependency ? 'yes' : 'no'}`);
    // eslint-disable-next-line no-console
    console.log(`- react-i18next dependency: ${i18next.hasReactI18nextDependency ? 'yes' : 'no'}`);
    // eslint-disable-next-line no-console
    console.log(`- i18n init files: ${i18next.foundInitFiles.length}`);
    // eslint-disable-next-line no-console
    console.log(`- locale files: ${i18next.foundLocaleFiles.length}`);

    const scan = await scanRawStringsWithEslint(root, { fix: shouldFix });

    // eslint-disable-next-line no-console
    console.log(pc.bold('\nRaw string scan'));
    // eslint-disable-next-line no-console
    console.log(`- files scanned: ${scan.filesScanned}`);
    // eslint-disable-next-line no-console
    console.log(`- potential untranslated strings: ${scan.issueCount}`);

    if (shouldFix) {
      // eslint-disable-next-line no-console
      console.log(`- fix mode: enabled (auto-fixed occurrences: ${scan.fixedCount})`);
    }

    if (!hasSomeI18nSignals) {
      // eslint-disable-next-line no-console
      console.log(
        pc.yellow('\nNo strong i18next setup signals found. You can still fix flagged strings and then run extract.'),
      );

      let shouldSetup = hasFlag(args, 'yes', 'y');
      if (!shouldSetup && process.stdin.isTTY) {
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
          // eslint-disable-next-line no-console
          console.log(pc.yellow('Updated package.json with i18next dependencies. Run npm install before runtime usage.'));
        }
        if (setup.createdFiles.length > 0) {
          // eslint-disable-next-line no-console
          console.log(pc.green(`Created ${setup.createdFiles.length} i18n support files.`));
        }
      }
    }

    if (scan.issueCount > 0) {
      const verbose = hasFlag(args, 'verbose', 'v');
      if (verbose) {
        const preview = scan.issues.slice(0, 10);
        // eslint-disable-next-line no-console
        console.log(pc.dim(`\nTop ${preview.length} findings:`));
        for (const issue of preview) {
          const rel = path.relative(root, issue.filePath);
          // eslint-disable-next-line no-console
          console.log(`  - ${rel}:${issue.line}:${issue.column} ${issue.message}`);
        }
        if (scan.issues.length > preview.length) {
          // eslint-disable-next-line no-console
          console.log(pc.dim(`  ... and ${scan.issues.length - preview.length} more`));
        }
      } else {
        // eslint-disable-next-line no-console
        console.log(pc.dim('Use --verbose to view sample findings.'));
      }
    }

    if (shouldFix && scan.fixedCount > 0) {
      try {
        if (!process.stdin.isTTY) {
          return;
        }
        const runExtract = await confirm({
          message: 'Auto-fix applied. Would you like to run extraction now? ',
        });
        if (!isCancel(runExtract) && runExtract) {
          console.log(pc.dim('\nRunning extract...'));
          if (scan.keyMapPath) {
            await extractCommand({ map: true }, root);
          } else {
            await extractCommand({}, root);
          }
        }
      } catch (e) {}
    }
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error(pc.red(`Analyze failed: ${toErrorMessage(error)}`));
  }
}
