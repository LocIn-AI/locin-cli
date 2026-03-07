import pc from 'picocolors';

export async function helpCommand(errorMessage?: string) {
  if (errorMessage) {
    console.error(pc.red(errorMessage));
  }

  console.log(`
${pc.bold('locin-cli')}
${pc.dim('Interactive i18n workflow for scanning, extracting, translating, and syncing files')}

Usage:
  locin-cli <command> [options]
  locin-cli                 ${pc.dim('(opens interactive command picker)')}

Commands:
  help           Show this help
  flow           Run full flow (detect/setup/extract, optional API sync)
  init           Create/update .locin-cli.json in repo root
  scan           List files in the repo
  analyze        Detect i18next and scan untranslated strings
  extract        Generate locale resource file from discovered i18n keys
  auth           Authenticate CLI (login/logout/status)
  project        Manage projects (list/create/delete/switch/info)
  upload         Upload files to API
  translate      Start translation batch for a project
  export         Export files from API and sync locale files

Flags:
  --interactive, -i     Force interactive command picker
  --yes, -y             Auto-confirm setup in flow mode
  --reset               Used with init (reset existing config to defaults)
  --fix                 Used with analyze (autofix safe findings)
  --out <path>          Used with extract (custom output path)
  --api-base-url <url>  Used with auth/upload/translate/export
  --token <token>       Used with auth/upload/translate/export
  --name <name>         Used with project create
  --project <ref>       Used with project switch/info/delete
  --locale <code>       Used with export (single locale)
  --map                 Used with extract (force key-map usage)

Notes:
  - Commands run against the nearest parent folder containing package.json.
`);
}
