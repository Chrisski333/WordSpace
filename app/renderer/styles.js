// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Paragraph styles: "Normal", "Heading 1".."Heading 6" and styles of one's own. The styles are
// turned into a style sheet for the document, so changing a style changes all its paragraphs.
// Paragraphs refer to a style by their element (h1..h6) or by data-style="<id>".

// CSS line height of single line spacing (100 %).
export const SINGLE_LINE = 1.2;

export const DEFAULT_FONT = 'Calibri, Carlito, "Segoe UI", Arial, sans-serif';

export function builtInStyles() {
  const heading = (level, size, before, after) => ({
    id: `heading${level}`, name: '', headingLevel: level, next: 'normal', family: '', size, bold: true,
    italic: level >= 4 && level % 2 === 0, underline: false, color: level <= 2 ? '#1f3864' : '#2f5496',
    align: 'left', before, after, lineHeight: 100, indent: 0, firstLine: 0,
  });
  return [
    { id: 'normal', name: '', headingLevel: 0, next: 'normal', family: '', size: 11, bold: false, italic: false,
      underline: false, color: '', align: 'left', before: 0, after: 8, lineHeight: 115, indent: 0, firstLine: 0 },
    heading(1, 20, 18, 6), heading(2, 16, 14, 4), heading(3, 14, 12, 4),
    heading(4, 12, 10, 2), heading(5, 11, 8, 2), heading(6, 11, 8, 2),
  ];
}

export function isBuiltIn(id) {
  return id === 'normal' || /^heading[1-6]$/.test(id);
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
    else this.styles.push(style);
  }

  remove(id) {
    if (!isBuiltIn(id)) this.styles = this.styles.filter((s) => s.id !== id);
  }

  isDefault() {
    const defaults = builtInStyles();
    return this.styles.length === defaults.length &&
      this.styles.every((s, i) => JSON.stringify(s) === JSON.stringify(defaults[i]));
  }

  reset() {
    this.styles = builtInStyles();
  }

  // The style of a paragraph element.
  styleOf(block) {
    if (!block) return this.get('normal');
    if (block.dataset?.style && this.get(block.dataset.style)) return this.get(block.dataset.style);
    const m = /^H([1-6])$/.exec(block.nodeName);
    return this.get(m ? `heading${m[1]}` : 'normal');
  }

  newId() {
    let n = 1;
    while (this.get(`custom${n}`)) n++;
    return `custom${n}`;
  }

  // CSS for the editor, the print document and exported HTML. scope: the selector of the text.
  css(scope) {
    const rules = [];
    for (const s of this.styles) {
      let selector;
      if (s.id === 'normal') selector = `${scope} p, ${scope} li, ${scope} td, ${scope} th`;
      else if (/^heading[1-6]$/.test(s.id)) selector = `${scope} h${s.headingLevel}`;
      else selector = `${scope} [data-style="${cssEscape(s.id)}"]`;
      rules.push(`${selector} {${styleDeclarations(s)}}`);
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

function styleDeclarations(s) {
  const d = [];
  if (s.family) d.push(`font-family: ${quoteFamily(s.family)}, ${DEFAULT_FONT}`);
  d.push(`font-size: ${s.size}pt`);
  d.push(`font-weight: ${s.bold ? 'bold' : 'normal'}`);
  d.push(`font-style: ${s.italic ? 'italic' : 'normal'}`);
  if (s.underline) d.push('text-decoration: underline');
  if (s.color) d.push(`color: ${s.color}`);
  d.push(`text-align: ${s.align || 'left'}`);
  d.push(`margin-top: ${s.before}pt`);
  d.push(`margin-bottom: ${s.after}pt`);
  d.push(`line-height: ${Math.round((s.lineHeight || 100) * SINGLE_LINE) / 100}`);
  if (s.indent) d.push(`margin-left: ${s.indent}pt`);
  if (s.firstLine) d.push(`text-indent: ${s.firstLine}pt`);
  return d.join('; ');
}

export function quoteFamily(family) {
  return `"${String(family).replace(/["\\<>;{}]/g, '')}"`;
}

function cssEscape(id) {
  return String(id).replace(/["\\]/g, '');
}
