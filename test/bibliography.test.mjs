import test from 'node:test';
import assert from 'node:assert/strict';
import { Library, citationText, entryRuns, importSources, parseBibTeX, parseCite, parseRis, referenceList, toBibTeX, toRis } from '../app/renderer/bibliography.js';

const BIB = `@article{smith2020,
  author = {Smith, John and M{\\"u}ller, Anna},
  title = {On {T}hings},
  journal = {Journal of Stuff},
  year = 2020, volume = {12}, number = {3}, pages = {10--20},
  doi = {10.1000/xyz}
}
@book{doe, author = "Jane Doe", title = "A Book", publisher = {Pub}, address = {Berlin}, year = {2019}}
@comment{ignored}`;

test('BibTeX import and export', () => {
  const sources = parseBibTeX(BIB);
  assert.equal(sources.length, 2);
  assert.deepEqual(sources[0].authors, ['Smith, John', 'Müller, Anna']);
  assert.equal(sources[0].title, 'On Things');
  assert.equal(sources[0].pages, '10–20');
  assert.equal(sources[0].type, 'article');
  assert.equal(sources[1].place, 'Berlin');
  const again = parseBibTeX(toBibTeX(sources));
  assert.deepEqual(again, sources);
});

test('RIS import and export', () => {
  const sources = parseBibTeX(BIB);
  const ris = parseRis(toRis(sources));
  assert.equal(ris.length, 2);
  assert.deepEqual(ris[0].authors, sources[0].authors);
  assert.equal(ris[0].pages, '10–20');
  assert.equal(ris[1].type, 'book');
});

test('citations and references', () => {
  const lib = new Library();
  importSources(lib, BIB, 'bib');
  importSources(lib, BIB, 'bib');  // the second import gets new keys
  assert.equal(lib.sources.length, 4);
  const cite = parseCite('smith2020;doe|p. 5|abc');
  const { numbers, entries } = referenceList(lib, ['smith2020;doe|p. 5|abc']);
  assert.equal(citationText(lib, cite, numbers), '(Smith & Müller 2020; Doe 2019, p. 5)');
  assert.deepEqual(entries.map((s) => s.key), ['doe', 'smith2020']);
  lib.style = 'numeric';
  const numbered = referenceList(lib, ['smith2020;doe|p. 5|abc']);
  assert.equal(citationText(lib, cite, numbered.numbers), '[1, 2, p. 5]');
  assert.deepEqual(numbered.entries.map((s) => s.key), ['smith2020', 'doe']);
  assert.equal(entryRuns(lib.find('smith2020')).map((r) => r.text).join(''),
    'Smith, J. & Müller, A. (2020). On Things. Journal of Stuff, 12(3), 10–20. https://doi.org/10.1000/xyz');
  assert.equal(entryRuns(lib.find('doe')).map((r) => r.text).join(''), 'Doe, J. (2019). A Book. Berlin: Pub.');
});
