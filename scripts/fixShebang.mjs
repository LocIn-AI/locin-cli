import { chmod, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SHEBANG = '#!/usr/bin/env node';

async function fixShebang() {
  const outputPath = path.resolve(process.cwd(), 'dist/index.js');
  const original = await readFile(outputPath, 'utf8');

  const body = original.replace(/^#!.*\r?\n/, '');
  const next = `${SHEBANG}\n${body}`;

  if (next !== original) {
    await writeFile(outputPath, next, 'utf8');
  }

  await chmod(outputPath, 0o755);
}

fixShebang().catch((error) => {
  console.error(error);
  process.exit(1);
});
