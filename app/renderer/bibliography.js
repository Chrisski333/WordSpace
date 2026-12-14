// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Reference management (ported from TextPAD's Bibliography): a library of sources per document,
// citations in the text and a generated reference list.
//
//   citation       <span data-cite="<keys separated by ;>|<locator>|<id>">(Miller 2020, p. 12)</span>
//   reference list paragraphs <p data-bibliography="1">; update() writes them again
//   library        {style: 'author-year' | 'numeric', sources: [Source]}, stored in .wsd/.txtp as
//                  <library style><source key type authors title ... /></library>
//
// Libraries can be exchanged with Zotero, Citavi, JabRef and others through BibTeX and RIS.
// The functions that only work on data (no DOM) are also used by the tests in Node.

// Marks the words for translation (tools/make-locales.js); the caller passes the translator.
const t = (text) => text;

export const MAX_SOURCES = 10000;
export const TYPES = ['book', 'article', 'chapter', 'website', 'thesis', 'report', 'other'];
export const FIELDS = ['title', 'container', 'publisher', 'place', 'year', 'volume', 'issue', 'pages', 'url',
  'accessed', 'doi', 'isbn', 'note'];

export function typeName(type, tr = t) {
  return tr({
    book: t('Book'), article: t('Journal article'), chapter: t('Book chapter'), website: t('Web page'),
    thesis: t('Thesis'), report: t('Report'),
  }[type] || t('Other'));
}

export function emptySource(type = 'book') {
  const s = { key: '', type, authors: [], editors: [] };
  for (const f of FIELDS) s[f] = '';
  return s;
}

function normalize(source) {
  const s = emptySource(TYPES.includes(source.type) ? source.type : 'other');
  s.key = String(source.key || '').slice(0, 64);
  s.authors = (source.authors || []).map((a) => String(a).trim()).filter(Boolean).slice(0, 200);
  s.editors = (source.editors || []).map((a) => String(a).trim()).filter(Boolean).slice(0, 200);
  for (const f of FIELDS) s[f] = String(source[f] ?? '').slice(0, 4000);
  return s;
}

export class Library {
  constructor(sources = [], style = 'author-year') {
    this.sources = [];
    this.style = style === 'numeric' ? 'numeric' : 'author-year';
    for (const s of sources) this.set(s);
  }

  get isEmpty() {
    return this.sources.length === 0;
  }

  find(key) {
    return this.sources.find((s) => s.key === key) || null;
  }

  // Adds a source or replaces the one with the same key.
  set(source) {
    const s = normalize(source);
    if (!s.key) return;
    const i = this.sources.findIndex((x) => x.key === s.key);
    if (i >= 0) this.sources[i] = s;
    else if (this.sources.length < MAX_SOURCES) this.sources.push(s);
  }

  remove(key) {
    this.sources = this.sources.filter((s) => s.key !== key);
  }

  clone() {
    return new Library(this.sources.map((s) => ({ ...s, authors: [...s.authors], editors: [...s.editors] })), this.style);
  }

  // A key that is not used yet, built from the first author and the year ("Miller2020", "Miller2020a").
  uniqueKey(source, except = '') {
    let base = source.authors?.length ? lastName(source.authors[0]) : String(source.title || '').split(' ')[0];
    base = base.replace(/[^\p{L}\p{N}]/gu, '') || 'Source';
    base = base.slice(0, 24) + String(source.year || '').slice(0, 4);
    let key = base;
    for (let i = 0; i < 26 * 27 && this.find(key) && key !== except; i += 1) {
      key = base + String.fromCharCode(97 + (i % 26)) + (i >= 26 ? String(Math.floor(i / 26)) : '');
    }
    return key;
  }
}

// ---------------------------------------------------------------------------
// Formatting (APA-like author-year style, or numbers)
// ---------------------------------------------------------------------------

export function lastName(author) {
  const a = author.trim();
  const comma = a.indexOf(',');
  if (comma >= 0) return a.slice(0, comma).trim();
  return a.split(/\s+/).pop();  // "First Last"
}

// "Last, F. M." for the reference list.
function shortAuthor(author) {
  const a = author.trim();
  const comma = a.indexOf(',');
  let last;
  let first;
  if (comma >= 0) {
    last = a.slice(0, comma).trim();
    first = a.slice(comma + 1).trim();
  } else if (/\s/.test(a)) {
    const parts = a.split(/\s+/);
    last = parts.pop();
    first = parts.join(' ');
  } else {
    return a;  // an institution or a single name
  }
  const initials = first.split(/\s+/).filter(Boolean)
    .map((part) => part.split('-').filter(Boolean).map((p) => p[0].toUpperCase() + '.').join('-'));
  return initials.length ? `${last}, ${initials.join(' ')}` : last;
}

function joinNames(names) {
  if (names.length <= 1) return names[0] || '';
  return names.slice(0, -1).join(', ') + ' & ' + names[names.length - 1];
}

function citeAuthors(s, tr) {
  if (!s.authors.length) return s.title.slice(0, 30);
  if (s.authors.length === 1) return lastName(s.authors[0]);
  if (s.authors.length === 2) return `${lastName(s.authors[0])} & ${lastName(s.authors[1])}`;
  return `${lastName(s.authors[0])} ${tr(t('et al.'))}`;
}

function yearOf(s, tr) {
  return s.year || tr(t('n.d.'));
}

// One entry of the reference list as runs {text, italic}.
export function entryRuns(s, tr = t) {
  const runs = [];
  const authors = s.authors.map(shortAuthor);
  runs.push({ text: (authors.length ? joinNames(authors) + ' ' : '') + `(${yearOf(s, tr)}). ` });
  const end = (text) => (/[.?!]$/.test(text) ? text : text + '.');
  const publisher = [s.place, s.publisher].filter((x) => /\S/.test(x)).join(': ');
  if (s.type === 'article') {
    runs.push({ text: end(s.title) + ' ' });
    runs.push({ text: s.container, italic: true });
    let rest = '';
    if (s.volume) rest += ', ' + s.volume;
    if (s.issue) rest += `(${s.issue})`;
    if (s.pages) rest += ', ' + s.pages;
    runs.push({ text: rest + '. ' });
  } else if (s.type === 'chapter') {
    runs.push({ text: end(s.title) + ' ' });
    let inText = tr(t('In')) + ' ';
    if (s.editors.length) {
      inText += joinNames(s.editors.map(shortAuthor)) + ' ' + tr(s.editors.length > 1 ? t('(Eds.)') : t('(Ed.)')) + ', ';
    }
    runs.push({ text: inText });
    runs.push({ text: s.container, italic: true });
    let rest = s.pages ? ` (${tr(t('pp.'))} ${s.pages})` : '';
    rest += '. ';
    if (publisher) rest += end(publisher) + ' ';
    runs.push({ text: rest });
  } else if (s.type === 'website') {
    runs.push({ text: end(s.title), italic: true });
    runs.push({ text: ' ' });
    if (s.publisher) runs.push({ text: end(s.publisher) + ' ' });
  } else {
    runs.push({ text: end(s.title), italic: true });
    runs.push({ text: ' ' });
    if (publisher) runs.push({ text: end(publisher) + ' ' });
  }
  if (s.doi) runs.push({ text: s.doi.startsWith('http') ? s.doi : 'https://doi.org/' + s.doi });
  else if (s.url) runs.push({ text: s.accessed ? tr(t('Retrieved %1, from %2')).replace('%1', s.accessed).replace('%2', s.url) : s.url });
  // No spaces at the end.
  while (runs.length) {
    const last = runs[runs.length - 1];
    last.text = last.text.replace(/ +$/, '');
    if (last.text) break;
    runs.pop();
  }
  return runs.filter((r) => r.text);
}

function sortKey(s) {
  return (s.authors.length ? s.authors.join(' ') : s.title).toLowerCase() + '|' + s.year + '|' + s.title.toLowerCase();
}

export function parseCite(value) {
  const [keys = '', locator = '', id = ''] = String(value).split('|');
  return { keys: keys.split(';').filter(Boolean), locator, id };
}

export function makeCite(keys, locator = '') {
  const id = Math.floor(Math.random() * 0xffffffff).toString(16);
  return `${keys.join(';')}|${String(locator).replace(/\|/g, '').slice(0, 100)}|${id}`;
}

// The text of a citation, or '' when none of its sources is in the library.
export function citationText(library, cite, numbers, tr = t) {
  const parts = [];
  if (library.style === 'numeric') {
    for (const key of cite.keys) if (numbers.has(key)) parts.push(String(numbers.get(key)));
    if (!parts.length) return '';
    return `[${parts.join(', ')}${cite.locator ? ', ' + cite.locator : ''}]`;
  }
  for (const key of cite.keys) {
    const s = library.find(key);
    if (s) parts.push(`${citeAuthors(s, tr)} ${yearOf(s, tr)}`);
  }
  if (!parts.length) return '';
  return `(${parts.join('; ')}${cite.locator ? ', ' + cite.locator : ''})`;
}

// The numbers of the cited sources (in the order of their first citation) and the entries of
// the reference list: the cited sources, or all sources when nothing is cited yet.
export function referenceList(library, citeValues) {
  const numbers = new Map();
  for (const value of citeValues) {
    for (const key of parseCite(value).keys) {
      if (library.find(key) && !numbers.has(key)) numbers.set(key, numbers.size + 1);
    }
  }
  let entries = numbers.size ? [...numbers.keys()].map((k) => library.find(k)) : [...library.sources];
  if (library.style === 'author-year' || !numbers.size) {
    entries = entries.map((s, i) => [s, i]).sort((a, b) => {
      const x = sortKey(a[0]);
      const y = sortKey(b[0]);
      return x < y ? -1 : x > y ? 1 : a[1] - b[1];
    }).map(([s]) => s);
  }
  return { numbers, entries, numbered: library.style === 'numeric' && numbers.size > 0 };
}

// ---------------------------------------------------------------------------
// In the document
// ---------------------------------------------------------------------------

// Citations are edited as a whole (with the citation dialog), not letter by letter.
export function markCitations(root) {
  for (const span of root.querySelectorAll('span[data-cite]')) {
    span.classList.add('ws-cite');
    span.contentEditable = 'false';
  }
}

// Writes the text of all citations and the reference list again. Citations of sources that
// were removed from the library keep their text. Returns whether something changed.
export function updateDocument(root, library, tr = t) {
  const doc = root.ownerDocument;
  // A citation that was split (formatting inside it) is one citation: the first span gets the text.
  const spans = [];
  markCitations(root);
  for (const span of root.querySelectorAll('span[data-cite]')) {
    if (span.parentElement?.closest('span[data-cite]')) continue;
    const previous = spans[spans.length - 1];
    if (previous && previous.dataset.cite === span.dataset.cite) {
      previous.textContent += span.textContent;
      span.remove();
      continue;
    }
    spans.push(span);
  }
  const { numbers, entries, numbered } = referenceList(library, spans.map((s) => s.dataset.cite));
  let changed = false;
  for (const span of spans) {
    const text = citationText(library, parseCite(span.dataset.cite), numbers, tr);
    if (text && span.textContent !== text) {
      span.textContent = text;
      changed = true;
    }
  }

  // The reference list: the first run of marked paragraphs.
  const first = root.querySelector('[data-bibliography]');
  if (!first) return changed;
  const old = [first];
  for (let n = first.nextElementSibling; n && n.dataset.bibliography; n = n.nextElementSibling) old.push(n);
  const blocks = [];
  const make = () => {
    const p = doc.createElement('p');
    p.dataset.bibliography = '1';
    if (first.dataset.style) p.dataset.style = first.dataset.style;
    p.style.marginLeft = '24pt';
    p.style.textIndent = '-24pt';
    p.style.marginBottom = '6pt';
    blocks.push(p);
    return p;
  };
  if (!entries.length) make().textContent = tr(t('References'));
  for (const s of entries) {
    const p = make();
    if (numbered) p.append(`[${numbers.get(s.key)}] `);
    for (const run of entryRuns(s, tr)) {
      if (run.italic) p.append(Object.assign(doc.createElement('i'), { textContent: run.text }));
      else p.append(run.text);
    }
  }
  const same = old.length === blocks.length && old.every((b, i) => b.innerHTML === blocks[i].innerHTML);
  if (same) return changed;
  first.before(...blocks);
  for (const b of old) b.remove();
  return true;
}

// ---------------------------------------------------------------------------
// The library in .wsd/.txtp files
// ---------------------------------------------------------------------------

function xmlEscape(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/\n/g, '&#10;').replace(/\r/g, '&#13;').replace(/\t/g, '&#9;');
}

export function libraryToXml(library) {
  let out = `<library style="${library.style}">`;
  for (const s of library.sources) {
    out += `<source key="${xmlEscape(s.key)}" type="${s.type}"`;
    if (s.authors.length) out += ` authors="${xmlEscape(s.authors.join('\n'))}"`;
    if (s.editors.length) out += ` editors="${xmlEscape(s.editors.join('\n'))}"`;
    for (const f of FIELDS) if (s[f]) out += ` ${f}="${xmlEscape(s[f])}"`;
    out += '/>';
  }
  return out + '</library>';
}

// element: the parsed <library> element.
export function libraryFromElement(element) {
  const library = new Library([], element.getAttribute('style'));
  for (const node of element.children) {
    if (node.localName !== 'source') continue;
    const s = { key: node.getAttribute('key') || '', type: node.getAttribute('type') || 'other' };
    s.authors = (node.getAttribute('authors') || '').split('\n');
    s.editors = (node.getAttribute('editors') || '').split('\n');
    for (const f of FIELDS) s[f] = node.getAttribute(f) || '';
    library.set(s);
  }
  return library;
}

// ---------------------------------------------------------------------------
// BibTeX and RIS
// ---------------------------------------------------------------------------

const LATEX = [
  ['\\"a', 'ä'], ['\\"o', 'ö'], ['\\"u', 'ü'], ['\\"A', 'Ä'], ['\\"O', 'Ö'], ['\\"U', 'Ü'], ['\\ss', 'ß'],
  ["\\'e", 'é'], ['\\`e', 'è'], ['\\^e', 'ê'], ["\\'a", 'á'], ['\\`a', 'à'], ['\\^a', 'â'], ["\\'o", 'ó'],
  ['\\^o', 'ô'], ["\\'i", 'í'], ["\\'u", 'ú'], ['\\c c', 'ç'], ['\\c{c}', 'ç'], ['\\~n', 'ñ'], ['\\~a', 'ã'],
  ['\\~o', 'õ'], ["\\'E", 'É'], ['\\&', '&'], ['\\%', '%'], ['\\_', '_'], ['\\$', '$'], ['\\#', '#'],
];

function fromLatex(text) {
  for (const [latex, ch] of LATEX) text = text.split(latex).join(ch);
  return text.replace(/--/g, '\u2013')
    .replace(/\\(?:emph|textit|textbf|textsc|textrm|mkbibquote)\s*/g, '')
    .replace(/\\([A-Za-z]+)/g, '$1')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ').trim();
}

function toLatex(text) {
  return text.replace(/[{}]/g, '').replace(/&/g, '\\&').replace(/%/g, '\\%');
}

function splitNames(text) {
  return (text || '').split(/\s+and\s+/).map((n) => n.trim()).filter(Boolean);
}

export function parseBibTeX(text) {
  const sources = [];
  let pos = 0;
  while (sources.length < MAX_SOURCES) {
    pos = text.indexOf('@', pos);
    if (pos < 0) break;
    const openMatch = /[{(]/.exec(text.slice(pos));
    if (!openMatch) break;
    const open = pos + openMatch.index;
    const entryType = text.slice(pos + 1, open).trim().toLowerCase();
    let depth = 0;
    let end = open;
    for (; end < text.length; end += 1) {
      const ch = text[end];
      if (ch === '{' || ch === '(') depth += 1;
      else if ((ch === '}' || ch === ')') && --depth === 0) break;
    }
    const body = text.slice(open + 1, end);
    pos = end + 1;
    if (!entryType || ['string', 'comment', 'preamble'].includes(entryType)) continue;
    const comma = body.indexOf(',');
    const s = emptySource();
    s.key = (comma >= 0 ? body.slice(0, comma) : body).trim().slice(0, 64);
    const fields = new Map();
    let i = comma >= 0 ? comma + 1 : body.length;
    while (i < body.length) {
      const equals = body.indexOf('=', i);
      if (equals < 0) break;
      const name = body.slice(i, equals).trim().toLowerCase().replace(/,/g, '');
      let j = equals + 1;
      while (j < body.length && /\s/.test(body[j])) j += 1;
      let value;
      if (body[j] === '{') {
        let level = 0;
        let k = j;
        for (; k < body.length; k += 1) {
          if (body[k] === '{') level += 1;
          else if (body[k] === '}' && --level === 0) break;
        }
        value = body.slice(j + 1, k);
        i = k + 1;
      } else if (body[j] === '"') {
        let k = j + 1;
        let level = 0;
        for (; k < body.length; k += 1) {
          if (body[k] === '{') level += 1;
          else if (body[k] === '}') level -= 1;
          else if (body[k] === '"' && level <= 0) break;
        }
        value = body.slice(j + 1, k);
        i = k + 1;
      } else {
        let k = body.indexOf(',', j);
        if (k < 0) k = body.length;
        value = body.slice(j, k).trim();
        i = k;
      }
      while (i < body.length && /[\s,]/.test(body[i])) i += 1;
      if (name && fields.size < 100) fields.set(name, fromLatex(value).slice(0, 4000));
    }
    const f = (...names) => names.map((n) => fields.get(n)).find((v) => v) || '';
    s.type = entryType === 'article' ? 'article'
      : entryType === 'book' ? 'book'
        : ['incollection', 'inbook', 'inproceedings'].includes(entryType) ? 'chapter'
          : ['online', 'electronic', 'www'].includes(entryType) ? 'website'
            : entryType.endsWith('thesis') ? 'thesis'
              : ['techreport', 'report'].includes(entryType) ? 'report'
                : fields.has('url') ? 'website' : 'other';
    s.authors = splitNames(fields.get('author'));
    s.editors = splitNames(fields.get('editor'));
    s.title = f('title');
    s.container = f('journal', 'journaltitle', 'booktitle');
    s.publisher = f('publisher', 'school', 'institution');
    s.place = f('address', 'location');
    s.year = fields.get('year') || (fields.get('date') || '').slice(0, 4);
    s.volume = f('volume');
    s.issue = f('number', 'issue');
    s.pages = f('pages');
    s.url = f('url');
    s.accessed = f('urldate');
    s.doi = f('doi');
    s.isbn = f('isbn');
    s.note = f('note');
    sources.push(s);
  }
  return sources;
}

export function toBibTeX(sources) {
  const kinds = { book: 'book', article: 'article', chapter: 'incollection', website: 'online', thesis: 'phdthesis', report: 'techreport', other: 'misc' };
  let out = '';
  for (const s of sources) {
    out += `@${kinds[s.type] || 'misc'}{${s.key},\n`;
    const field = (name, value) => {
      if (value) out += `  ${name} = {${toLatex(value)}},\n`;
    };
    field('author', s.authors.join(' and '));
    field('editor', s.editors.join(' and '));
    field('title', s.title);
    field(s.type === 'article' ? 'journal' : 'booktitle', s.container);
    field(s.type === 'thesis' ? 'school' : s.type === 'report' ? 'institution' : 'publisher', s.publisher);
    field('address', s.place);
    field('year', s.year);
    field('volume', s.volume);
    field('number', s.issue);
    field('pages', s.pages.replace(/\u2013/g, '--'));
    field('url', s.url);
    field('urldate', s.accessed);
    field('doi', s.doi);
    field('isbn', s.isbn);
    field('note', s.note);
    out += '}\n\n';
  }
  return out;
}

export function parseRis(text) {
  const sources = [];
  let current = null;
  let startPage = '';
  let endPage = '';
  const types = { BOOK: 'book', JOUR: 'article', MGZN: 'article', CHAP: 'chapter', ELEC: 'website', WEB: 'website', THES: 'thesis', RPRT: 'report' };
  for (const raw of text.split(/\r?\n/)) {
    const m = /^([A-Z][A-Z0-9])  -\s?(.*)$/.exec(raw);
    if (!m) continue;
    const [, tag] = m;
    const value = m[2].trim().slice(0, 4000);
    if (tag === 'TY') {
      current = emptySource(types[value] || 'other');
      startPage = '';
      endPage = '';
      continue;
    }
    if (!current) continue;
    switch (tag) {
      case 'ER':
        current.pages = endPage ? `${startPage}\u2013${endPage}` : startPage;
        if (sources.length < MAX_SOURCES) sources.push(current);
        current = null;
        break;
      case 'AU': case 'A1': current.authors.push(value); break;
      case 'A2': case 'ED': current.editors.push(value); break;
      case 'TI': case 'T1': current.title = value; break;
      case 'T2': case 'JO': case 'JF': case 'BT': if (!current.container) current.container = value; break;
      case 'PB': current.publisher = value; break;
      case 'CY': current.place = value; break;
      case 'PY': case 'Y1': case 'DA': if (!current.year) current.year = value.slice(0, 4); break;
      case 'VL': current.volume = value; break;
      case 'IS': current.issue = value; break;
      case 'SP': startPage = value; break;
      case 'EP': endPage = value; break;
      case 'UR': current.url = value; break;
      case 'Y2': current.accessed = value; break;
      case 'DO': current.doi = value; break;
      case 'SN': current.isbn = value; break;
      case 'N1': current.note = value; break;
      default: break;
    }
  }
  return sources;
}

export function toRis(sources) {
  const kinds = { book: 'BOOK', article: 'JOUR', chapter: 'CHAP', website: 'ELEC', thesis: 'THES', report: 'RPRT', other: 'GEN' };
  let out = '';
  for (const s of sources) {
    out += `TY  - ${kinds[s.type] || 'GEN'}\n`;
    const tag = (name, value) => {
      if (value) out += `${name}  - ${value}\n`;
    };
    for (const a of s.authors) tag('AU', a);
    for (const e of s.editors) tag('A2', e);
    tag('TI', s.title);
    tag('T2', s.container);
    tag('PB', s.publisher);
    tag('CY', s.place);
    tag('PY', s.year);
    tag('VL', s.volume);
    tag('IS', s.issue);
    const pages = s.pages.split(/[\u2013-]+/);
    tag('SP', pages[0]);
    tag('EP', pages[1]);
    tag('UR', s.url);
    tag('Y2', s.accessed);
    tag('DO', s.doi);
    tag('SN', s.isbn);
    tag('N1', s.note);
    out += 'ER  - \n\n';
  }
  return out;
}

// Imports sources from a .bib or .ris text into a library; keys that are missing or already
// used get a new one. Returns the number of imported sources.
export function importSources(library, text, ext) {
  const sources = ext === 'ris' || (/^\s*TY {2}-/m.test(text) && ext !== 'bib') ? parseRis(text) : parseBibTeX(text);
  let count = 0;
  for (const s of sources) {
    if (!s.key || library.find(s.key)) s.key = library.uniqueKey(s);
    library.set(s);
    count += 1;
  }
  return count;
}
