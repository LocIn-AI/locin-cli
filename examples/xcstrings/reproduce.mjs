import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const unit = (value, state = 'translated') => ({ stringUnit: { state, value } });
const entry = (en, fr) => ({ extractionState: 'manual', localizations: { en, fr } });

function check(label, signOut, expectedMissing) {
  // A separate build per case keeps old .strings files out of the next check.
  const cwd = mkdtempSync(join(tmpdir(), 'locin-catalog-'));
  try {
    const strings = { retry: entry(unit('Retry'), unit('Réessayer')), sign_out: signOut };
    const catalog = { sourceLanguage: 'en', strings, version: '1.0' };
    writeFileSync(join(cwd, 'Localizable.xcstrings'), JSON.stringify(catalog));
    execFileSync('xcrun', ['xcstringstool', 'compile', 'Localizable.xcstrings', '-o', '.'], { cwd });

    // Only the two simple labels in this example. Plurals can live in .stringsdict.
    for (const lang of ['en', 'fr']) {
      mkdirSync(join(cwd, lang));
      execFileSync('plutil', ['-convert', 'json', '-o', lang + '/labels.json',
        lang + '.lproj/Localizable.strings'], { cwd });
    }
    writeFileSync(join(cwd, 'package.json'), '{"private":true}');
    writeFileSync(join(cwd, '.locin-cli.json'), '{"localeOutputPath":"en/labels.json","sourceLanguage":"en"}');
    // Run npm in the scratch project so a clone of the CLI can't shadow the release.
    const result = spawnSync('npx', [
      '--yes', '--ignore-scripts', 'locinai@1.6.2', 'validate', '--languages', 'fr', '--json',
    ], { cwd, encoding: 'utf8' });
    if (result.error) throw result.error;
    assert.equal(result.status, expectedMissing ? 3 : 0, result.stderr + result.stdout);
    const { data } = JSON.parse(result.stdout);
    assert.equal(data.sourceKeyCount, 2);
    assert.equal(data.languages[0].coverage, expectedMissing ? 50 : 100);
    assert.deepEqual(data.issues.map(i => [i.type, i.key]),
      expectedMissing ? [['missing_key', 'sign_out']] : []);
    const lookup = execFileSync('xcrun', ['swift', '-e', `
      import Foundation
      let fr = Bundle(path: "fr.lproj")!
      for fallback: String? in [nil, "Sign out"] {
        print(fr.localizedString(forKey: "sign_out", value: fallback, table: nil))
      }
    `], { cwd, encoding: 'utf8' }).trim().split('\n');
    const value = signOut.localizations.fr?.stringUnit.value;
    assert.deepEqual(lookup, [value ?? 'sign_out', value ?? 'Sign out']);
    console.log(label, data.languages[0].coverage + '%', 'exit', result.status, lookup.join(' / '));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

check('No French sign_out', entry(unit('Sign out')), true);
check('Translation added', entry(unit('Sign out'), unit('Se déconnecter')), false);
check('Still needs review', entry(unit('Sign out'), unit('Quitter', 'needs_review')), false);
check('Missing %@', entry(unit('Sign out, %@'), unit('Se déconnecter')), false);
