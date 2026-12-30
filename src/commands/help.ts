import pc from 'picocolors';
import { logHuman, logError } from '../cli/output';

export async function helpCommand(errorMessage?: string) {
  if (errorMessage) {
    logError(pc.red(errorMessage));
  }

  logHuman(`
${pc.bold('locin')}
${pc.dim('Interactive i18n workflow for scanning, extracting, translating, and syncing files')}

Usage:
  locin <command> [options]
  locin                 ${pc.dim('(opens interactive command picker)')}

Commands:
  help           Show this help
  flow           Run i18n pipeline (detect/setup/extract, optional upload/translate/export)
  init           Create/update .locin-cli.json in repo root
  scan           List files in the repo
  analyze        Detect i18next and scan untranslated strings
  extract        Generate locale resource file from discovered i18n keys
  auth           Authenticate CLI (login/logout/status)
  project        Manage projects (list/create/delete/switch/info)
  upload         Upload files to API
  translate      Start translation batch for a project
  export         Export files from API and sync locale files
  validate       Validate translations (coverage, placeholders, HTML, length)
  agent          Translate with your own coding agent's model (prepare/submit), no credits
  pseudo         Write pseudo-locales (en-XA, ar-XB) from your source locale files, offline
  check          Visual localization QA of a running web app (needs Playwright)
  store          App Store / Google Play listings as fastlane metadata (pull/push)
  improve        Rewrite existing translations so they read better (by string key)
  style          Learn your writing style from samples into the tone profile (learn)
  documents      Translate whole documents: DOCX, Markdown, TXT, TeX, text PDF (translate/list/download)

Global Flags:
  --version, -V         Show CLI version
  --interactive, -i     Force interactive command picker
  --json                Output structured JSON to stdout (human text to stderr)
  --ci                  CI mode: implies --json, disables prompts, fails on missing args
  --token <token>       Auth token (JWT or API key starting with lk_)
  --api-base-url <url>  Override API base URL
  --scope <path>        Limit file-based operations to a subfolder (relative to project root)
  --debug               Print eligibility/auth/entitlement debug logs to stderr (also: LOCIN_DEBUG=1)

Authentication:
  --token <token>       Pass a JWT or API key directly
  LOCIN_API_KEY         Env var: API key (lk_...) for headless/CI auth
  LOCIN_API_BASE_URL    Env var: override API base URL

Project Selection (resolution: flag → config → env var → interactive):
  --project-id <id>     Target project ID
  LOCIN_PROJECT_ID      Env var: default project ID

Flow Command (full pipeline):
  locin flow --full --project-id 42 --languages en,fr --yes
  --full, --all         Run entire pipeline: scan → setup → extract → upload → translate → export → validate
  --upload              Include upload step (without --full)
  --translate           Include translate step (without --full)
  --export              Include export step (without --full)
  --validate            Include validate step (without --full)
  --yes, -y             Auto-confirm setup prompts
  --wait, -w            Wait for translation to complete (auto-enabled with --full)

Translate / Export Flags:
  --languages <codes>   Comma-separated target languages (e.g. en,fr,de)
  --locale <code>       Single-language alias for export (equivalent to --languages <code>)
  --files <names>       Comma-separated file names to scope operation
  LOCIN_LANGUAGES       Env var: default target languages

Completion:
  locin completion [shell]
  locin completion --shell <bash|zsh|fish> [--name <name>]
  locin completions --shell <bash|zsh|fish> [--name <name>]

Translate-specific:
  --wait, -w            Poll until translation job completes
  --timeout <seconds>   Max wait time (used with --wait, 0=unlimited)

Upload Flags:
  --source <lang>       Source language code (default: en)
  LOCIN_SOURCE_LANGUAGE Env var: default source language

Validate Flags:
  --min-coverage <n>    Minimum coverage % to pass (default: 100)
  --languages <codes>   Languages to validate (default: from config or auto-detect)

Agent Command (your agent translates, LocIn checks; no credits charged):
  locin agent prepare --languages de,fr [--files common] [--limit 100] [--all]
                        Prints strings to translate as JSON (masked placeholders, tone, glossary)
  locin agent submit <file.json | -> [--model <id>] [--agent <name>]
                        Sends { "translations": [{ stringId, language, text }] } (or a bare array)
                        from a file or stdin; exits 1 if any translation is rejected
  --all                 Also return strings that already have translations (prepare)
  --limit <n>           Items per prepare call (default 100, max 200)
  --session <id>        Session ID from prepare (default: "sessionId" in the input file)

Pseudo Command (offline, free):
  locin pseudo [--languages en-XA,ar-XB] [--rtl] [--out <dir>] [--expand 0.4] [--file <path>]
                        Accented, ~40% longer, [bracketed] copies of the source locale;
                        placeholders, ICU and HTML tags kept exactly. --rtl adds ar-XB (mirrored)

Check Command (visual QA; needs: npm i -D playwright && npx playwright install chromium):
  locin check --url <base> [--pages /,/pricing | --pages-file pages.txt]
              [--locales de,ja,ar,en-XA] [--locale-param query:lng|path-prefix|cookie:NAME|header|none]
              [--viewport 1280x800,390x844] [--auth-state storage.json] [--out locin-check]
              [--fail-on error|warning] [--source-locale en] [--omit-source-prefix] [--ignore <css,...>]
              [--ignore-text Brand,Words] [--wait-for <css>] [--wait <ms>] [--timeout <s>] [--no-highlights] [--no-scroll]
              [--gif] [--gif-width 800]
                        Screenshots every page × locale × viewport and flags clipped/overflowing
                        text, ellipsis truncation, off-screen elements, raw i18n keys, untranslated
                        text and RTL/lang problems. Writes report.json, report.md and shots/.
                        --gif adds gifs/<page>-<viewport>.gif: the locales as frames, findings boxed
                        Exits 1 when a finding is at or above --fail-on
Store Command (fastlane metadata):
  locin store pull [--platform ios|android] [--out fastlane]
                        Writes metadata/<locale>/*.txt (iOS) and metadata/android/<locale>/*.txt
                        (Android) for every market, ready for fastlane deliver / supply
  locin store push <fastlane-dir> [--platform ios|android] [--locale <code>]
                        Uploads the source-locale folder as the project's source listing
  --platform <p>        Only ios or only android (default: both)
  --out <path>          Folder to write into (pull, default: fastlane)
  --locale <code>       Source locale folder to push (default: the project's source, else en)

Improve Command (rewrites translations that already exist; the old text stays in the history):
  locin improve <key...> --lang <codes> [--instruction "..."] [--file <name>] [--wait]
                        Starts one job for every key x language. --wait polls it and prints
                        what changed. Free plan: 20 improvements a day
  --instruction <text>  What to change, e.g. "shorter, less formal" (max 500 characters)
  --file <name>         Only the key in this file, when the same key is in several files

Style Command (learn how you write):
  locin style learn <files...> [--apply]
                        Reads .txt/.md/.json files or a ChatGPT / Claude export (your own
                        messages only, read on this machine) and prints a tone-profile patch
  --apply               Merge the patch into the project's tone profile

Documents Command (DOCX, Markdown, TXT, plain TeX, text PDF; up to 5 MB):
  locin documents translate <file> --lang <codes> [--academic] [--wait] [--out <dir>]
                        Uploads and queues the document. With --wait or --out it waits and
                        saves <name>.<lang>.<ext> per language (a PDF comes back as Markdown)
  locin documents list  The 50 latest documents with their id and progress
  locin documents download <id> --lang <code> [--out <dir>]
  --academic            Formal language; citations, math and references are kept as they are

Other Flags:
  --reset               Used with init (reset existing config to defaults)
  --fix                 Used with analyze (autofix safe findings)
  --deep, --deep-scan   Used with analyze and flow (server-classified Pass 2 — non-JSX positions; Pro plan + projectId + auth)
  --accept-cloud-classifier
                        Grants and persists cloud-classifier consent for deep scan (also: LOCIN_ACCEPT_CLOUD_CLASSIFIER=1)
  --out <path>          Used with extract (custom output path)
  --name <name>         Used with project create
  --project <ref>       Used with project switch/info/delete
  --map                 Used with extract (force key-map usage)

Exit Codes:
  0  Success
  1  General error, failed translation job (translate --wait), failed flow step,
     rejected translations (agent submit), findings at or above --fail-on (check),
     store pull/push API error, failed improve job or document translation
  2  Authentication failure
  3  Validation failed (validate, or flow when validate is the only failed step)
     or missing required argument (also: check without Playwright/Chromium installed)

CI/CD Examples:
  # Translate specific languages
  LOCIN_API_KEY=lk_xxx locin translate --project-id 42 --languages en,fr --ci --wait

  # Full pipeline in one command
  LOCIN_API_KEY=lk_xxx locin flow --full --project-id 42 --languages en,fr --yes --ci

  # Validate before deploy (fails CI if translations are incomplete)
  locin validate --languages tr,de,fr --min-coverage 95 --ci

Notes:
  - Commands run against the nearest parent folder containing package.json.
  - In non-TTY environments, interactive prompts are automatically skipped.
  - Use --ci for scripted pipelines to get JSON output and strict validation.
  - The flow command with --full runs all steps; individual failures won't stop the pipeline.
`);
}
