import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { BrowserType } from 'playwright';

/**
 * Playwright is not a dependency of the CLI (it would add ~10 MB for everyone and a
 * browser download). `locin check` loads it at run time, first from the project in
 * the current folder (so `npx locinai check` finds the project's copy), then from
 * next to the CLI itself.
 */
export const PLAYWRIGHT_INSTALL_HINT = 'npm install --save-dev playwright && npx playwright install chromium';
export const BROWSER_INSTALL_HINT = 'npx playwright install chromium';

const PACKAGES = ['playwright', 'playwright-core', '@playwright/test'];

export class PlaywrightMissingError extends Error {
  constructor(readonly hint: string, message: string) {
    super(message);
  }
}

export function loadChromium(cwd = process.cwd()): { chromium: BrowserType; from: string } {
  const requires = [createRequire(path.join(cwd, 'package.json')), createRequire(__filename)];
  for (const name of PACKAGES) {
    for (const req of requires) {
      let resolved: string;
      try {
        resolved = req.resolve(name);
      } catch {
        continue;
      }
      const mod = req(resolved) as { chromium?: BrowserType };
      if (mod?.chromium) return { chromium: mod.chromium, from: resolved };
    }
  }
  throw new PlaywrightMissingError(PLAYWRIGHT_INSTALL_HINT, 'Playwright is not installed.');
}

/** True for the error Playwright throws when the browser binary was never downloaded. */
export function isMissingBrowserError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /Executable doesn't exist|playwright install|browserType\.launch: .*not found/i.test(msg);
}
