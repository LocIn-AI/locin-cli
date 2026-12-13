# locin

> The LocIn CLI scans your codebase for translatable strings, sets up i18next, and syncs translations with the LocIn platform.

`locin` detects untranslated strings, scaffolds i18next, extracts keys into locale resource files, and uploads, translates, exports, and validates translations against the LocIn backend at `https://api.locin.dev`.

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
| `completion` | Generate shell completion. |

### `flow`

Runs the i18n pipeline. Individual step failures do not stop the pipeline, but any failed step makes `flow` exit non-zero (see [Exit codes](#exit-codes)).

- `--full`, `--all` — run the entire pipeline: scan → setup → extract → upload → translate → export → validate.

### `init`

Creates or updates `.locin-cli.json` in the repo root.

- `--reset` — reset configuration to defaults.

### `analyze`

Detects i18next and scans for untranslated strings.

- `--fix` — autofix safe findings.
- `--deep`, `--deep-scan` — run a server-classified Pass 2 (requires Pro plan + `projectId` + auth).
- `--accept-cloud-classifier` — grant and persist cloud-classifier consent.

### `extract`

Generates a locale resource file from discovered i18n keys.

- `--out <path>` — output path.
- `--map` — force key-map usage.

### `project`

Manage projects (list/create/delete/switch/info).

- `--name <name>` — name for `create`.
- `--project <ref>` — project reference for `switch`/`info`/`delete`.

### `upload`

Uploads files to the API.

- `--source <lang>` — source language (default `en`).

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
| `1` | General error: a failed translation job (`translate --wait`), a failed `flow` step, rejected translations (`agent submit`), a network or API error. |
| `2` | Authentication failure. |
| `3` | Validation failed (`validate`, or `flow` when `validate` is its only failed step), or a missing or invalid argument. |

With `--json` or `--ci`, stdout holds exactly one JSON result, `{ "ok": ..., "command": ..., "data"/"error": ... }`, and `ok` is `false` whenever the exit code is not `0`.

## Notes

- Commands run against the nearest parent folder containing a `package.json`.
- In non-TTY environments, interactive prompts are skipped.

## Development

```bash
npm install
npm test   # builds dist/, then runs vitest (no network: the API is mocked)
```

## License

Proprietary — UNLICENSED. All rights reserved.
