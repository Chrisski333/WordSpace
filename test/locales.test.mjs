// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const languages = ['de', 'fr', 'it', 'nl', 'pt', 'es'];

test('every text of the user interface is translated', () => {
  // make-locales --check exits with 1 and lists the texts that are missing in tools/data.txt
  execFileSync(process.execPath, ['tools/make-locales.js', '--check'], { cwd: root, stdio: 'pipe' });
});

test('all languages have the same texts', async () => {
  const tables = await Promise.all(languages.map((l) => import(`../app/renderer/locales/${l}.js`)));
  const keys = Object.keys(tables[0].default).sort();
  for (const [i, table] of tables.entries()) {
    assert.deepEqual(Object.keys(table.default).sort(), keys, languages[i]);
    for (const [k, v] of Object.entries(table.default)) {
      assert.equal((k.match(/%\d/g) || []).sort().join(), (v.match(/%\d/g) || []).sort().join(), `${languages[i]}: ${k}`);
    }
  }
});
