// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// E-books in the EPUB 3 format (.epub).
//
// Writing: the document becomes one XHTML chapter with the styles as CSS, the pictures as PNG
// files, the notes as a list after the text (the marks keep their text, so WordSpace reads them
// back as notes) and a table of contents (navigation document) built from the headings.
//
// Reading: the chapters of the spine are put together in reading order, separated by page
// breaks; pictures are taken from the archive. Protected (DRM) books are refused.

import { ZipReader, ZipWriter } from './zip.js';
import { imageToPngBase64, FormatError } from './txtp.js';
import { notesHtml } from './html.js';
import { CONTENT_CSS } from '../content-css.js';
import { sanitizeFragment } from '../sanitize.js';
import { defaultNoteFormats } from '../notes.js';
import { t } from '../i18n.js';

const MAX_CHAPTERS = 2000;
const MAX_PICTURE = 64 * 1024 * 1024;
const PICTURE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp' };

const err = () => new FormatError(t('The e-book is damaged, protected (DRM) or uses unsupported features.'));

function esc(text) {
  return String(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function resolve(base, href) {
  const path = decodeURIComponent(href.split('#')[0]);
  if (path.startsWith('/')) return path.slice(1);
  const parts = (base.slice(0, base.lastIndexOf('/') + 1) + path).split('/');
  const out = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.' && p !== '') out.push(p);
  }
  return out.join('/');
}

function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

// doc: {html, styles, noteFormats, lang, title}. Returns the bytes of the file.
export async function writeEpub(doc) {
  const title = doc.title || t('Untitled');
  const lang = doc.lang || 'en';
  const notes = notesHtml(doc.html, doc.noteFormats || defaultNoteFormats());
  // a separate document: the relative picture paths must not be loaded
  const scratch = document.implementation.createHTMLDocument('');
  const holder = scratch.createElement('div');
  holder.innerHTML = notes.body + notes.lists;

  // pictures as files
  const media = [];
  for (const img of holder.querySelectorAll('img')) {
    const data = await imageToPngBase64(img.getAttribute('src'));
    if (!data) {
      img.remove();
      continue;
    }
    const name = `images/image${media.length + 1}.png`;
    media.push({ name, data: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) });
    img.setAttribute('src', name);
    if (!img.hasAttribute('alt')) img.setAttribute('alt', '');
    if (img.dataset.wrap) img.classList.add(`wrap-${img.dataset.wrap}`);
  }
  // headings get ids for the table of contents
  const toc = [];
  let n = 0;
  for (const h of holder.querySelectorAll('h1, h2, h3')) {
    if (h.closest('.ws-notes-list')) continue;
    if (!h.id) h.id = `ws-h${++n}`;
    toc.push({ level: Number(h.nodeName[1]), id: h.id, text: h.textContent.trim() || '…' });
  }
  for (const e of holder.querySelectorAll('[contenteditable]')) e.removeAttribute('contenteditable');
  // XHTML: the elements serialised as XML
  const serializer = new XMLSerializer();
  const body = [...holder.childNodes].map((node) => serializer.serializeToString(node)).join('\n')
    .replace(/ xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/g, '');

  const css = `${CONTENT_CSS}\n${doc.styles.css('.ws-doc')}\n` +
    '.ws-doc hr.ws-page-break { page-break-after: always; break-after: page; border: 0; }\n' +
    '.ws-doc sup.ws-note a, .ws-doc a.ws-note-label { text-decoration: none; }\n' +
    '.ws-doc img.wrap-left { float: left; margin: 0 1em 0.5em 0; } .ws-doc img.wrap-right { float: right; margin: 0 0 0.5em 1em; }\n';
  const chapter = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${esc(lang)}" lang="${esc(lang)}">\n` +
    `<head><meta charset="utf-8"/><title>${esc(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>\n` +
    `<body><div class="ws-doc">\n${body}\n</div></body></html>\n`;

  // navigation document: nested lists of the headings
  let i = 0;
  const build = (level) => {
    let html = '<ol>';
    while (i < toc.length && toc[i].level >= level) {
      const entry = toc[i++];
      html += `<li><a href="chapter.xhtml#${esc(entry.id)}">${esc(entry.text)}</a>`;
      if (i < toc.length && toc[i].level > entry.level) html += build(entry.level + 1);
      html += '</li>';
    }
    return `${html}</ol>`;
  };
  const navList = toc.length ? build(Math.min(...toc.map((e) => e.level))) : `<ol><li><a href="chapter.xhtml">${esc(title)}</a></li></ol>`;
  const nav = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${esc(lang)}" lang="${esc(lang)}">` +
    `<head><meta charset="utf-8"/><title>${esc(title)}</title></head><body><nav epub:type="toc" id="toc"><h1>${esc(t('Table of contents'))}</h1>${navList}</nav></body></html>\n`;

  const id = `urn:uuid:${crypto.randomUUID()}`;
  const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const opf = `<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${esc(lang)}">` +
    `<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="book-id">${id}</dc:identifier><dc:title>${esc(title)}</dc:title>` +
    `<dc:language>${esc(lang)}</dc:language><meta property="dcterms:modified">${modified}</meta><meta name="generator" content="WordSpace"/></metadata>` +
    '<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' +
    '<item id="css" href="style.css" media-type="text/css"/><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>' +
    media.map((m, i) => `<item id="img${i + 1}" href="${m.name}" media-type="image/png"/>`).join('') +
    '</manifest><spine><itemref idref="chapter"/></spine></package>\n';
  const container = '<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">' +
    '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n';

  const zip = new ZipWriter();
  zip.add('mimetype', 'application/epub+zip', false);
  zip.add('META-INF/container.xml', container);
  zip.add('OEBPS/content.opf', opf);
  zip.add('OEBPS/nav.xhtml', nav);
  zip.add('OEBPS/style.css', css);
  zip.add('OEBPS/chapter.xhtml', chapter);
  for (const m of media) zip.add(`OEBPS/${m.name}`, m.data, false);
  return zip.finish();
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

function parseXml(text) {
  if (text === null || text === undefined) return null;
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return null;
  return doc;
}

function byLocal(root, local) {
  return root ? [...root.getElementsByTagNameNS('*', local)] : [];
}

// Reads an .epub file. Returns {html, title, extras}.
export async function parseEpub(bytes) {
  let zip;
  try {
    zip = new ZipReader(bytes);
  } catch {
    throw err();
  }
  const container = parseXml(await zip.text('META-INF/container.xml'));
  const rootfile = byLocal(container, 'rootfile')[0];
  const opfPath = rootfile?.getAttribute('full-path');
  if (!opfPath) throw err();
  // DRM: encrypted content (font obfuscation alone is allowed)
  const encryption = parseXml(await zip.text('META-INF/encryption.xml'));
  for (const method of byLocal(encryption, 'EncryptionMethod')) {
    const algorithm = method.getAttribute('Algorithm') || '';
    if (!/obfuscation|font/i.test(algorithm)) throw err();
  }
  if (zip.has('META-INF/rights.xml')) throw err();
  const opf = parseXml(await zip.text(opfPath));
  if (!opf) throw err();
  const manifest = new Map();
  for (const item of byLocal(opf, 'item')) {
    manifest.set(item.getAttribute('id'), { href: resolve(opfPath, item.getAttribute('href') || ''), type: item.getAttribute('media-type') || '' });
  }
  const spine = byLocal(opf, 'itemref').map((r) => manifest.get(r.getAttribute('idref'))).filter((i) => i && /x?html/.test(i.type));
  if (!spine.length) throw err();
  const title = byLocal(opf, 'title')[0]?.textContent?.trim() || '';

  const out = document.createElement('div');
  const pictures = new Map();
  for (const [index, item] of spine.slice(0, MAX_CHAPTERS).entries()) {
    const text = await zip.text(item.href);
    if (text === null) continue;
    let page = new DOMParser().parseFromString(text, 'application/xhtml+xml');
    if (page.getElementsByTagName('parsererror').length) page = new DOMParser().parseFromString(text, 'text/html');
    const body = page.getElementsByTagName('body')[0] || page.documentElement;
    if (!body) continue;
    // an SVG cover picture becomes an ordinary picture
    for (const image of [...body.getElementsByTagNameNS('*', 'image')]) {
      const href = image.getAttribute('xlink:href') || image.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || image.getAttribute('href');
      const svg = image.closest('svg') || image;
      if (!href) continue;
      const img = page.createElementNS('http://www.w3.org/1999/xhtml', 'img');
      img.setAttribute('src', href);
      svg.replaceWith(img);
    }
    // pictures from the archive as data URIs
    for (const img of [...body.getElementsByTagNameNS('*', 'img')]) {
      const src = img.getAttribute('src') || '';
      if (/^[a-z]+:/i.test(src)) {
        if (!src.startsWith('data:')) img.removeAttribute('src');
        continue;
      }
      const path = resolve(item.href, src);
      if (!pictures.has(path)) {
        const name = zip.find(path);
        const type = PICTURE_TYPES[path.split('.').pop().toLowerCase()];
        let uri = null;
        if (name !== null && type && zip.entries.get(name).size <= MAX_PICTURE) {
          uri = `data:${type};base64,${base64(await zip.read(name))}`;
        }
        pictures.set(path, uri);
      }
      const uri = pictures.get(path);
      if (uri) img.setAttribute('src', uri);
      else img.removeAttribute('src');
    }
    // links between chapters: only the anchor is kept
    for (const a of [...body.getElementsByTagNameNS('*', 'a')]) {
      const href = a.getAttribute('href') || '';
      if (href && !/^[a-z]+:/i.test(href)) {
        const hash = href.indexOf('#');
        if (hash >= 0) a.setAttribute('href', href.slice(hash));
        else a.removeAttribute('href');
      }
    }
    // the content in the HTML document of the page, then sanitized
    const html = [...body.childNodes].map((n) => new XMLSerializer().serializeToString(n)).join('');
    const holder = document.createElement('div');
    holder.innerHTML = html;
    const clean = sanitizeFragment(holder);
    if (index > 0 && out.childNodes.length) {
      const hr = document.createElement('hr');
      hr.className = 'ws-page-break';
      out.append(hr);
    }
    out.append(clean);
  }
  return { html: out.innerHTML || '<p><br></p>', title, extras: [] };
}
