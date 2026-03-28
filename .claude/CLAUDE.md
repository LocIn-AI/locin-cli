# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

`locin` is a CLI tool for internationalization (i18n) workflows. It scans codebases for raw (untranslated) strings, extracts i18next translation keys, uploads/downloads translations via the LocIn API, and orchestrates end-to-end localization flows.

## Build & Run

```bash
npm run build          # tsup bundle + shebang fix → dist/index.js
npm run dev            # tsup --watch (rebuilds on change)
npm run start          # node dist/index.js
npm run start:build    # build then run
```

There are no tests configured yet.

To run the CLI locally during development: `node dist/index.js <command> [flags]`

## Architecture

**Entry point:** `src/index.ts` → `src/cli/runCli.ts` — parses argv with minimist, resolves project root, then delegates to `src/cli/router.ts` which maps command names to handler functions.

**Key layers:**

- `src/commands/` — One file per CLI command (scan, analyze, extract, upload, export, translate, flow, init, auth, projects, completion, help). Each exports a single async function.
- `src/services/api/` — HTTP layer. `client.ts` creates axios instances; `session.ts` handles OAuth device-auth flow with token refresh; `auth.ts` manages credential storage. Auth supports both API keys (`lk_` prefix → `X-API-Key` header) and OAuth bearer tokens.
- `src/services/detect/` — Static analysis: `rawStrings.ts` detects untranslated strings in source files; `i18next.ts` extracts existing i18next translation key usages. Both the ESLint rule (`src/reports/noRawStrings.ts`) and the detection service (`rawStrings.ts`) implement two filtering layers: **comment directives** and **composed text detection** (see below).
- `src/services/i18next/` — i18next parser integration for key extraction.
- `src/services/fs/` — Filesystem utilities: `project.ts` finds repo/workspace roots; `config.ts` reads/writes `.locin-cli.json`; `workspace.ts` has file I/O helpers.
- `src/reports/` — Formatters for analysis output (e.g., raw string reports).
- `src/cli/` — CLI infrastructure: argument parsing, interactive mode (`@clack/prompts`), loading bar, JSON/human output modes, exit codes.

**Configuration:** `.locin-cli.json` at project root (created by `locin init`). Schema is in `src/types/config.ts` using Zod. Key fields: `sourceLanguage`, `localeOutputPath`, `sourcePatterns`, `targetLanguages`, `apiBaseUrl`, `token`, `projectId`.

**Output modes:** The CLI supports both human-readable (default, uses picocolors + @clack/prompts) and JSON (`--json` or `--ci` flag) output. In JSON mode, human text goes to stderr; structured data goes to stdout.

**Environment variables:** `LOCIN_API_BASE_URL` (API endpoint), `LOCIN_API_KEY` (API key auth), `LOCIN_HTTP_TIMEOUT_MS` (request timeout), `CI` (enables CI mode).

## Raw String Detection Features

**Comment directives:** Users can suppress raw string detection with inline comments:
- `// locin-disable-line` — ignores the current line
- `// locin-disable-next-line` — ignores the next line
- `// locin-disable` … `// locin-enable` — ignores a block of lines

These are parsed in both the ESLint rule (`noRawStrings.ts`) and the post-filter in `rawStrings.ts`. The implementation is duplicated across both layers because the ESLint rule handles the custom rule path and the service handles third-party plugin results.

**Composed text detection:** Automatically skips JSX text fragments that are part of "composed text" — text split across multiple inline elements (e.g., `<span>Hello </span><strong>World</strong>`). Inline tags recognized: `span`, `a`, `em`, `strong`, `b`, `i`, `u`, `s`, `mark`, `small`, `sub`, `sup`, `abbr`, `code`, `label`, `cite`, `q`. The ESLint rule checks via AST parent traversal (`isPartOfComposedText`); the service does a full AST walk post-lint to find composed text line ranges.

## Conventions

- TypeScript with strict mode, CommonJS output, target Node 20+.
- tsup bundles everything into a single `dist/index.js` with a post-build shebang fix script.
- Zod for runtime validation of config and API responses.
- Exit codes are defined in `src/cli/exitCodes.ts` (0=success, 1=error, 2=auth failure, 3=validation).
