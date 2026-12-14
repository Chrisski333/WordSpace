import test from 'node:test';
import assert from 'node:assert/strict';
import { checkText } from '../app/renderer/grammar.js';

const messages = (text, lang) => checkText(text, lang).map((i) => [text.substr(i.start, i.length), i.message, i.replacements]);

test('repeated words', () => {
  assert.deepEqual(messages('Das ist der der Hund.'), [[' der', 'The word is repeated.', ['']]]);
  assert.deepEqual(messages('Er sagte 1 1 mal.'), []);
});

test('spaces and punctuation', () => {
  assert.deepEqual(messages('Ein  Test'), [['  ', 'There are several spaces here.', [' ']]]);
  assert.deepEqual(messages('Hallo , Welt'), [[' ', 'There should be no space before this punctuation mark.', ['']]]);
  assert.deepEqual(messages('Bonjour !', 'fr-FR'), []);
  assert.deepEqual(messages('Hallo,Welt'), [[',', 'A space is missing after this punctuation mark.', [', ']]]);
  assert.deepEqual(messages('Siehe www.example.com,de oder a@b.c,d'), []);
  assert.deepEqual(messages('Das Ende.Neu'), [['.', 'A space is missing after this punctuation mark.', ['. ']]]);
});

test('sentence start', () => {
  assert.deepEqual(messages('Es regnet. heute nicht.'), [['heute', 'A sentence starts with a capital letter.', ['Heute']]]);
  assert.deepEqual(messages('Das kostet ca. zehn Euro, z.B. heute. Am 3. mai.'), []);
});

test('brackets', () => {
  assert.deepEqual(messages('Das (ist gut.'), [['(', 'This bracket is not closed.', []]]);
  assert.deepEqual(messages('Das ist] gut.'), [[']', 'This bracket has no opening partner.', []]]);
  assert.deepEqual(messages('a) erstens (b) zweitens'), []);
});
