# locin

The button says “Save changes” in English. In German it says “Änderungen speich”.

`locin check` opens your app in Chromium, switches languages and marks problems in screenshots. It runs locally without a LocIn account. The CLI can also extract i18next keys and sync translations with [LocIn](https://locin.dev).

![The sample app in English, German and Arabic. The German button clips its label and the shipping heading shows a raw key.](https://raw.githubusercontent.com/LocIn-AI/locin-cli/main/examples/check.gif)

## Try the broken page

Open [two buttons in German](https://locin.dev/check-demo/?lng=de). Switch to French. A different button loses its last letters. Choose **Auto** to let both labels fit.

To see the same problem in a report, use an empty folder and Node.js 20 or later. The first command downloads Chromium once. npm may ask to install the packages.

```sh
npx playwright@1.66.0 install chromium --only-shell
npx -p playwright@1.66.0 -p locinai locinai check --url https://locin.dev/check-demo/ --locales fr,de --viewport 390x440
```

**Exit 1 is expected.** Open `locin-check/report.md` and `locin-check/shots/highlights/`. Look for `#sign-out` in French and `#retry` in German. Now try the flexible version. It should pass.

```sh
npx -p playwright@1.66.0 -p locinai locinai check --url "https://locin.dev/check-demo/?width=auto" --locales fr,de --viewport 390x440 --out fixed-check
```

[How we tested 94 labels](https://locin.dev/blog/french-german-button-width) · [Run it on your app](#check) · [Check pull requests](examples/github-action-check.yml)

### Run the local sample

From a clone of this repo, start the [sample app](test/fixtures/check-app) with Node.js 20 or later.

```bash
node test/fixtures/check-app/serve.mjs 4392
```

In a second terminal at the repo root, build and run the CLI.

```bash
npm ci
npx playwright install chromium
npm run build
node dist/index.js check --url http://127.0.0.1:4392 --locales de,ar --viewport 390x540 --gif --out demo-check
```

The page is broken on purpose. Expect a failed check. Open `demo-check/report.md` and look for the clipped German button, the raw `checkout.shipping_title` key and the missing Arabic text direction. Use a fresh output folder if you want to keep an earlier report.

## Check translated labels in Cursor or Claude Code

Choose the workflow that matches your task. These skills need no LocIn account.

| Skill | When to use it |
| --- | --- |
| [locin-clipping](skills/locin-clipping/SKILL.md) | Find clipped labels in a running app and inspect the screenshots. |
| [locin-i18n-testing](skills/locin-i18n-testing/SKILL.md) | Test i18next JSON for missing keys, blanks and changed placeholders. |
| [locin-localization-audit](skills/locin-localization-audit/SKILL.md) | Find hardcoded strings in source code, including error paths. |
| [locin-pseudo-localization](skills/locin-pseudo-localization/SKILL.md) | Try longer text and right-to-left layouts before translations arrive. |
| [locin-translation-qa](skills/locin-translation-qa/SKILL.md) | Review meaning, terms and numbers against the source copy. |
| [locin-playwright-i18n](skills/locin-playwright-i18n/SKILL.md) | Turn a confirmed layout problem into a Playwright test. |

**Install one skill.** Review it first. Run this in your project with Git and Node.js 22.20 or later. Replace `locin-clipping` with a name from the table. To target one editor, keep only its name after `--agent`.

```sh
npx skills@1.12.2 add "LocIn-AI/locin-cli#6206bcf73e243cbbc9750ba85029d8cfe1467b86" --project --skill locin-clipping --agent cursor claude-code --copy
```

**Sync from npm.** Starting with `locinai@1.6.2`, the package includes all six skills. The package has no automatic skill installer. Run the second command only if you want to sync project skills. It can also pick up skills from other dependencies. Review your dependencies first, especially in non-interactive shells.

```sh
npm install --save-dev locinai
npx skills@1.12.2 sync --agent cursor claude-code
```

Both methods use project paths under `.agents/skills/` and `.claude/skills/` and update `skills-lock.json`. Sync can also update `.gitignore`. The first visual check may download Chromium. Use sample data because screenshots can include private text.

With the [local sample](#run-the-local-sample) running, open a new chat and try this prompt.

```text
/locin-clipping Check http://127.0.0.1:4392/ in German and Arabic against English at 390x540. Switch languages with ?lng=de. Show me the clipped label and its screenshot. Leave the code unchanged.
```

Look for `text-clipped` on the German `button.save`. For your app, change the URL, languages and how the app switches languages.

### Install all six as an editor plugin

**Claude Code.** This installs all six skills for your user and adds the [LocIn marketplace](.claude-plugin/marketplace.json) from this repository. Skip this step if you already copied the skills into your project.

```sh
claude plugin install locin --marketplace LocIn-AI/locin-cli
```

In a new session, try the same prompt with `/locin:locin-clipping`. Run `claude plugin details locin@locin-ai` to see what was installed. To remove the plugin, run `claude plugin uninstall locin@locin-ai`. Remove its marketplace with `claude plugin marketplace remove locin-ai`.

**Cursor.** For one project, use the skill command above. To share all six with a team, [import a plugin from GitHub](https://docs.grok.com/build/agents-window/plugins) in **Dashboard → Plugins & MCPs**. Use `https://github.com/LocIn-AI/locin-cli` and review **LocIn local checks**. The [manifest](.cursor-plugin/plugin.json) uses the same `skills/` directory.

Both plugins provide instructions only. They add no hooks or MCP servers. Some checks run the CLI or download Chromium when invoked. Review the commands before running them.

## Check translation files in pull requests

[Broken translations](https://github.com/LocIn-AI/broken-translations) is a GitHub Action that finds wrong placeholders, unclosed tags and missing keys in your JSON files. It needs no setup and doesn't open your app. Try it inside your repo with `npx github:LocIn-AI/broken-translations`.

## Help improve the checker

- **Have a test case?** [Five domains triggered 15 false alarms](https://locin.dev/blog/translate-poland). Share a made-up string that could be a domain or a translation key in [#19](https://github.com/LocIn-AI/locin-cli/issues/19).
- **Use different language paths?** [#23](https://github.com/LocIn-AI/locin-cli/pull/23) tests `/pricing` in English and `/de/pricing` in German. Share a route it should also cover in [#20](https://github.com/LocIn-AI/locin-cli/issues/20).

If this caught a bug before release, [star the repo](https://github.com/LocIn-AI/locin-cli).

## Requirements

- Node.js >= 20

## Installation

Install globally from npm:

```bash
npm install -g locinai
```

This installs two equivalent commands on your `PATH` — use whichever you prefer:

```bash
locin     # short form
locinai   # same command
```

Run with no arguments to open the interactive command picker:

```bash
locin
```

## Authentication

### Interactive (local development)

`locin auth login` runs an OAuth-style device flow: it opens a browser to a verification URL and polls until you approve access. Tokens are cached at `~/.locin/auth.json` and refreshed automatically.

```bash
locin auth login
locin auth status
locin auth logout
```

### Headless / CI

Provide an API key (starting with `lk_`) via environment variable, or pass a token directly:

```bash
export LOCIN_API_KEY=lk_xxx
# or
locin <command> --token <jwt-or-lk_key>
```

## Commands

| Command | Description |
| --- | --- |
| `help` | Show help. |
| `flow` | Run the i18n pipeline (detect/setup/extract, optional upload/translate/export/validate). |
| `init` | Create or update `.locin-cli.json` in the repo root. |
| `scan` | List files in the repo. |
| `analyze` | Detect i18next and scan for untranslated strings. |
| `extract` | Generate a locale resource file from discovered i18n keys. |
| `auth` | Authenticate the CLI (login/logout/status). |
| `project` | Manage projects (list/create/delete/switch/info). |
| `upload` | Upload files to the API. |
| `translate` | Start a translation batch for a project. |
| `export` | Export files from the API and sync locale files. |
| `validate` | Validate translations: coverage, placeholders, HTML, length. |
| `agent` | Let your own coding agent translate (prepare/submit); no credits charged. |
| `pseudo` | Write pseudo-locales (`en-XA`, `ar-XB`) from your source locale files. Offline, free. |
| `check` | Visual localization QA of a running web app: screenshots and layout/text checks per locale. |
| `store` | Pull App Store / Google Play listings as fastlane metadata, or push the source listing (pull/push). |
| `improve` | Rewrite existing translations so they read better, by string key. |
| `style` | Learn your writing style from samples into the tone profile (learn). |
| `documents` | Translate whole documents: DOCX, Markdown, TXT, TeX, text PDF (translate/list/download). |
| `completion` | Generate shell completion. |

### `flow`

Runs the i18n pipeline. If `upload` fails, `translate` and `export` are skipped, because LocIn still has the previous source text. Other step failures do not stop the pipeline, but any failed step makes `flow` exit non-zero (see [Exit codes](#exit-codes)).

- `--full`, `--all` — run the entire pipeline: scan → setup → extract → upload → translate → export → validate.

### `init`

Creates or updates `.locin-cli.json` in the repo root.

- `--reset` — reset configuration to defaults.

### `analyze`

Detects i18next and scans for untranslated strings. For vue-i18n, next-intl and react-intl, reports detected JSON locale files without modifying the application.

- `--fix` — autofix safe findings.
- `--deep`, `--deep-scan` — run a server-classified Pass 2 (requires Pro plan + `projectId` + auth).
- `--accept-cloud-classifier` — grant and persist cloud-classifier consent.


#### Existing vue-i18n, next-intl and react-intl JSON projects

A project declaring `vue-i18n`, `next-intl` or `react-intl` in its dependencies or devDependencies (without i18next or react-i18next) can use existing JSON message files named by language, such as `locales/en.json`, `messages/en.json` or `src/i18n/en.json`. For Vue and next-intl, flat keys and nested JSON objects are sent unchanged. For React Intl, only flat message ID-to-string JSON maps are supported. Use `locin analyze` to list the detected files; `locin flow` skips i18next scanning, setup and extraction and operates on the existing locales.

The default source language is `en`; pass `--source <lang>` to upload, export, validate or flow to select a different source, or set `sourceLanguage` in `.locin-cli.json`. Only upload persists a source override in the configuration. If several source files match, select one by setting `localeOutputPath` to its path in that config. Upload sends only that source JSON. Export maps the source resource returned by the API to sibling files like `de.json` and `fr.json`, and validation reads the same layout. For mixed projects containing i18next or react-i18next, the existing i18next behavior takes precedence. Among the JSON adapters, vue-i18n takes precedence over next-intl, then react-intl.

These adapters support one JSON file per language in the selected locale directory, including the common `messages/en.json` layout. For React Intl (FormatJS), use static JSON maps of message IDs to strings (not extractor-generated message descriptor objects or compiled message ASTs). Malformed or unsupported React Intl files are rejected; export checks returned message maps and existing destination files before overwriting them. The adapters do not generate framework configuration, extract or rewrite application strings, validate all Vue or ICU message syntax, or support YAML or inline SFC messages.

### `extract`

Generates a locale resource file from discovered i18n keys.

- `--out <path>` — output path.
- `--map` — force key-map usage.

### `project`

Manage projects (list/create/delete/switch/info).

- `--name <name>` — name for `create`.
- `--project <ref>` — project reference for `switch`/`info`/`delete`.

### `upload`

Uploads the source-language locale files to the API.

- `--source <lang>` — source language (default `sourceLanguage` in `.locin-cli.json`, then `en`).

Files in other languages and pseudo-locales are skipped and listed (`skippedFiles` with `--json`), because an upload replaces the source text of matching keys. The language is read from the path: `locales/en/common.json`, `locales/en.json`, `common.en.json`. Files that name no language count as source namespaces when no path names the source language, or when they sit next to its folder (`locales/nav.json` beside `locales/en/`). Add a language LocIn does not support, such as `fil`, to `targetLanguages` to have it recognized in every layout. If the source is unclear, nothing is sent and the command exits `3` and says what to change.

If the source language is not English, older versions of `flow` may have written its text to `locales/en/`. `flow`, `extract` and `upload` exit non-zero without changing locale text or sending anything when that folder has keys the source folder lacks. Move the text to the source folder, or, if it is an English translation, add the missing keys to the source folder.

### `translate`

Starts a translation batch for a project.

- `--languages <codes>` — target language codes.
- `--files <names>` — files to translate.
- `--wait`, `-w` — poll until the job completes.
- `--timeout <seconds>` — poll timeout (`0` = unlimited).

### `export`

Exports files from the API and syncs locale files.

- `--languages <codes>` — language codes.
- `--locale <code>` — single-language alias.
- `--files <names>` — files to export.

### `validate`

Validates translations for coverage, placeholders, HTML, and length.

- `--min-coverage <n>` — minimum coverage percent (default `100`).
- `--languages <codes>` — language codes.

Exits with code `3` when a check fails.

[Why does the French button say `sign_out`?](examples/xcstrings) Compile a sample Xcode catalog and see how a translation can lose a name at 100% key coverage.

### `agent`

Lets the coding agent you already use (Claude Code, Cursor, ...) translate with its own model. LocIn gives it the strings, the tone, the glossary and the placeholders masked as `⟦0⟧`, `⟦1⟧`..., then checks what comes back (placeholders, ICU plurals, untranslated text, length, glossary) and stores what passes. No translation credits are charged.

```bash
# 1. Get up to 100 strings that are missing German or French, as JSON on stdout
locin agent prepare --languages de,fr > batch.json

# 2. The agent translates each item's maskedText into each of its languages and writes:
#    { "sessionId": "<from batch.json>", "translations": [{ "stringId": 12, "language": "de", "text": "..." }] }

# 3. Send them back (a file, or - for stdin)
locin agent submit out.json --model claude-opus-4-5 --agent claude-code
```

`agent prepare`:

- `--languages <codes>` — target languages (or `LOCIN_LANGUAGES`).
- `--files <names>` — only these files.
- `--limit <n>` — items per call (default `100`, max `200`). The output's `remaining` says how many are left; run `prepare` again until it is `0`.
- `--all` — also return strings that already have a translation.

`agent submit <file.json | ->`:

- Reads `{ "translations": [...] }` (with an optional `sessionId`) or a bare array of `{ stringId, language, text }`. `text` may keep the `⟦n⟧` tokens or have the real placeholders back.
- `--model <id>`, `--agent <name>` — the model and client that translated, stored with the job.
- `--session <id>` — the `sessionId` from `prepare`, if it is not in the file.
- Sends at most 200 translations per request. Prints what was stored and every rejected item with the reason, and exits `1` if anything was rejected, so the agent can fix those and submit them again.

Both use the project from `--project-id`, `.locin-cli.json` or `LOCIN_PROJECT_ID`, and work with `--json`/`--ci` (one JSON result on stdout). `prepare` needs an API key with the `projects:read` scope, `submit` needs `translate`.

### `pseudo`

[Moving from Lingo.dev CLI v0?](examples/lingo-pseudo) Keep the file check and try a longer checkout label without changing your translations.

Writes pseudo-locales from the source locale files the CLI already uses (`localeOutputPath` in `.locin-cli.json`, default `locales/en/translation.json`). No API call, no account, works offline.

```bash
locin pseudo              # locales/en-XA/translation.json
locin pseudo --rtl        # also locales/ar-XB/translation.json
```

```text
en:     "Hello {{name}}, you have <b>{count}</b> items"
en-XA:  "[Ĥéļļö {{name}}, ýöû ĥåṽé <b>{count}</b> îţéɱš ~~~~~~ ~~]"
ar-XB:  the same text wrapped in right-to-left overrides, so it renders mirrored
```

- `en-XA` (accent): accented letters, about 40% longer, wrapped in `[ ]`. Text that stays plain English on screen was never externalized; a cut-off `]` shows truncation; `] [` in the middle of a sentence shows concatenated strings.
- `ar-XB` (rtl): each run of text is wrapped in a right-to-left override (`U+202E`), so Latin text renders mirrored, the way a right-to-left language would. Use it with `dir="rtl"` to test a mirrored layout without an Arabic translation.
- Placeholders are kept exactly, found with the same rules the LocIn backend uses for agent translation: i18next `{{name}}`, ICU `{count}` and `{d, date, short}`, printf `%s %1$s`, Ruby `%{name}`, Laravel `:name`, HTML tags. ICU `plural`/`select` structure stays intact; only the text inside the branches changes. HTML entities and `$t(...)` nesting are kept too.
- Running it again gives the same files (already pseudo-localized strings are left as they are).

Flags:

- `--languages <codes>` — pseudo-locale codes (default `en-XA`). Codes ending in `-XB` (or right-to-left languages) get the rtl variant.
- `--rtl` — add `ar-XB`.
- `--out <dir>` — write under this folder instead of next to the source locale.
- `--expand <n>` — growth as a fraction (default `0.4`).
- `--file <path>` — source file, if not the configured one. Every `.json` file in its folder is used (one per namespace), or just the file for an `en.json` layout.

Your app must accept the codes as locales (for i18next, add them to `supportedLngs` in development/CI). Then run `locin check --locales en-XA,ar-XB`.

### `check`

Opens your running web app in Chromium for every page × locale × viewport, takes a full-page screenshot, and checks what a text-level check can't see:

| Check | Severity | What it flags |
| --- | --- | --- |
| `text-clipped` | error | Text wider or taller than an `overflow: hidden`/`clip` box (a fixed-width button that cuts "Änderungen speichern"). |
| `text-overflow` | error | Text spilling out of its box (`overflow: visible`, e.g. a fixed-width button). |
| `text-truncated` | warning | `text-overflow: ellipsis` or `line-clamp` that actually hides text. |
| `viewport-overflow` | error | Elements sticking out of the viewport horizontally (or a page that scrolls sideways). |
| `raw-key` | error | i18n keys and placeholders on screen: `checkout.shipping_title`, `{{var}}`, `%s`, `%{name}`, `⟦0⟧`, `{count, plural, ...}`, `[missing ...]`, `$t(...)`. |
| `untranslated` | warning | Visible text identical to the source-locale render of the same page (short tokens, numbers, URLs and `--ignore-text` words are skipped). In `en-XA`/`ar-XB` it means the text was never externalized. |
| `rtl-dir` | error | A right-to-left locale whose page is not `dir="rtl"` (or the reverse). |
| `lang-mismatch` | warning | `<html lang>` missing or not matching the locale. |
| `page-load` | error | The page did not load (HTTP 4xx/5xx, timeout). |

```bash
npm install --save-dev playwright && npx playwright install chromium   # once

locin check --url http://localhost:3000 --pages /,/pricing --locales de,ja,ar,en-XA
```

Output, in `locin-check/` by default:

- `report.json` — every finding with `page`, `locale`, `viewport`, `url`, `selector`, `text`, `rect`, `severity`, `message`, `screenshot` and `highlight` paths, plus a summary and the list of renders.
- `report.md` — a summary table per locale and one line per finding, ready to paste as a PR comment.
- `shots/<page>.<locale>.<viewport>.png` — full-page screenshots; `shots/highlights/<id>.png` — the area around each finding with a red box.
- With `--gif`: `gifs/<page>-<viewport>.gif` — one flipbook per page and viewport (see below).

Exits `1` when a finding is at or above `--fail-on` (default `error`), `0` otherwise, and `3` for a bad argument or when Playwright/Chromium is missing (the message prints the install command).

Flags:

- `--url <base>` — required. The running app, e.g. `http://localhost:3000`.
- `--pages /,/pricing` and/or `--pages-file pages.txt` — paths to visit (one per line, `#` comments). Default `/`.
- `--locales de,ja,ar,en-XA` — default: `sourceLanguage` + `targetLanguages` from `.locin-cli.json`. The source locale is always rendered first, as the baseline for `untranslated`.
- `--source-locale <code>` — default `sourceLanguage` from the config, or `en`.
- `--locale-param` — how the app picks a locale: `query:lng` (default, `?lng=de`), `path-prefix` (`/de/pricing`), `cookie:NAME` (e.g. `cookie:NEXT_LOCALE`), `header` (`Accept-Language`), or `none`. The browser locale is set to the locale in every mode.
- `--omit-source-prefix` — with `--locale-param path-prefix`, leave the source locale unprefixed and prefix all other locales (off by default). For example, `locin check --url http://localhost:3000 --pages /pricing --source-locale en --locales en,de,ja --locale-param path-prefix --omit-source-prefix` checks `/pricing`, `/de/pricing`, and `/ja/pricing`.
- `--viewport 1280x800,390x844` — default `1280x800`.
- `--auth-state storage.json` — a Playwright storage state (cookies, localStorage) for pages behind a login.
- `--out <dir>` — default `locin-check`. Earlier reports and shots there are replaced.
- `--fail-on error|warning` — default `error`.
- `--ignore <css,...>` — skip elements matching these selectors. Elements with `data-locin-ignore`, `translate="no"`, `.notranslate` or inside `code`/`pre`/`kbd`/`samp` are exempt from the text checks (layout checks still apply, except for `--ignore`/`data-locin-ignore`).
- `--ignore-text Brand,Words` — words that stay the same in every language (brand and product names).
- `--wait-for <css>` — wait for this selector after load (e.g. `body[data-ready]`); `--wait <ms>` — extra settle time; `--timeout <s>` — per page (default `30`).
- `--no-scroll` — do not scroll through the page before checking (by default it scrolls to the bottom and back, so lazy and on-scroll content renders).
- `--no-highlights` — skip the cropped highlight images.
- `--gif` — also write a GIF flipbook per page × viewport. Off by default. `--gif-width <px>` — frame width, default `800` (`160`–`2000`; implies `--gif`).

With `--json`/`--ci` the final JSON result holds `passed`, the summary, the report paths and every finding (and `gifs`, the GIF paths, with `--gif`).

#### GIF flipbooks (`--gif`)

One animated GIF per page × viewport that cycles through the locales (source first, e.g. `en → de → ja → ar → en-XA`), every finding boxed in red and the locale code in a keycap label in the bottom-left corner. One GIF shows the problem in a PR comment, a Slack message or a post.

```bash
locin check --url http://localhost:3000 --pages /,/pricing --locales de,ja,ar,en-XA --gif
```

- Frames are the top of the page at viewport height (`1280x800` → `800x500`), the same window in every locale so they line up. When findings sit lower on the page and the top shows fewer of them, the window moves down to show the most boxes (`cropTop` in `report.json`).
- Width is `--gif-width` (default `800`) and never more than the viewport, so a `390x844` phone GIF stays `390x844`. A GIF over 3 MB is re-encoded narrower, down to 320 px.
- At most 8 frames: the source locale, then the locales with the most findings on that page. Left-out locales are listed as `omittedLocales`.
- 1.2 s per frame, loops forever, up to 256 colors per frame (the red and the label colors are kept exact).
- `report.json` lists each GIF under `gifs` (`file`, `locales`, `width`, `height`, `bytes`, `boxes`, `boxesOutsideFrame`); `report.md` shows the GIFs of pages with findings as images, linked relative to `locin-check/`, above the finding list.
- Encoded with [gifenc](https://github.com/mattdesl/gifenc) (MIT). Screenshots are decoded in-process; there is no native dependency.

#### Limits

- Web apps only, and the app must be running (locally or a preview URL). It does not build or start it.
- The checks are heuristics. A design that truncates on purpose shows up as `text-truncated` (a warning for that reason); a page that teaches i18n may show `{{placeholders}}` on purpose. Mark those with `data-locin-ignore` or `--ignore`.
- `untranslated` compares rendered text with the source render of the same page, so it needs the source locale to render and works best when both renders show the same content (no random or time-based copy).
- Content that only appears on hover, in closed menus or dialogs, or after a user action is not checked. Scroll-driven animations are checked in the state they have after the scroll pass.
- One browser engine (Chromium). Font fallback and line breaking can differ in Safari and Firefox.

### GitHub Action

[`examples/github-action-check.yml`](examples/github-action-check.yml) builds and starts the app, runs `npx locinai check`, uploads `locin-check/` as an artifact, and posts one PR comment with `report.md` that it updates on every push (it finds its comment by the `<!-- locin-check-report -->` marker). The job fails after the comment and the artifact are in place. Pull requests from forks get a read-only token, so the comment step needs `pull_request_target` or a separate workflow there.
### `store`

Moves the project's store listings (set up in the app's **Store** tab) in and out of a [fastlane](https://fastlane.tools) `metadata` folder.

```bash
# Write every market's listing for fastlane deliver (iOS) and supply (Android)
locin store pull                      # into ./fastlane
locin store pull --platform ios --out ios/fastlane
fastlane deliver --skip_binary_upload --skip_screenshots

# Upload the source listing you already keep in fastlane
locin store push fastlane
```

`store pull [--platform ios|android] [--out fastlane]` writes:

```
fastlane/metadata/<apple-locale>/name.txt, subtitle.txt, promotional_text.txt,
                                 description.txt, keywords.txt, release_notes.txt
fastlane/metadata/android/<play-locale>/title.txt, short_description.txt, full_description.txt
```

Locale folders use the store codes (`de-DE`, `ja`, `ar-SA` for the App Store; `de-DE`, `ja-JP`, `ar` for Google Play). Fields with no text get no file, so fastlane leaves what is live alone. Files are overwritten; other files in the folder (screenshots, `review_information/`) are kept. Without `--platform`, both platforms are written.

`store push <fastlane-dir> [--platform ios|android] [--locale <code>]`:

- Takes the fastlane folder, its `metadata` folder, or the app folder that contains `fastlane/`.
- Uploads one folder per platform: the source locale only. That is `--locale`, else the project's current source listing, else `en` (it matches `en-US`, then any `en-*`). Other locales are not uploaded; make them with **Localize** in the Store tab, then `store pull`.
- A missing file leaves that field as it is; an empty file clears it. A field over the store limit is rejected with its length, and the command stops there (exit `3`).

Both run without a `package.json` (from an iOS or Android app folder), resolve paths from the current folder, use the project from `--project-id`, `.locin-cli.json` or `LOCIN_PROJECT_ID`, and work with `--json`/`--ci`. `pull` needs an API key with the `export` scope, `push` needs `projects:read` and `projects:write`, and the project role must allow editing.

It runs `locin check --gif`. A PR comment cannot show files from an artifact, so by default the comment names each GIF and the GIFs are in the **locin-check** artifact. To show them inline, opt in: set `PUBLISH_GIFS: 'true'` in the workflow and give the job `contents: write`. It then commits the GIFs to a `locin-check-assets` orphan branch (under `pr-<number>/<commit>/`, never merged, separate from your code) and links them from the comment as `https://github.com/<owner>/<repo>/raw/locin-check-assets/...` URLs. On a private repository those images only load for people signed in with access to it. Delete old folders or the branch when it grows; nothing else reads it. Fork PRs cannot push, so they fall back to the artifact.

### `improve`

Rewrites translations that already exist so they read more naturally, in the project's tone. Placeholders and ICU plurals are checked before anything is saved, and the old text stays in the string's history.

```bash
locin improve checkout.title nav.home --lang de,fr --wait
locin improve checkout.title --lang de --instruction "shorter, less formal" --wait
```

- `<key...>` — full string keys (`checkout.cart.title`). A key that does not exist stops the command (exit `3`) before anything is charged.
- `--lang <codes>` — languages to improve. Every key × language is one improvement.
- `--instruction <text>` — what to change, up to 500 characters.
- `--file <name>` — only the key in this file, when the same key is in several files. Without it, every match is improved.
- `--wait`, `-w` — poll the job, then print each translation before and after. `--timeout <seconds>` limits the wait.

Without `--wait` it prints the job id and returns. Free accounts get 20 improvements a day; prepaid credits pay one credit per translation that changed. A refused request (daily limit, missing `translate` key scope) exits `2` with the API's message.

### `style`

Learns how you write from your own text and turns it into a tone-profile patch that every translation then follows.

```bash
locin style learn blog-post.md newsletter.txt          # prints the patch
locin style learn conversations.json --apply           # ChatGPT or Claude export; saves it
```

- Files can be `.txt`, `.md`, `.json`, or a ChatGPT / Claude chat export. A chat export is read on your machine: only your own messages are used, code blocks are dropped, and at most 40,000 characters are sent. At least 200 characters are needed.
- Without `--apply` nothing is saved; the patch is printed (and returned as `data.patch` with `--json`).
- `--apply` merges the patch into the project's tone profile. Lists in it (`do`, `dont`, `examples`) replace the stored ones.

### `documents`

Translates whole documents: DOCX, Markdown, TXT, plain TeX and text PDFs, up to 5 MB. The layout is kept; a PDF comes back as Markdown.

```bash
locin documents translate paper.docx --lang de,fr --academic --out translated
locin documents list
locin documents download <id> --lang de --out translated
```

- `translate <file> --lang <codes>` uploads and queues the document and prints its id. With `--wait` or `--out <dir>` it waits for every language and saves `<name>.<lang>.<ext>` into `--out` (default: the current folder). `--timeout <seconds>` limits the wait. If a language fails, the others are still saved and the command exits `1`.
- `--academic` — formal language; citations, math and references are kept as they are.
- `list` — the 50 latest documents with their id and per-language progress.
- `download <id> --lang <code> [--out <dir>]` — one finished translation.

These three commands only talk to the API, so they run in any folder: pass `--project-id` or set `LOCIN_PROJECT_ID` outside a configured project. API keys need the scopes `translate` (improve), `projects:write` (style), and `upload`, `translate`, `jobs:read`, `export` (documents).

### `completion`

Generate shell completion:

```bash
locin completion --shell <bash|zsh|fish> [--name <name>]
```

## Global flags

| Flag | Description |
| --- | --- |
| `--version`, `-V` | Print the CLI version. |
| `--interactive`, `-i` | Force interactive mode. |
| `--json` | Emit structured JSON to stdout; human-readable text to stderr. |
| `--ci` | Implies `--json`, disables prompts, fails on missing args. |
| `--token <token>` | Auth token (JWT or `lk_` key). |
| `--api-base-url <url>` | Override the API base URL. |
| `--scope <path>` | Limit file operations to a subfolder. |
| `--debug` | Write eligibility/auth/entitlement debug logs to stderr (also `LOCIN_DEBUG=1`). |

## Project selection

The active project is resolved in this order:

1. `--project-id <id>` flag
2. `.locin-cli.json` config
3. `LOCIN_PROJECT_ID` environment variable
4. Interactive prompt

## Environment variables

| Variable | Description |
| --- | --- |
| `LOCIN_API_BASE_URL` | Override the API base URL (default `https://api.locin.dev`). |
| `LOCIN_API_KEY` | API key (`lk_...`) for headless/CI auth. |
| `LOCIN_PROJECT_ID` | Default project ID. |
| `LOCIN_LANGUAGES` | Default target languages. |
| `LOCIN_SOURCE_LANGUAGE` | Default source language. |
| `LOCIN_DEBUG=1` | Enable debug logs. |
| `LOCIN_HTTP_TIMEOUT_MS` | HTTP timeout in milliseconds (default `20000`). |

## Example workflow

```bash
# 1. Authenticate
locin auth login

# 2. Scaffold config and detect i18next
locin init
locin analyze --fix

# 3. Extract keys into a locale resource file
locin extract --out ./locales/en.json

# 4. Upload, translate, and sync back
locin upload --source en
locin translate --languages fr,de --wait
locin export --languages fr,de

# 5. Validate coverage
locin validate --languages fr,de --min-coverage 95

# 6. Prove it on screen (app running on :3000)
locin pseudo --rtl
locin check --url http://localhost:3000 --pages /,/pricing --locales fr,de,en-XA,ar-XB
```

## CI/CD examples

```bash
# Run a translation batch and wait for completion
LOCIN_API_KEY=lk_xxx locin translate --project-id 42 --languages en,fr --ci --wait

# Run the full pipeline end to end
LOCIN_API_KEY=lk_xxx locin flow --full --project-id 42 --languages en,fr --yes --ci

# Validate translation coverage as a build gate
locin validate --languages tr,de,fr --min-coverage 95 --ci
```

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success. |
| `1` | General error: a failed translation job (`translate --wait`), a failed `flow` step, rejected translations (`agent submit`), findings at or above `--fail-on` (`check`), a failed `improve` job or document translation, a network or API error. |
| `2` | Authentication failure, or a request the API refused with 403 (plan limit, missing key scope, no access). The error carries the API's reason. |
| `3` | Validation failed (`validate`, or `flow` when `validate` is its only failed step), a missing or invalid argument, `check` without Playwright/Chromium installed, or a request the API refused as invalid (`store`: nothing to export, a field over the store limit). |

With `--json` or `--ci`, stdout holds exactly one JSON result, `{ "ok": ..., "command": ..., "data"/"error": ... }`, and `ok` is `false` whenever the exit code is not `0`.

## Notes

- Commands run against the nearest parent folder containing a `package.json`.
- In non-TTY environments, interactive prompts are skipped.

## Development

```bash
npm install
npm test   # builds dist/, then runs vitest (no network: the API is mocked)
```

The `check` browser tests run when Playwright's Chromium is installed (`npx playwright install chromium`) and are skipped otherwise.

## License

Proprietary — UNLICENSED. All rights reserved.
