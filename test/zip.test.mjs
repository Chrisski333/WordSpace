// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ZipReader, ZipWriter, crc32 } from '../app/renderer/formats/zip.js';

test('crc32 of a known text', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('zip round trip with stored and deflated entries', async () => {
  const writer = new ZipWriter();
  const long = 'WordSpace '.repeat(500);
  writer.add('word/document.xml', long);
  writer.add('media/a.bin', new Uint8Array([1, 2, 3]), false);
  writer.add('ä.txt', 'Umlaut');
  const bytes = await writer.finish();
  const reader = new ZipReader(bytes);
  assert.ok(reader.has('word/document.xml'));
  assert.equal(await reader.text('word/document.xml'), long);
  assert.deepEqual([...await reader.read('media/a.bin')], [1, 2, 3]);
  assert.equal(await reader.text('ä.txt'), 'Umlaut');
  assert.equal(reader.find('WORD/Document.XML'), 'word/document.xml');
});

test('garbage is rejected', () => {
  assert.throws(() => new ZipReader(new Uint8Array(100)));
});
