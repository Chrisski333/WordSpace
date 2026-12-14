// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// The code view: source files (CSS, JavaScript, PHP, C, C++, C#, Rust, Python, Swift, XML, TeX)
// in a plain text editor with a fixed-width font, line numbers and syntax highlighting.
//
// The highlighter is a small hand written scanner, as in TextPAD. It reads each line from left to
// right and recognises comments, strings, numbers and words, which avoids the problem of
// overlapping patterns (a comment marker inside a string). It is not a full parser: it aims for
// readable colours, not for perfect accuracy. Line states: 0 = normal text; for code a state n > 0
// means "inside delimiter n-1" (a comment or string over several lines); for markup 1 = inside a
// comment, 2 = inside a tag.
//
// The editor is a <textarea> above a <pre> with the coloured text: the browser does the editing,
// the undo history and the spell checking is off.

import { el } from './ui.js';

// Texts above this size are not highlighted, so that typing stays fast.
const MAX_HIGHLIGHT = 2_000_000;

const EXTENSIONS = {
  css: 'css', js: 'js', mjs: 'js', cjs: 'js', php: 'php', c: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', h: 'cpp', hpp: 'cpp',
  hh: 'cpp', hxx: 'cpp', cs: 'cs', rs: 'rust', py: 'python', swift: 'swift', xml: 'xml', xsd: 'xml', xsl: 'xml',
  xslt: 'xml', svg: 'xml', tex: 'tex', ltx: 'tex', html: 'html', htm: 'html', xhtml: 'html',
};
const NAMES = {
  html: 'HTML', css: 'CSS', js: 'JavaScript', php: 'PHP', c: 'C', cpp: 'C++', cs: 'C#', rust: 'Rust', python: 'Python',
  swift: 'Swift', xml: 'XML', tex: 'TeX',
};

// The language of a file extension, or null if it is not a source file.
export function languageOf(extension) {
  return EXTENSIONS[String(extension || '').toLowerCase()] || null;
}

export function languageName(language) {
  return NAMES[language] || '';
}

// The extensions of the source files that open in the code view (HTML opens as a document).
export const CODE_EXTENSIONS = Object.keys(EXTENSIONS).filter((e) => EXTENSIONS[e] !== 'html');

const words = (text) => new Set(text.split(/\s+/).filter(Boolean));
const C_KEYWORDS = 'auto break case char const continue default do double else enum extern float for goto if inline int long ' +
  'register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while bool true false NULL';
const BLOCK_COMMENT = { start: '/*', end: '*/', comment: true };

function config(language) {
  const c = { keywords: new Set(), lower: false, lineComments: [], delimiters: [], quotes: '', hash: false, rustAttr: false,
    types: false, phpVars: false, css: false, tex: false, markup: false };
  switch (language) {
    case 'c':
      Object.assign(c, { keywords: words(C_KEYWORDS), lineComments: ['//'], delimiters: [BLOCK_COMMENT], quotes: '"\'', hash: true });
      break;
    case 'cpp':
      Object.assign(c, {
        keywords: words(`${C_KEYWORDS} alignas alignof and asm catch class concept constexpr const_cast decltype delete ` +
          'dynamic_cast explicit export friend mutable namespace new noexcept not nullptr operator or override private ' +
          'protected public reinterpret_cast requires static_assert static_cast template this throw try typeid typename ' +
          'using virtual final'),
        lineComments: ['//'], delimiters: [BLOCK_COMMENT], quotes: '"\'', hash: true, types: true,
      });
      break;
    case 'cs':
      Object.assign(c, {
        keywords: words('abstract as base bool break byte case catch char checked class const continue decimal default ' +
          'delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int ' +
          'interface internal is lock long namespace new null object operator out override params private protected public ' +
          'readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof ' +
          'uint ulong unchecked unsafe ushort using var virtual void volatile while async await record init get set'),
        lineComments: ['//'], delimiters: [BLOCK_COMMENT], quotes: '"\'', hash: true, types: true,
      });
      break;
    case 'rust':
      Object.assign(c, {
        keywords: words('as async await break const continue crate dyn else enum extern false fn for if impl in let loop ' +
          'match mod move mut pub ref return self Self static struct super trait true type unsafe use where while i8 i16 ' +
          'i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str'),
        // a single quote is also used for lifetimes
        lineComments: ['//'], delimiters: [BLOCK_COMMENT], quotes: '"', rustAttr: true, types: true,
      });
      break;
    case 'python':
      Object.assign(c, {
        keywords: words('False None True and as assert async await break class continue def del elif else except ' +
          'finally for from global if import in is lambda nonlocal not or pass raise return try while with yield self'),
        lineComments: ['#'], delimiters: [{ start: '"""', end: '"""' }, { start: "'''", end: "'''" }], quotes: '"\'',
      });
      break;
    case 'swift':
      Object.assign(c, {
        keywords: words('associatedtype class deinit enum extension fileprivate func import init inout internal let open ' +
          'operator private protocol public rethrows static struct subscript typealias var break case continue default ' +
          'defer do else fallthrough for guard if in repeat return switch where while as Any catch false is nil super self ' +
          'Self throw throws true try async await actor some'),
        lineComments: ['//'], delimiters: [BLOCK_COMMENT], quotes: '"', types: true,
      });
      break;
    case 'js':
      Object.assign(c, {
        keywords: words('async await break case catch class const continue debugger default delete do else export ' +
          'extends false finally for function if import in instanceof let new null of return super switch this throw ' +
          'true try typeof undefined var void while with yield'),
        // template literals may span several lines
        lineComments: ['//'], delimiters: [BLOCK_COMMENT, { start: '`', end: '`' }], quotes: '"\'',
      });
      break;
    case 'php':
      Object.assign(c, {
        keywords: words('abstract and array as break callable case catch class clone const continue declare default do ' +
          'echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile extends final finally fn for ' +
          'foreach function global if implements include include_once instanceof insteadof interface isset list match ' +
          'namespace new or print private protected public readonly require require_once return static switch throw ' +
          'trait try unset use var while xor yield true false null'),
        lower: true, lineComments: ['//', '#'], delimiters: [BLOCK_COMMENT], quotes: '"\'', phpVars: true,
      });
      break;
    case 'css':
      Object.assign(c, { delimiters: [BLOCK_COMMENT], quotes: '"\'', css: true });
      break;
    case 'tex':
      Object.assign(c, { lineComments: ['%'], tex: true });
      break;
    case 'html': case 'xml':
      c.markup = true;
      break;
    default:
      break;
  }
  return c;
}

const isLetter = (ch) => /\p{L}/u.test(ch);
const isDigit = (ch) => ch >= '0' && ch <= '9';
const isWordChar = (ch) => /[\p{L}\p{N}_]/u.test(ch);
const escapeHtml = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

// One line of code: returns [html, state at the end of the line].
function codeLine(text, state, c) {
  const parts = [];
  let plainFrom = 0;
  const mark = (from, to, cls) => {
    if (from > plainFrom) parts.push(escapeHtml(text.slice(plainFrom, from)));
    parts.push(`<span class="tk-${cls}">${escapeHtml(text.slice(from, to))}</span>`);
    plainFrom = to;
  };
  const length = text.length;
  let pos = 0;
  while (pos < length) {
    // inside a comment or string over several lines
    if (state > 0) {
      const d = c.delimiters[state - 1];
      const end = text.indexOf(d.end, pos);
      if (end < 0) {
        mark(pos, length, d.comment ? 'comment' : 'string');
        pos = length;
        break;
      }
      mark(pos, end + d.end.length, d.comment ? 'comment' : 'string');
      pos = end + d.end.length;
      state = 0;
      continue;
    }
    const ch = text[pos];
    if (/\s/.test(ch)) {
      pos++;
      continue;
    }
    // preprocessor lines and Rust attributes
    if (c.hash && ch === '#' && !text.slice(0, pos).trim()) {
      mark(pos, length, 'preprocessor');
      pos = length;
      break;
    }
    if (c.rustAttr && ch === '#' && (text[pos + 1] === '[' || text[pos + 1] === '!')) {
      const close = text.indexOf(']', pos);
      const stop = close < 0 ? length : close + 1;
      mark(pos, stop, 'preprocessor');
      pos = stop;
      continue;
    }
    // TeX commands (before comments, so that "\%" is not a comment) and inline maths
    if (c.tex && ch === '\\') {
      let stop = pos + 1;
      while (stop < length && isLetter(text[stop])) stop++;
      if (stop === pos + 1 && stop < length) stop++;
      else mark(pos, stop, 'keyword');
      pos = stop;
      continue;
    }
    if (c.tex && ch === '$') {
      const close = text.indexOf('$', pos + 1);
      const stop = close < 0 ? length : close + 1;
      mark(pos, stop, 'string');
      pos = stop;
      continue;
    }
    // line comments
    if (c.lineComments.some((m) => text.startsWith(m, pos))) {
      mark(pos, length, 'comment');
      pos = length;
      break;
    }
    // the start of a comment or string over several lines
    const di = c.delimiters.findIndex((d) => text.startsWith(d.start, pos));
    if (di >= 0) {
      const d = c.delimiters[di];
      const end = text.indexOf(d.end, pos + d.start.length);
      if (end < 0) {
        mark(pos, length, d.comment ? 'comment' : 'string');
        state = di + 1;
        pos = length;
      } else {
        mark(pos, end + d.end.length, d.comment ? 'comment' : 'string');
        pos = end + d.end.length;
      }
      continue;
    }
    // strings on one line
    if (c.quotes.includes(ch)) {
      let stop = pos + 1;
      while (stop < length && text[stop] !== ch) stop += text[stop] === '\\' ? 2 : 1;
      stop = Math.min(length, stop + 1);
      mark(pos, stop, 'string');
      pos = stop;
      continue;
    }
    // CSS: @rules and colours
    if (c.css && ch === '@') {
      let stop = pos + 1;
      while (stop < length && (isLetter(text[stop]) || text[stop] === '-')) stop++;
      mark(pos, stop, 'keyword');
      pos = stop;
      continue;
    }
    if (c.css && ch === '#' && pos + 1 < length && /[\p{L}\p{N}]/u.test(text[pos + 1])) {
      let stop = pos + 1;
      while (stop < length && /[\p{L}\p{N}]/u.test(text[stop])) stop++;
      mark(pos, stop, 'number');
      pos = stop;
      continue;
    }
    // numbers
    if (isDigit(ch) || (ch === '.' && isDigit(text[pos + 1] || ''))) {
      let stop = pos + 1;
      while (stop < length && (isWordChar(text[stop]) || text[stop] === '.')) stop++;
      mark(pos, stop, 'number');
      pos = stop;
      continue;
    }
    // words: keywords, types, variables, CSS properties
    const phpVar = c.phpVars && ch === '$';
    if (isLetter(ch) || ch === '_' || phpVar || (c.css && ch === '-')) {
      let stop = pos + 1;
      while (stop < length && (isWordChar(text[stop]) || (c.css && text[stop] === '-'))) stop++;
      const word = text.slice(pos, stop);
      if (phpVar) mark(pos, stop, 'variable');
      else if (c.css) {
        // a word followed by a single colon is a property name ("color: red")
        let next = stop;
        while (next < length && /\s/.test(text[next])) next++;
        if (text[next] === ':' && text[next + 1] !== ':') mark(pos, stop, 'property');
      } else if (c.keywords.has(c.lower ? word.toLowerCase() : word)) mark(pos, stop, 'keyword');
      else if (c.types && /\p{Lu}/u.test(word[0])) mark(pos, stop, 'type');
      pos = stop;
      continue;
    }
    pos++;
  }
  if (plainFrom < length) parts.push(escapeHtml(text.slice(plainFrom)));
  return [parts.join(''), state];
}

// One line of HTML or XML: tags, attributes, strings in tags and comments.
function markupLine(text, state) {
  const parts = [];
  let plainFrom = 0;
  const mark = (from, to, cls) => {
    if (from > plainFrom) parts.push(escapeHtml(text.slice(plainFrom, from)));
    parts.push(`<span class="tk-${cls}">${escapeHtml(text.slice(from, to))}</span>`);
    plainFrom = to;
  };
  const length = text.length;
  let expectName = false;
  let pos = 0;
  while (pos < length) {
    if (state === 1) {
      const end = text.indexOf('-->', pos);
      if (end < 0) {
        mark(pos, length, 'comment');
        pos = length;
        break;
      }
      mark(pos, end + 3, 'comment');
      pos = end + 3;
      state = 0;
      continue;
    }
    if (state === 0) {
      const open = text.indexOf('<', pos);
      if (open < 0) break;
      if (text.startsWith('<!--', open)) {
        const end = text.indexOf('-->', open + 4);
        if (end < 0) {
          mark(open, length, 'comment');
          state = 1;
          pos = length;
        } else {
          mark(open, end + 3, 'comment');
          pos = end + 3;
        }
        continue;
      }
      mark(open, open + 1, 'tag');
      pos = open + 1;
      state = 2;
      expectName = true;
      continue;
    }
    const ch = text[pos];
    if (ch === '>') {
      mark(pos, pos + 1, 'tag');
      pos++;
      state = 0;
    } else if (ch === '"' || ch === "'") {
      const close = text.indexOf(ch, pos + 1);
      const stop = close < 0 ? length : close + 1;
      mark(pos, stop, 'string');
      pos = stop;
    } else if (ch === '/' || ch === '?' || ch === '!') {
      mark(pos, pos + 1, 'tag');
      pos++;
    } else if (isLetter(ch) || ch === '_' || ch === ':') {
      let stop = pos + 1;
      while (stop < length && (isWordChar(text[stop]) || ':-.'.includes(text[stop]))) stop++;
      mark(pos, stop, expectName ? 'tag' : 'attribute');
      expectName = false;
      pos = stop;
    } else {
      pos++;
    }
  }
  if (plainFrom < length) parts.push(escapeHtml(text.slice(plainFrom)));
  return [parts.join(''), state];
}

// The text as HTML with coloured spans (class "tk-<kind>").
export function highlight(text, language) {
  if (!language || text.length > MAX_HIGHLIGHT) return escapeHtml(text);
  const c = config(language);
  const out = [];
  let state = 0;
  for (const line of text.split('\n')) {
    const [html, next] = c.markup ? markupLine(line, state) : codeLine(line, state, c);
    out.push(html);
    state = next;
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// The editor
// ---------------------------------------------------------------------------

export class CodeView extends EventTarget {
  constructor(host) {
    super();
    this.host = host;
    this.language = null;
    this.gutter = el('div', { class: 'code-gutter', 'aria-hidden': 'true' });
    this.pre = el('pre', { class: 'code-highlight', 'aria-hidden': 'true' });
    this.input = el('textarea', {
      class: 'code-input', spellcheck: 'false', wrap: 'off', autocapitalize: 'off', autocomplete: 'off', 'aria-label': 'Code',
    });
    this.area = el('div', { class: 'code-area' }, this.pre, this.input);
    host.append(this.gutter, this.area);
    this.lineCount = 0;
    this.pending = 0;
    this.input.addEventListener('input', () => {
      this.schedule();
      this.dispatchEvent(new Event('change'));
    });
    this.input.addEventListener('scroll', () => this.syncScroll());
    this.input.addEventListener('keydown', (e) => this.onKeyDown(e));
    for (const type of ['select', 'keyup', 'mouseup']) this.input.addEventListener(type, () => this.dispatchEvent(new Event('selection')));
  }

  get value() {
    return this.input.value;
  }

  // New content (resets the undo history of the text box).
  setText(text, language) {
    this.language = language;
    this.input.value = text;
    this.input.setSelectionRange(0, 0);
    this.render();
    this.input.scrollTop = 0;
    this.input.scrollLeft = 0;
    this.syncScroll();
  }

  focus() {
    this.input.focus({ preventScroll: true });
  }

  schedule() {
    if (this.pending) return;
    this.pending = requestAnimationFrame(() => {
      this.pending = 0;
      this.render();
    });
  }

  render() {
    const text = this.input.value;
    // a final line break needs a character after it, else the last line has no height
    this.pre.innerHTML = highlight(text, this.language) + '\n ';
    const lines = text.split('\n').length;
    if (lines !== this.lineCount) {
      this.lineCount = lines;
      const numbers = [];
      for (let i = 1; i <= lines; i++) numbers.push(i);
      this.gutter.textContent = numbers.join('\n');
      this.host.style.setProperty('--gutter-digits', String(String(lines).length));
    }
    this.syncScroll();
  }

  syncScroll() {
    this.pre.style.transform = `translate(${-this.input.scrollLeft}px, ${-this.input.scrollTop}px)`;
    this.gutter.style.transform = `translateY(${-this.input.scrollTop}px)`;
  }

  // Tab inserts spaces or a tab; Enter keeps the indentation of the line.
  onKeyDown(e) {
    const ta = this.input;
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      if (e.shiftKey) {
        this.outdent();
        return;
      }
      document.execCommand('insertText', false, '\t');
      return;
    }
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      const start = ta.selectionStart;
      const lineStart = ta.value.lastIndexOf('\n', start - 1) + 1;
      const indent = /^[ \t]*/.exec(ta.value.slice(lineStart, start))[0];
      e.preventDefault();
      document.execCommand('insertText', false, `\n${indent}`);
    }
  }

  outdent() {
    const ta = this.input;
    const start = ta.selectionStart;
    const lineStart = ta.value.lastIndexOf('\n', start - 1) + 1;
    const m = /^(\t| {1,4})/.exec(ta.value.slice(lineStart));
    if (!m) return;
    ta.setSelectionRange(lineStart, lineStart + m[0].length);
    document.execCommand('delete');
    const back = Math.max(lineStart, start - m[0].length);
    ta.setSelectionRange(back, back);
  }

  // Line and column of the cursor (1-based).
  cursor() {
    const ta = this.input;
    const before = ta.value.slice(0, ta.selectionStart);
    const line = before.split('\n').length;
    return { line, column: ta.selectionStart - before.lastIndexOf('\n') };
  }
}
