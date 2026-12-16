// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Styles as in Word: paragraph styles ("Normal", "Heading 1".."Heading 6", "Title", "Subtitle",
// "Quote", "No Spacing", "Footnote Text", "Header", ...) and character styles ("Emphasis",
// "Strong", "Subtle Reference", ...), plus styles of one's own. The styles are turned into a style
// sheet for the document, so changing a style changes all its text.
// Paragraphs refer to a style by their element (h1..h6) or by data-style="<id>"; character styles
// are spans with data-style="<id>". Some styles also format parts that are no paragraphs of the
// text: "Footnote Text" and "Endnote Text" the notes, "Header" and "Footer" the header and
// footer, "Footnote Reference" the note marks and "Hyperlink" the links.

// CSS line height of single line spacing (100 %).
export const SINGLE_LINE = 1.2;

export const DEFAULT_FONT = 'Calibri, Carlito, "Segoe UI", Arial, sans-serif';
const HEADING_FONT = 'Calibri Light';

// All properties of a style with their neutral values.
//   type         'paragraph' or 'character'
//   quick        shown in the style gallery of the ribbon
//   right        right indent (pt); spacing: character spacing (pt)
//   border       '', 'bottom', 'top-bottom' or 'box'; borderColor; shading: background colour
//   contextual   no space between paragraphs of the same style
//   vertAlign    '', 'super' or 'sub' (character styles)
const BLANK = {
  id: '', name: '', type: 'paragraph', quick: false, headingLevel: 0, next: 'normal', family: '', size: 11, bold: false,
  italic: false, underline: false, color: '', align: 'left', before: 0, after: 8, lineHeight: 115, indent: 0, firstLine: 0,
  right: 0, spacing: 0, smallCaps: false, allCaps: false, border: '', borderColor: '', shading: '', contextual: false, vertAlign: '',
};
export const STYLE_KEYS = Object.keys(BLANK);

export function blankStyle(props = {}) {
  return { ...BLANK, ...props };
}

// The built-in styles in the order of Word's style gallery (quick styles first).
export function builtInStyles() {
  const para = (id, props) => blankStyle({ id, ...props });
  const char = (id, props) => blankStyle({ id, type: 'character', size: 0, after: 0, lineHeight: 100, ...props });
  const heading = (level, size, before, after) => para(`heading${level}`, {
    headingLevel: level, quick: level <= 2, size, bold: true, italic: level >= 4 && level % 2 === 0,
    color: level <= 2 ? '#1f3864' : '#2f5496', before, after, lineHeight: 100,
  });
  const single = { after: 0, lineHeight: 100 };
  return [
    para('normal', { quick: true }),
    para('noSpacing', { quick: true, ...single }),
    heading(1, 20, 18, 6), heading(2, 16, 14, 4), heading(3, 14, 12, 4),
    heading(4, 12, 10, 2), heading(5, 11, 8, 2), heading(6, 11, 8, 2),
    para('title', { quick: true, family: HEADING_FONT, size: 28, spacing: -0.5, ...single, contextual: true }),
    para('subtitle', { quick: true, color: '#5a5a5a', spacing: 0.75 }),
    char('subtleEmphasis', { quick: true, italic: true, color: '#404040' }),
    char('emphasis', { quick: true, italic: true }),
    char('intenseEmphasis', { quick: true, italic: true, color: '#4472c4' }),
    char('strong', { quick: true, bold: true }),
    para('quote', { quick: true, italic: true, color: '#404040', align: 'center', before: 10, after: 8, indent: 43.2, right: 43.2 }),
    para('intenseQuote', { quick: true, italic: true, color: '#4472c4', align: 'center', before: 18, after: 18, indent: 43.2, right: 43.2,
      border: 'top-bottom', borderColor: '#4472c4' }),
    char('subtleReference', { quick: true, smallCaps: true, color: '#5a5a5a' }),
    char('intenseReference', { quick: true, bold: true, smallCaps: true, color: '#4472c4', spacing: 0.25 }),
    char('bookTitle', { quick: true, bold: true, italic: true, spacing: 0.25 }),
    para('listParagraph', { quick: true, indent: 36, contextual: true }),
    para('caption', { italic: true, size: 9, color: '#44546a', after: 10, lineHeight: 100 }),
    para('footnoteText', { size: 10, ...single }),
    para('endnoteText', { size: 10, ...single }),
    para('header', { ...single }),
    para('footer', { ...single }),
    char('footnoteReference', { vertAlign: 'super' }),
    char('endnoteReference', { vertAlign: 'super' }),
    char('hyperlink', { color: '#0563c1', underline: true }),
  ];
}

const BUILT_IN_IDS = new Set(builtInStyles().map((s) => s.id));

export function isBuiltIn(id) {
  return BUILT_IN_IDS.has(id);
}

// Styles that are elements of their own (h1..h6) or the default (p): no data-style needed.
export function isElementStyle(id) {
  return id === 'normal' || /^heading[1-6]$/.test(id);
}

// Word's style ids (w:styleId) of the built-in styles.
export const WORD_STYLE_IDS = {
  normal: 'Normal', noSpacing: 'NoSpacing', title: 'Title', subtitle: 'Subtitle', subtleEmphasis: 'SubtleEmphasis',
  emphasis: 'Emphasis', intenseEmphasis: 'IntenseEmphasis', strong: 'Strong', quote: 'Quote', intenseQuote: 'IntenseQuote',
  subtleReference: 'SubtleReference', intenseReference: 'IntenseReference', bookTitle: 'BookTitle', listParagraph: 'ListParagraph',
  caption: 'Caption', footnoteText: 'FootnoteText', endnoteText: 'EndnoteText', header: 'Header', footer: 'Footer',
  footnoteReference: 'FootnoteReference', endnoteReference: 'EndnoteReference', hyperlink: 'Hyperlink',
  heading1: 'Heading1', heading2: 'Heading2', heading3: 'Heading3', heading4: 'Heading4', heading5: 'Heading5', heading6: 'Heading6',
};

// Word's English style names (w:name; also the names in RTF and ODT).
export const WORD_STYLE_NAMES = {
  normal: 'Normal', noSpacing: 'No Spacing', title: 'Title', subtitle: 'Subtitle', subtleEmphasis: 'Subtle Emphasis',
  emphasis: 'Emphasis', intenseEmphasis: 'Intense Emphasis', strong: 'Strong', quote: 'Quote', intenseQuote: 'Intense Quote',
  subtleReference: 'Subtle Reference', intenseReference: 'Intense Reference', bookTitle: 'Book Title', listParagraph: 'List Paragraph',
  caption: 'Caption', footnoteText: 'footnote text', endnoteText: 'endnote text', header: 'header', footer: 'footer',
  footnoteReference: 'footnote reference', endnoteReference: 'endnote reference', hyperlink: 'Hyperlink',
  heading1: 'heading 1', heading2: 'heading 2', heading3: 'heading 3', heading4: 'heading 4', heading5: 'heading 5', heading6: 'heading 6',
};

// Our id of a built-in style from a style id or name of Word or LibreOffice (any case and spacing).
export function builtInIdOf(name) {
  const key = String(name || '').toLowerCase().replace(/[\s_-]+/g, '');
  if (!key) return null;
  for (const [id, wordId] of Object.entries(WORD_STYLE_IDS)) {
    if (wordId.toLowerCase() === key || WORD_STYLE_NAMES[id].toLowerCase().replace(/\s+/g, '') === key) return id;
  }
  return { quotations: 'quote', footnote: 'footnoteText', endnote: 'endnoteText', standard: 'normal',
    internetlink: 'hyperlink', footnoteanchor: 'footnoteReference', endnoteanchor: 'endnoteReference', strongemphasis: 'strong',
    strong20emphasis: 'strong', internet20link: 'hyperlink', footnote20anchor: 'footnoteReference', endnote20anchor: 'endnoteReference',
    list20paragraph: 'listParagraph', no20spacing: 'noSpacing' }[key] ?? null;
}

export class StyleSet {
  constructor() {
    this.styles = builtInStyles();
  }

  get(id) {
    return this.styles.find((s) => s.id === id) || null;
  }

  set(style) {
    const i = this.styles.findIndex((s) => s.id === style.id);
    if (i >= 0) this.styles[i] = { ...this.styles[i], ...style };
    else this.styles.push(blankStyle(style));
  }

  remove(id) {
    if (!isBuiltIn(id)) this.styles = this.styles.filter((s) => s.id !== id);
  }

  isDefault() {
    return !this.changed().length;
  }

  // The styles that differ from the built-in ones (for saving).
  changed() {
    const defaults = new Map(builtInStyles().map((s) => [s.id, JSON.stringify(s)]));
    return this.styles.filter((s) => defaults.get(s.id) !== JSON.stringify(s));
  }

  reset() {
    this.styles = builtInStyles();
  }

  paragraphStyles() {
    return this.styles.filter((s) => s.type !== 'character');
  }

  // The paragraph style of a paragraph element.
  styleOf(block) {
    if (!block) return this.get('normal');
    const own = block.dataset?.style && this.get(block.dataset.style);
    if (own && own.type !== 'character') return own;
    const m = /^H([1-6])$/.exec(block.nodeName);
    return this.get(m ? `heading${m[1]}` : 'normal');
  }

  newId() {
    let n = 1;
    while (this.get(`custom${n}`)) n++;
    return `custom${n}`;
  }

  // CSS for the text (scope: its selector), and optionally for the notes, header and footer.
  css(scope, { notes = null, header = null, footer = null } = {}) {
    const rules = [];
    for (const s of this.styles) {
      const selectors = [];
      if (s.id === 'normal') selectors.push(`${scope} p`, `${scope} li`, `${scope} td`, `${scope} th`);
      else if (/^heading[1-6]$/.test(s.id)) selectors.push(`${scope} h${s.headingLevel}`);
      else selectors.push(`${scope} [data-style="${cssEscape(s.id)}"]`);
      // notes, header and footer: the font on the part, the paragraph format on its paragraphs
      const part = s.id === 'footnoteText' && notes ? `${notes} .ws-note-item:not([data-kind="end"])`
        : s.id === 'endnoteText' && notes ? `${notes} .ws-note-item[data-kind="end"]`
          : s.id === 'header' ? header : s.id === 'footer' ? footer : null;
      if (part) {
        const decl = styleDeclarations(s).split('; ');
        const font = decl.filter((d) => /^(font-|color|letter-spacing|text-transform)/.test(d));
        const para = decl.filter((d) => !font.includes(d));
        rules.push(`${part} {${font.join('; ')}}`, `${part} p {${para.join('; ')}}`);
      }
      if (s.id === 'hyperlink') selectors.push(`${scope} a`);
      if (s.id === 'footnoteReference') selectors.push(`${scope} sup.ws-note:not([data-kind="end"])`);
      if (s.id === 'endnoteReference') selectors.push(`${scope} sup.ws-note[data-kind="end"]`);
      rules.push(`${selectors.join(', ')} {${styleDeclarations(s)}}`);
      if (s.contextual && s.type !== 'character' && !/^heading/.test(s.id) && s.id !== 'normal') {
        // "Don't add space between paragraphs of the same style"
        const own = `[data-style="${cssEscape(s.id)}"]`;
        rules.push(`${scope} ${own}:has(+ ${own}) {margin-bottom: 0}`, `${scope} ${own} + ${own} {margin-top: 0}`);
      }
    }
    // List items and table cells take the font of "Normal" but not its paragraph spacing.
    rules.push(`${scope} li, ${scope} td, ${scope} th {margin-top: 0; margin-bottom: 0; text-indent: 0}`);
    rules.push(`${scope} li > p, ${scope} td > p:last-child, ${scope} th > p:last-child {margin-bottom: 0}`);
    // The text of the whole document follows "Normal".
    const normal = this.get('normal');
    rules.unshift(`${scope} {font-family: ${normal.family ? quoteFamily(normal.family) + ', ' : ''}${DEFAULT_FONT}; ` +
      `font-size: ${normal.size}pt; ${normal.color ? `color: ${normal.color};` : ''}}`);
    return rules.join('\n');
  }
}

// The CSS declarations of a style. Character styles only set what they change.
export function styleDeclarations(s) {
  const d = [];
  const character = s.type === 'character';
  if (s.family) d.push(`font-family: ${quoteFamily(s.family)}, ${DEFAULT_FONT}`);
  if (s.size || !character) d.push(`font-size: ${s.size || 11}pt`);
  if (!character || s.bold) d.push(`font-weight: ${s.bold ? 'bold' : 'normal'}`);
  if (!character || s.italic) d.push(`font-style: ${s.italic ? 'italic' : 'normal'}`);
  if (s.underline) d.push('text-decoration: underline');
  if (s.color) d.push(`color: ${s.color}`);
  if (s.spacing) d.push(`letter-spacing: ${s.spacing}pt`);
  if (s.smallCaps) d.push('font-variant: small-caps');
  if (s.allCaps) d.push('text-transform: uppercase');
  if (s.shading) d.push(`background-color: ${s.shading}`);
  if (character) {
    if (s.vertAlign) d.push(`vertical-align: ${s.vertAlign}`, `font-size: ${s.size ? `${s.size}pt` : 'smaller'}`);
    return d.join('; ');
  }
  d.push(`text-align: ${s.align || 'left'}`);
  d.push(`margin-top: ${s.before}pt`);
  d.push(`margin-bottom: ${s.after}pt`);
  d.push(`line-height: ${Math.round((s.lineHeight || 100) * SINGLE_LINE) / 100}`);
  if (s.indent) d.push(`margin-left: ${s.indent}pt`);
  if (s.right) d.push(`margin-right: ${s.right}pt`);
  if (s.firstLine) d.push(`text-indent: ${s.firstLine}pt`);
  if (s.border) {
    const line = `0.5pt solid ${s.borderColor || '#000000'}`;
    const sides = { bottom: ['bottom'], 'top-bottom': ['top', 'bottom'], box: ['top', 'right', 'bottom', 'left'] }[s.border] || [];
    for (const side of sides) d.push(`border-${side}: ${line}`, `padding-${side}: ${side === 'top' || side === 'bottom' ? 10 : 4}pt`);
  }
  return d.join('; ');
}

export function quoteFamily(family) {
  return `"${String(family).replace(/["\\<>;{}]/g, '')}"`;
}

function cssEscape(id) {
  return String(id).replace(/["\\]/g, '');
}
