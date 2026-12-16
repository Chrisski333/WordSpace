// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// WordSpace: the main window. It connects the editor, the page view, the ribbon, the File view
// (backstage), the status bar and the file formats.

import { chooseLanguage, language, loadLanguage, t, plain } from './i18n.js';
import { el, icon, dialog, message, confirm, prompt, popupMenu, runFromMenu, toast, okCancel } from './ui.js';
import { Editor, placeCaret } from './editor.js';
import { PageView, PAPER_SIZES, defaultHeaderFooter, defaultPage } from './pages.js';
import { Ribbon, matchesShortcut } from './ribbon.js';
import { colorPalette, normalizeColor } from './colors.js';
import { DEFAULT_FONT, StyleSet, isBuiltIn, quoteFamily, SINGLE_LINE } from './styles.js';
import { CONTENT_CSS } from './content-css.js';
import { FormatError, parseTxtp, writeTxtp } from './formats/txtp.js';
import { Comments, CommentsPane, markSelection } from './comments.js';
import { GrammarChecker } from './grammar.js';
import { applyColumns, columnsDialog, equalColumns, isSection, narrowColumns, parseColumns, sectionOf } from './columns.js';
import { Library, makeCite, markCitations, parseCite, updateDocument as updateCitations } from './bibliography.js';
import { citationDialog, libraryDialog } from './bibliography-ui.js';
import { BULLET_LIBRARY, MAX_LEVELS, MULTILEVEL_LIBRARY, NUMBER_LIBRARY, cleanLevel, defaultLevel, definitionOf, formatListNumber, levelOf,
  continuedLists, markerText, promoteItem, demoteItem, setDefinition, setListLanguage, topList } from './lists.js';
import { bulletDialog, indentDialog, multilevelDialog, numberFormatDialog, numberingValueDialog } from './lists-ui.js';
import { AUDIO_EXTENSIONS, MAX_MEDIA_SIZE, MediaPlayer, MediaStore, VIDEO_EXTENSIONS, isVideoFile, posterOf } from './media.js';
import { CODE_EXTENSIONS, CodeView, languageName, languageOf } from './code.js';
import { exportTable as exportSheet } from './formats/sheet.js';
import { parseDocx } from './formats/docx-read.js';
import { writeDocx } from './formats/docx-write.js';
import { parseOdt } from './formats/odt-read.js';
import { writeOdt } from './formats/odt-write.js';
import { parseRtf } from './formats/rtf-read.js';
import { writeRtf } from './formats/rtf-write.js';
import { parseEpub, writeEpub } from './formats/epub.js';
import { parseDoc } from './formats/doc-read.js';
import { parseHtml, writeHtml } from './formats/html.js';
import { decodeText, hasFormatting, htmlToText, parseText } from './formats/text.js';
import { printHtml } from './print.js';
import * as tables from './tables.js';
import * as images from './images.js';
import { findAll, findNext, replaceRange, selectRange } from './find.js';
import {
  cropDialog, fontDialog, headerFooterOptionsDialog, insertTableDialog, noteOptionsDialog, pageSetupDialog, settingsDialog,
  shapeDialog, styleDialog, styleLabel,
} from './dialogs.js';
import { createMark, defaultNoteFormats, noteCss } from './notes.js';

const ws = window.ws;
const ZOOM_STEPS = [0.1, 0.25, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
const COMMON_FONTS = ['Arial', 'Calibri', 'Cambria', 'Candara', 'Carlito', 'Comic Sans MS', 'Consolas', 'Courier New',
  'DejaVu Sans', 'DejaVu Serif', 'Georgia', 'Helvetica', 'Liberation Sans', 'Liberation Serif', 'Noto Sans', 'Noto Serif',
  'Segoe UI', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana'];
const TEXT_EXTENSIONS = ['txt', 'md', 'csv', 'log', 'ini', 'json', 'xml', 'css', 'js', 'ts', 'c', 'h', 'cpp', 'hpp', 'cs',
  'rs', 'py', 'swift', 'php', 'java', 'tex', 'yml', 'yaml', 'sh'];

let info;
let settings;
let editor;
let view;
let ribbon;
let commands;
let commentsPane;
let grammar;
let codeView;
const comments = new Comments();
let styleElement;
let fonts = COMMON_FONTS;
const doc = {
  path: null, name: '', format: 'wsd', styles: new StyleSet(), extras: [], library: new Library(), media: new MediaStore(), lineEnding: null, kind: 'rich', language: null,
  codeModified: false,
};

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

async function main() {
  info = await ws.info();
  settings = await ws.getSettings();
  await loadLanguage(chooseLanguage(settings.language, info.systemLocale));
  setListLanguage((settings.spellLanguages || [])[0] || language());
  doc.name = t('Untitled');
  document.body.dataset.platform = info.platform;
  ws.setMenuLabels({
    cut: t('Cut'), copy: t('Copy'), paste: t('Paste'), selectAll: t('Select all'),
    addToDictionary: t('Add to dictionary'), noSuggestions: t('(No suggestions)'),
  });

  const editorRoot = el('div', { id: 'editor', class: 'ws-doc', role: 'textbox', 'aria-multiline': 'true' });
  editor = new Editor(editorRoot);
  editor.autoList = settings.autoList !== false;
  editorRoot.spellcheck = settings.spellcheck !== false;
  view = new PageView(document.getElementById('scroller'), editor);
  codeView = new CodeView(document.getElementById('code-view'));
  codeView.addEventListener('change', () => {
    if (!doc.codeModified) {
      doc.codeModified = true;
      updateTitle();
    }
    updateStatus();
  });
  codeView.addEventListener('selection', () => updatePageLabel());
  commentsPane = new CommentsPane(document.getElementById('comments-pane'), view.scroller, editor, comments, {
    author: commentAuthor, modified: () => markModified(true), locale: () => language(),
  });
  grammar = new GrammarChecker(editor.root, {
    enabled: () => editor.root.spellcheck && settings.grammar !== false && doc.kind !== 'code',
    language: (block) => block.closest('[lang]')?.getAttribute('lang') || (settings.spellLanguages || [])[0] || language(),
  });
  styleElement = el('style', { id: 'document-styles' });
  document.head.append(styleElement);
  applyStyles();

  commands = buildCommands();
  // In the code view only the commands for plain text work.
  for (const [id, c] of Object.entries(commands)) {
    if (CODE_COMMANDS.has(id)) continue;
    const { run, enabled } = c;
    c.run = (...args) => (doc.kind === 'code' ? undefined : run(...args));
    c.enabled = () => doc.kind !== 'code' && (enabled ? enabled() !== false : true);
  }
  buildRibbon();
  buildStatusBar();
  buildBackstage();
  buildFindBar();
  connectEvents();

  newDocument();
  view.setMode('print');
  setZoom(typeof settings.zoom === 'number' ? settings.zoom : 1);
  loadFonts();

  for (const p of await ws.ready()) await openPath(p);
  ws.onOpenPath((p) => openPath(p));
  ws.onCloseRequested(async () => {
    if (await maySaveFirst()) ws.confirmClose();
  });
  ws.onContextCommand((id) => commands[id]?.run());
  document.getElementById('app').hidden = false;
  editor.root.focus();
}

// The fonts of the system (Local Font Access); the common fonts if that is not available.
async function loadFonts() {
  try {
    if (!window.queryLocalFonts) return;
    const list = await window.queryLocalFonts();
    const families = [...new Set(list.map((f) => f.family))].filter(Boolean);
    if (families.length) {
      fonts = families.sort((a, b) => a.localeCompare(b));
      fillFontBox();
    }
  } catch {
    // keep the common fonts
  }
}

function applyStyles() {
  const normal = doc.styles.get('normal');
  styleElement.textContent = CONTENT_CSS + '\n' +
    doc.styles.css('#editor', { notes: '#notes-layer', header: '.sheet-header', footer: '.sheet-footer' }) + '\n' +
    noteCss('#editor', view.noteFormats) + '\n' +
    `#notes-layer { font-family: ${normal.family ? quoteFamily(normal.family) + ', ' : ''}${DEFAULT_FONT}; }`;
}

// ---------------------------------------------------------------------------
// Footnotes and endnotes
// ---------------------------------------------------------------------------

function insertNote(kind) {
  if (view.mode === 'read') return;
  if (!editor.hasFocusInside()) editor.focus();
  const mark = createMark(kind, '');
  editor.edit(() => {
    const r = editor.range();
    if (!r) return;
    r.deleteContents();
    r.insertNode(mark);
    const after = document.createRange();
    after.setStartAfter(mark);
    after.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(after);
  });
  if (!mark.isConnected) return;
  view.layoutNow();
  view.focusNote(mark);
}

async function noteOptions() {
  const result = await noteOptionsDialog(view.noteFormats);
  if (!result || (result.foot === view.noteFormats.foot && result.end === view.noteFormats.end)) return;
  view.noteFormats = result;
  applyStyles();
  view.layoutNow();
  markModified(true);
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function cmd(label, iconName, run, extra = {}) {
  return { label: plain(label), icon: iconName, run, ...extra };
}

function inTable() {
  return !!editor.currentCell();
}

function buildCommands() {
  const edit = (name) => () => editor.exec(name);
  const state = (name) => () => editor.queryState(name);
  const align = (value) => () => editor.setBlockStyle({ 'text-align': value === 'left' ? null : value });
  const isAlign = (value) => () => {
    const s = editor.styleAtCursor();
    if (!s?.block) return value === 'left';
    const current = getComputedStyle(s.block).textAlign;
    return current === value || (value === 'left' && (current === 'start' || current === 'left'));
  };
  const tableCmd = (fn) => () => {
    const cell = editor.currentCell();
    if (!cell) {
      message(t('Table'), t('Place the cursor in a table first.'));
      return;
    }
    editor.edit(() => fn(cell));
  };
  const imageCmd = (fn) => async () => {
    const img = editor.currentImage();
    if (!img) {
      message(t('Picture'), t('Click an image first.'));
      return;
    }
    editor.history.record();
    await fn(img);
    editor.changed('command');
    editor.history.record(true);
    view.schedule();
  };

  return {
    newDoc: cmd(t('New'), 'new', () => newDocumentAsk(), { shortcut: 'Mod+N' }),
    open: cmd(t('Open...'), 'open', () => openDialog(), { shortcut: 'Mod+O' }),
    save: cmd(t('Save'), 'save', () => save(false), { shortcut: 'Mod+S' }),
    saveAs: cmd(t('Save as...'), 'saveas', () => save(true), { shortcut: 'Mod+Shift+S' }),
    exportPdf: cmd(t('Export as PDF...'), 'pdf', () => exportPdf()),
    print: cmd(t('Print...'), 'printer', () => printDocument(), { shortcut: 'Mod+P' }),
    settings: cmd(t('Settings...'), 'settings', () => openSettings()),
    about: cmd(t('About WordSpace'), 'about', () => about()),
    quit: cmd(t('Quit'), 'quit', () => window.close()),

    undo: cmd(t('Undo'), 'undo', () => (doc.kind === 'code' ? codeCommand('undo') : editor.undo()),
      { shortcut: 'Mod+Z', enabled: () => doc.kind === 'code' || editor.history.canUndo() }),
    redo: cmd(t('Redo'), 'redo', () => (doc.kind === 'code' ? codeCommand('redo') : editor.redo()),
      { shortcut: 'Mod+Y', enabled: () => doc.kind === 'code' || editor.history.canRedo() }),
    cut: cmd(t('Cut'), 'cut', () => (doc.kind === 'code' ? codeCommand('cut') : (editor.focus(), document.execCommand('cut'))), { shortcut: 'Mod+X' }),
    copy: cmd(t('Copy'), 'copy', () => (doc.kind === 'code' ? codeCommand('copy') : (editor.focus(), document.execCommand('copy'))), { shortcut: 'Mod+C' }),
    paste: cmd(t('Paste'), 'paste', () => pasteFromClipboard(), { shortcut: 'Mod+V' }),
    selectAll: cmd(t('Select all'), 'selectall', () => (doc.kind === 'code' ? codeCommand('selectAll')
      : (editor.focus(), document.execCommand('selectAll'))), { shortcut: 'Mod+A' }),

    bold: cmd(t('Bold'), 'bold', edit('bold'), { checked: state('bold'), shortcut: 'Mod+B' }),
    italic: cmd(t('Italic'), 'italic', edit('italic'), { checked: state('italic'), shortcut: 'Mod+I' }),
    underline: cmd(t('Underline'), 'underline', edit('underline'), { checked: state('underline'), shortcut: 'Mod+U' }),
    strike: cmd(t('Strikethrough'), 'strike', edit('strikeThrough'), { checked: state('strikeThrough') }),
    subscript: cmd(t('Subscript'), 'subscript', edit('subscript'), { checked: state('subscript') }),
    superscript: cmd(t('Superscript'), 'superscript', edit('superscript'), { checked: state('superscript') }),
    smallCaps: cmd(t('Small caps'), 'smallcaps', () => toggleInline('font-variant', 'small-caps', 'normal'),
      { checked: () => currentStyle()?.fontVariantCaps === 'small-caps' }),
    kerning: cmd(t('Kerning'), 'kerning', () => toggleInline('font-kerning', 'none', 'auto', true),
      { checked: () => currentStyle()?.fontKerning !== 'none' }),
    spacing: cmd(t('Character spacing...'), 'spacing', () => characterSpacing()),
    fontDialog: cmd(t('Font...'), 'fontdialog', () => openFontDialog(), { shortcut: 'Mod+D' }),
    textColor: cmd(t('Font color'), 'textcolor', () => editor.setInlineStyle('color', lastTextColor)),
    highlight: cmd(t('Highlight'), 'highlight', () => editor.setInlineStyle('background-color', lastHighlight)),

    alignLeft: cmd(t('Align left'), 'alignleft', align('left'), { checked: isAlign('left'), shortcut: 'Mod+L' }),
    alignCenter: cmd(t('Center'), 'aligncenter', align('center'), { checked: isAlign('center'), shortcut: 'Mod+E' }),
    alignRight: cmd(t('Align right'), 'alignright', align('right'), { checked: isAlign('right'), shortcut: 'Mod+R' }),
    alignJustify: cmd(t('Justify'), 'alignjustify', align('justify'), { checked: isAlign('justify'), shortcut: 'Mod+J' }),
    bullets: cmd(t('Bulleted list'), 'bullets', edit('insertUnorderedList'), { checked: state('insertUnorderedList') }),
    numbers: cmd(t('Numbered list'), 'numbers', edit('insertOrderedList'), { checked: state('insertOrderedList') }),
    indentMore: cmd(t('Increase indent'), 'indentmore', () => editor.indent(1)),
    indentLess: cmd(t('Decrease indent'), 'indentless', () => editor.indent(-1)),

    viewRead: cmd(t('Read'), 'read', () => setView('read'), { checked: () => view.mode === 'read' }),
    viewPrint: cmd(t('Print layout'), 'print', () => setView('print'), { checked: () => view.mode === 'print' }),
    viewWeb: cmd(t('Web layout'), 'web', () => setView('web'), { checked: () => view.mode === 'web' }),
    viewOutline: cmd(t('Outline view'), 'outline', () => setView('outline'), { checked: () => view.mode === 'outline' }),
    zoomIn: cmd(t('Zoom in'), 'zoomin', () => stepZoom(1), { shortcut: 'Mod+Plus' }),
    zoomOut: cmd(t('Zoom out'), 'zoomout', () => stepZoom(-1), { shortcut: 'Mod+Minus' }),
    zoomReset: cmd(t('100 %'), 'zoom', () => setZoom(1)),
    fitWidth: cmd(t('Page width'), 'fitwidth', () => fitWidth()),
    find: cmd(t('Find'), 'find', () => showFind(false), { shortcut: 'Mod+F' }),
    replace: cmd(t('Replace'), 'find', () => showFind(true), { shortcut: 'Mod+H' }),

    pageBreak: cmd(t('Page break'), 'pagebreak', () => editor.insertPageBreak(), { shortcut: 'Mod+Enter' }),
    table: cmd(t('Insert table...'), 'table', () => insertTable()),
    image: cmd(t('Insert image...'), 'image', () => insertImage()),
    shape: cmd(t('Shape...'), 'shape', () => insertShape()),
    media: cmd(t('Audio or video...'), 'media', () => insertMedia(), { tip: t('Insert audio or video') }),
    playMedia: cmd(t('Play'), 'play', () => playMedia(editor.currentImage()), {
      enabled: () => !!doc.media.get(editor.currentImage()?.dataset.media),
    }),
    link: cmd(t('Link...'), 'web', () => insertLink(), { shortcut: 'Mod+K' }),
    header: cmd(t('Header'), 'header', () => editHeaderFooter('header')),
    footer: cmd(t('Footer'), 'footer', () => editHeaderFooter('footer')),
    pageNumber: cmd(t('Page number'), 'pagenumber', () => pageNumberMenu()),
    hfOptions: cmd(t('Options...'), 'settings', () => headerFooterOptions()),
    toc: cmd(t('Table of contents'), 'toc', () => insertToc()),
    sources: cmd(t('Manage sources'), 'sources', () => manageSources(), { tip: t('Add, edit, import and export the sources of this document') }),
    citation: cmd(t('Insert citation'), 'citation', () => insertCitation(), { tip: t('Cites one or more sources at the cursor') }),
    bibliography: cmd(t('Bibliography'), 'bibliography', () => insertBibliography(), { tip: t('Inserts the list of the cited sources') }),
    updateBibliography: cmd(t('Update citations'), 'updatefields', () => refreshCitations(true)),
    footnote: cmd(t('Footnote'), 'footnote', () => insertNote('foot'), { shortcut: 'Mod+Alt+F' }),
    endnote: cmd(t('Endnote'), 'endnote', () => insertNote('end'), { shortcut: 'Mod+Alt+D' }),
    noteOptions: cmd(t('Note numbering...'), 'noteoptions', () => noteOptions()),

    pageSetup: cmd(t('Page setup...'), 'pagesetup', () => pageSetup()),
    portrait: cmd(t('Portrait'), 'portrait', () => setOrientation('portrait'), { checked: () => view.page.orientation === 'portrait' }),
    landscape: cmd(t('Landscape'), 'landscape', () => setOrientation('landscape'), { checked: () => view.page.orientation === 'landscape' }),

    rowAbove: cmd(t('Row above'), 'rowabove', tableCmd((c) => tables.insertRow(c, false))),
    rowBelow: cmd(t('Row below'), 'rowbelow', tableCmd((c) => {
      const next = tables.insertRow(c, true);
      if (next) placeCaret(next, true);
    })),
    columnLeft: cmd(t('Column left'), 'colleft', tableCmd((c) => tables.insertColumn(c, false))),
    columnRight: cmd(t('Column right'), 'colright', tableCmd((c) => tables.insertColumn(c, true))),
    deleteRow: cmd(t('Delete row'), 'deleterow', tableCmd((c) => tables.deleteRow(c))),
    deleteColumn: cmd(t('Delete column'), 'deletecol', tableCmd((c) => tables.deleteColumn(c))),
    merge: cmd(t('Merge cells'), 'merge', () => mergeCells()),
    split: cmd(t('Split cell'), 'split', tableCmd((c) => tables.splitCell(c))),
    columnWidth: cmd(t('Column width...'), 'colwidth', () => columnWidth()),
    rowHeight: cmd(t('Row height...'), 'rowheight', () => rowHeight()),
    cellColor: cmd(t('Cell color...'), 'cellcolor', () => cellColor()),
    borderColor: cmd(t('Border color...'), 'bordercolor', () => borderColor()),
    borderWidth: cmd(t('Border width...'), 'borderwidth', () => borderWidth()),
    alignTop: cmd(t('Align top'), 'valigntop', tableCmd((c) => tables.setCellStyle(selectedCells(c), { 'vertical-align': 'top' }))),
    alignMiddle: cmd(t('Align center vertically'), 'valignmiddle', tableCmd((c) => tables.setCellStyle(selectedCells(c), { 'vertical-align': 'middle' }))),
    alignBottom: cmd(t('Align bottom'), 'valignbottom', tableCmd((c) => tables.setCellStyle(selectedCells(c), { 'vertical-align': 'bottom' }))),
    repeatHeader: cmd(t('Repeat header rows'), 'headerrow', tableCmd((c) => tables.toggleHeaderRows(c)), {
      tip: t('Repeats the rows from the top of the table to the row of the cursor at the top of every page'),
      checked: () => !!editor.currentCell()?.closest('table')?.tHead,
    }),
    exportTable: cmd(t('Export table...'), 'exporttable', () => exportTable()),

    rotateLeft: cmd(t('Rotate left'), 'rotateleft', imageCmd((img) => images.rotate(img, false))),
    rotateRight: cmd(t('Rotate right'), 'rotateright', imageCmd((img) => images.rotate(img, true))),
    flipH: cmd(t('Flip horizontally'), 'fliph', imageCmd((img) => images.flip(img, true))),
    flipV: cmd(t('Flip vertically'), 'flipv', imageCmd((img) => images.flip(img, false))),
    crop: cmd(t('Crop image...'), 'crop', imageCmd(async (img) => {
      const result = await cropDialog();
      if (result) await images.crop(img, result);
    })),
    imageSize: cmd(t('Size...'), 'pagesize', imageCmd(async (img) => {
      const cm = await prompt(t('Picture size'), t('Width in centimetres:'), (img.width / (96 / 2.54)).toFixed(2),
        { type: 'number', min: 0.1, max: 100, step: 0.1 });
      if (cm) {
        img.setAttribute('width', String(Math.round(cm * 96 / 2.54)));
        img.removeAttribute('height');
      }
    })),

    readAloud: cmd(t('Read aloud'), 'readaloud', () => readAloud(), {
      tip: t('Reads the selected text, or the text from the cursor on, aloud'), shortcut: 'Mod+Alt+Space',
      checked: () => speechSynthesis.speaking,
    }),
    spelling: cmd(t('Spelling and grammar'), 'spelling', () => toggleSpelling(), {
      tip: t('Marks spelling (red) and grammar (blue) issues while you type'), checked: () => editor.root.spellcheck,
    }),
    wordCount: cmd(t('Word count'), 'properties', () => wordCount()),
    newComment: cmd(t('New comment'), 'comment', () => newComment(), {
      tip: t('Adds a comment to the selected text'), shortcut: 'Mod+Alt+M',
    }),
    deleteComment: cmd(t('Delete comment'), 'commentdelete', () => {
      if (commentsPane.active) commentsPane.delete(commentsPane.active);
    }, { enabled: () => !!commentsPane.active }),
    prevComment: cmd(t('Previous comment'), 'commentprev', () => stepComment(-1)),
    nextComment: cmd(t('Next comment'), 'commentnext', () => stepComment(1)),
    showComments: cmd(t('Show comments'), 'comments', () => showComments(!commentsPane.visible), {
      checked: () => commentsPane.visible,
    }),
  };
}

function currentStyle() {
  return editor.styleAtCursor()?.style || null;
}

function toggleInline(property, on, off, inverted = false) {
  const style = currentStyle();
  const value = style?.getPropertyValue(property);
  const active = inverted ? value !== on : value === on || (property === 'font-variant' && style?.fontVariantCaps === on);
  editor.setInlineStyle(property, inverted ? (active ? on : off) : (active ? off : on));
}

// ---------------------------------------------------------------------------
// Ribbon
// ---------------------------------------------------------------------------

let fontBox;
let sizeBox;
let lineSpacingBox;
let styleGallery;
let spaceBeforeBox;
let spaceAfterBox;

function buildRibbon() {
  ribbon = new Ribbon(document.getElementById('ribbon'), commands);
  const fileButton = el('button', {
    type: 'button', class: 'ribbon-tab file-tab', onclick: () => showBackstage(true),
  }, t('File'));
  ribbon.tabRow.firstChild.append(fileButton);

  fontBox = el('select', { class: 'rb-font', title: t('Font'), onchange: () => {
    editor.setInlineStyle('font-family', fontBox.value ? quoteFamily(fontBox.value) : '');
    editor.focus();
  } });
  sizeBox = el('input', { class: 'rb-size', title: t('Size'), list: 'font-sizes', type: 'text', inputmode: 'decimal',
    onchange: () => {
      const n = parseFloat(sizeBox.value.replace(',', '.'));
      if (Number.isFinite(n) && n >= 1 && n <= 1638) editor.setInlineStyle('font-size', `${n}pt`);
      editor.focus();
    },
    onkeydown: (e) => { if (e.key === 'Enter') sizeBox.dispatchEvent(new Event('change')); } });
  const sizes = el('datalist', { id: 'font-sizes' }, [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 28, 36, 48, 72].map((s) => el('option', { value: s })));
  document.body.append(sizes);
  fillFontBox();
  lineSpacingBox = el('select', { class: 'rb-linespacing', title: t('Line spacing'), onchange: () => {
    const pct = Number(lineSpacingBox.value);
    editor.setBlockStyle({ 'line-height': String(Math.round(pct * SINGLE_LINE) / 100) });
    editor.focus();
  } }, [100, 115, 150, 200, 250, 300].map((p) => el('option', { value: p }, `${p} %`)));
  const lineSpacingIcon = el('span', { class: 'rb-inline-icon', title: t('Line spacing') }, icon('linespacing', 16));

  const multiLevel = {
    menu: () => multiLevelMenu(),
    icon: 'multilevel', label: t('Multilevel list'), large: false,
  };

  styleGallery = el('div', { class: 'style-gallery' });
  fillStyleGallery();
  const moreStyles = el('button', { type: 'button', class: 'rb-button rb-small style-more', title: t('More styles'),
    onmousedown: (e) => e.preventDefault(), onclick: () => popupMenu(moreStyles, styleMenu()) }, icon('chevrondown', 16));

  textColorButton = ribbon.colorButton('textColor', (anchor) => chooseTextColor(anchor));
  textColorButton.setColor(lastTextColor);
  highlightButton = ribbon.colorButton('highlight', (anchor) => chooseHighlight(anchor));
  highlightButton.setColor(lastHighlight);
  ribbon.addTab('home', t('Home'), [
    { label: t('Undo'), items: [{ rows: [['undo'], ['redo']] }] },
    { label: t('Clipboard'), items: ['paste', { small: ['cut', 'copy', 'selectAll'] }] },
    { label: t('Font'), items: [{ rows: [[fontBox, sizeBox, 'spacing', 'fontDialog'],
      ['bold', 'italic', 'underline', 'strike', 'subscript', 'superscript', 'smallCaps', 'kerning', textColorButton.node, highlightButton.node]] }] },
    { label: t('Paragraph'), items: [{ rows: [[ribbon.splitButton('bullets', () => bulletMenu()), ribbon.splitButton('numbers', () => numberMenu()), ribbon.item(multiLevel), 'indentLess', 'indentMore', lineSpacingIcon, lineSpacingBox],
      ['alignLeft', 'alignCenter', 'alignRight', 'alignJustify']] }] },
    { label: t('Styles'), items: [styleGallery, moreStyles] },
    { label: t('Edit'), items: [{ small: ['find', 'replace'] }] },
  ]);

  ribbon.addTab('insert', t('Insert'), [
    { label: t('Pages'), items: ['pageBreak'] },
    { label: t('Tables'), items: ['table'] },
    { label: t('Illustrations'), items: ['image', 'shape', 'media'] },
    { label: t('Links'), items: ['link'] },
    { label: t('Header and footer'), items: ['header', 'footer', 'pageNumber', { small: ['hfOptions'] }] },
  ]);

  ribbon.addTab('references', t('References'), [
    { label: t('Table of contents'), items: ['toc'] },
    { label: t('Footnotes'), items: ['footnote', 'endnote', { small: ['noteOptions'] }] },
    { label: t('Citations and bibliography'), items: ['citation', 'sources', 'bibliography', { small: ['updateBibliography'] }] },
  ]);

  spaceBeforeBox = el('input', { type: 'number', class: 'rb-spacing', min: 0, max: 500, step: 1, title: t('Space before'),
    onchange: () => editor.setBlockStyle({ 'margin-top': `${Number(spaceBeforeBox.value) || 0}pt` }) });
  spaceAfterBox = el('input', { type: 'number', class: 'rb-spacing', min: 0, max: 500, step: 1, title: t('Space after'),
    onchange: () => editor.setBlockStyle({ 'margin-bottom': `${Number(spaceAfterBox.value) || 0}pt` }) });
  const marginPresets = [
    [t('Margins: Normal'), { left: 25, top: 25, right: 25, bottom: 20 }],
    [t('Margins: Narrow'), { left: 12.7, top: 12.7, right: 12.7, bottom: 12.7 }],
    [t('Margins: Medium'), { left: 19.1, top: 25.4, right: 19.1, bottom: 25.4 }],
    [t('Margins: Wide'), { left: 50.8, top: 25.4, right: 50.8, bottom: 25.4 }],
  ];
  ribbon.addTab('layout', t('Layout'), [
    { label: t('Page setup'), items: [
      { menu: () => [...marginPresets.map(([label, margins]) => ({ label, run: () => setPage({ margins }) })),
        { separator: true }, { label: t('Margins: Custom...'), run: () => pageSetup() }], icon: 'margins', label: t('Margins') },
      { menu: () => [
        { label: t('Portrait'), icon: 'portrait', checked: view.page.orientation === 'portrait', run: () => setOrientation('portrait') },
        { label: t('Landscape'), icon: 'landscape', checked: view.page.orientation === 'landscape', run: () => setOrientation('landscape') },
      ], icon: 'portrait', label: t('Orientation') },
      { menu: () => [...Object.keys(PAPER_SIZES).map((k) => ({
        label: k === 'Letter' ? t('US Letter') : k === 'Legal' ? 'US Legal' : t(`DIN ${k}`), checked: view.page.size === k,
        run: () => setPage({ size: k }),
      })), { separator: true }, { label: t('Custom...'), run: () => pageSetup() }], icon: 'pagesize', label: t('Size') },
      { menu: () => {
        const current = currentColumns();
        const same = (def) => def.count === current.count && def.widths.every((w, i) => Math.abs(w - current.widths[i]) < 0.1);
        return [
          [t('One'), equalColumns(1)], [t('Two'), equalColumns(2)], [t('Three'), equalColumns(3)], [t('Four'), equalColumns(4)],
          [t('Left'), narrowColumns('left')], [t('Right'), narrowColumns('right')],
        ].map(([label, def]) => ({ label, checked: same(def), run: () => setColumns(def, 'section') }))
          .concat([{ separator: true }, { label: t('More columns...'), run: () => moreColumns() }]);
      }, icon: 'columns', label: t('Columns') },
      'pageSetup',
    ] },
    { label: t('Paragraph'), items: [{ rows: [
      [el('span', { class: 'rb-inline-icon', title: t('Space before') }, icon('spacebefore', 16)), spaceBeforeBox, el('span', { class: 'rb-unit' }, 'pt')],
      [el('span', { class: 'rb-inline-icon', title: t('Space after') }, icon('spaceafter', 16)), spaceAfterBox, el('span', { class: 'rb-unit' }, 'pt')],
    ] }] },
  ]);

  ribbon.addTab('review', t('Review'), [
    { label: t('Proofing'), items: ['spelling', 'wordCount'] },
    { label: t('Comments'), items: ['newComment', { small: ['deleteComment', 'prevComment', 'nextComment'] }, 'showComments'] },
    { label: t('Speech'), items: ['readAloud'] },
  ]);

  ribbon.addTab('view', t('View'), [
    { label: t('Views'), items: ['viewRead', 'viewPrint', 'viewWeb', 'viewOutline'] },
    { label: t('Zoom'), items: ['zoomReset', { small: ['zoomIn', 'zoomOut', 'fitWidth'] }] },
  ]);

  ribbon.addTab('table', t('Table'), [
    { label: t('Rows and columns'), items: ['rowAbove', { small: ['rowBelow', 'columnLeft', 'columnRight'] }, { small: ['deleteRow', 'deleteColumn'] }] },
    { label: t('Merge'), items: [{ small: ['merge', 'split'] }] },
    { label: t('Cell size'), items: [{ small: ['columnWidth', 'rowHeight'] }] },
    { label: t('Borders and shading'), items: [{ small: ['cellColor', 'borderColor', 'borderWidth'] }] },
    { label: t('Alignment'), items: [{ small: ['alignTop', 'alignMiddle', 'alignBottom'] }, 'repeatHeader'] },
    { label: t('Data'), items: ['exportTable'] },
  ], { contextual: true });

  ribbon.addTab('picture', t('Picture'), [
    { label: t('Arrange'), items: [
      { menu: () => [
        ['inline', t('In line with text'), 'wrapinline'], ['left', t('Left, text on the right'), 'wrapleft'],
        ['right', t('Right, text on the left'), 'wrapright'],
        ['behind', t('Behind text'), 'wrapbehind'], ['front', t('In front of text'), 'wrapfront'],
      ].map(([mode, label, iconName]) => ({
        label, icon: iconName, checked: (editor.currentImage()?.dataset.wrap || 'inline') === mode, run: () => setImageWrap(mode),
      })), icon: 'wrap', label: t('Wrap text') },
      { small: ['rotateLeft', 'rotateRight'] }, { small: ['flipH', 'flipV'] }] },
    { label: t('Media'), items: ['playMedia'] },
    { label: t('Picture size'), items: ['crop', 'imageSize'] },
  ], { contextual: true });

  for (const id of ['save', 'undo', 'redo']) ribbon.addQuick(id);
  ribbon.addCollapseButton();
  ribbon.select('home');
}

function fillFontBox() {
  if (!fontBox) return;
  const current = fontBox.value;
  fontBox.replaceChildren(...fonts.map((f) => el('option', { value: f, style: { fontFamily: quoteFamily(f) } }, f)));
  if (current) fontBox.value = current;
}

function styleSample(style, max = 15) {
  const sample = el('span', { class: 'style-sample', style: {
    fontFamily: style.family ? `${quoteFamily(style.family)}, ${DEFAULT_FONT}` : '', fontWeight: style.bold ? 'bold' : 'normal',
    fontStyle: style.italic ? 'italic' : 'normal', color: style.color || '',
    fontSize: style.size ? `${Math.min(max, Math.max(9, style.size * 0.75))}pt` : '',
    fontVariant: style.smallCaps ? 'small-caps' : '', textTransform: style.allCaps ? 'uppercase' : '',
    textDecoration: style.underline ? 'underline' : '',
  } }, 'AaBbCc');
  return sample;
}

function applyStyle(style) {
  if (style.type === 'character') editor.applyCharacterStyle(style.id);
  else editor.applyParagraphStyle(style);
  syncRibbon();
}

function styleButton(style, inMenu = false) {
  const button = el('button', {
    type: 'button', class: 'style-button', title: styleLabel(style),
    onmousedown: (e) => e.preventDefault(),
    onclick: () => (inMenu ? runFromMenu(() => applyStyle(style)) : applyStyle(style)),
  }, styleSample(style), el('span', { class: 'style-name' }, styleLabel(style)));
  button.dataset.style = style.id;
  return button;
}

// The style gallery: the quick styles as in Word (the menu shows them all).
function fillStyleGallery() {
  styleGallery.replaceChildren();
  for (const style of doc.styles.styles.filter((s) => s.quick).slice(0, 6)) styleGallery.append(styleButton(style));
}

function styleMenu() {
  const grid = el('div', { class: 'style-gallery style-gallery-full' }, doc.styles.styles.filter((s) => s.quick).map((s) => styleButton(s, true)));
  const items = [{ element: grid }, { separator: true }];
  const current = doc.styles.styleOf(editor.styleAtCursor()?.block);
  const others = doc.styles.styles.filter((s) => !s.quick);
  if (others.length) {
    items.push({ label: t('More styles'), run: () => popupMenu(document.querySelector('.style-more') || document.body, others.map((style) => ({
      label: styleLabel(style) + (style.type === 'character' ? '  a' : '  ¶'), run: () => applyStyle(style),
      style: { fontWeight: style.bold ? 'bold' : 'normal', fontStyle: style.italic ? 'italic' : 'normal', color: style.color || '' },
    }))) });
  }
  items.push({ label: t('Create a style from the selection...'), run: () => newStyleFromSelection() });
  items.push({ label: t('Modify style...'), run: () => modifyStyle() });
  items.push({ label: t('Clear character style'), run: () => editor.applyCharacterStyle('') });
  items.push({ label: t('Delete style'), enabled: current && !isBuiltIn(current.id), run: () => deleteStyle(current) });
  return items;
}

async function newStyleFromSelection() {
  const block = editor.styleAtCursor()?.block;
  const cs = block ? getComputedStyle(block) : null;
  const base = doc.styles.styleOf(block);
  const style = {
    ...base, id: doc.styles.newId(), name: t('Style %1', doc.styles.styles.filter((s) => !isBuiltIn(s.id)).length + 1), headingLevel: 0,
    next: 'normal', quick: true,
  };
  if (cs) {
    style.size = Math.round(parseFloat(cs.fontSize) * 0.75 * 2) / 2;
    style.bold = Number(cs.fontWeight) >= 600;
    style.italic = cs.fontStyle === 'italic';
    style.align = ['center', 'right', 'justify'].includes(cs.textAlign) ? cs.textAlign : 'left';
  }
  const result = await styleDialog(style, doc.styles, true, fonts);
  if (!result) return;
  doc.styles.set(result);
  stylesChanged();
  applyStyle(doc.styles.get(result.id));
}

async function modifyStyle() {
  const style = doc.styles.styleOf(editor.styleAtCursor()?.block);
  const result = await styleDialog(style, doc.styles, false, fonts);
  if (!result) return;
  editor.history.record();
  doc.styles.set(result);
  stylesChanged();
  markModified();
}

async function deleteStyle(style) {
  if (!await confirm(t('Delete style'), t('Delete the style "%1"? Its paragraphs get the style "Normal".', styleLabel(style)))) return;
  editor.edit(() => {
    for (const p of editor.root.querySelectorAll(`[data-style="${CSS.escape(style.id)}"]`)) {
      if (p.nodeName === 'SPAN' && p.attributes.length === 1) p.replaceWith(...p.childNodes);
      else delete p.dataset.style;
    }
  });
  doc.styles.remove(style.id);
  stylesChanged();
}

function stylesChanged() {
  applyStyles();
  fillStyleGallery();
  view.schedule();
  markModified();
}

// ---------------------------------------------------------------------------
// Lists (as in Word)
// ---------------------------------------------------------------------------

function listArea() {
  return editor.currentArea() || editor.root;
}

// The list items of the selection; with "create", the paragraphs become a list first.
function selectedListItems(create = null) {
  let items = editor.selectedItems();
  if (!items.length && create) {
    document.execCommand(create === 'bullet' ? 'insertUnorderedList' : 'insertOrderedList');
    items = editor.selectedItems();
  }
  return items;
}

// The list and level at the cursor: {top, level, levels} (null outside lists).
function listAtCursor() {
  const li = editor.selectedItems()[0];
  if (!li) return null;
  const area = listArea();
  const top = topList(li, area);
  return top ? { li, top, level: levelOf(li, area), levels: definitionOf(top) } : null;
}

// Changes the levels of the selected items: change(level, index, levels) -> new level.
function changeListLevels(kind, change) {
  editor.edit(() => {
    const area = listArea();
    const groups = new Map();
    for (const li of selectedListItems(kind)) {
      const top = topList(li, area);
      if (!top) continue;
      if (!groups.has(top)) groups.set(top, new Set());
      groups.get(top).add(levelOf(li, area));
    }
    for (const [top, used] of groups) {
      const levels = definitionOf(top);
      for (const l of used) levels[l] = cleanLevel(change(levels[l], l, levels), l);
      applyDefinition(top, levels, area);
    }
  });
}

// The selected items become paragraphs again.
function removeList() {
  editor.edit(() => {
    const area = listArea();
    for (const li of selectedListItems().reverse()) {
      let node = li;
      for (let i = 0; i < MAX_LEVELS + 1 && node?.nodeName === 'LI'; i++) node = promoteItem(node, area);
    }
  });
}

function setItemsLevel(target) {
  editor.edit(() => {
    const area = listArea();
    for (const li of selectedListItems()) {
      let level = levelOf(li, area);
      for (let i = 0; i < MAX_LEVELS && level < target; i++, level++) demoteItem(li, area);
      for (let i = 0; i < MAX_LEVELS && level > target; i++, level--) promoteItem(li, area);
    }
  });
}

function listLevelMenu(anchor) {
  const info = listAtCursor();
  const levels = info?.levels || Array.from({ length: MAX_LEVELS }, (_, l) => defaultLevel(l));
  popupMenu(anchor, levels.map((l, i) => ({
    label: `${t('Level %1').replace('%1', String(i + 1))}   ${markerText(levels, i, levels.map((x) => x.start))}`,
    checked: info?.level === i,
    run: () => setItemsLevel(i),
  })));
}

function ribbonAnchor(id) {
  return document.querySelector(`.rb-split[data-command="${id}"]`) || document.body;
}

function bulletMenu() {
  const info = listAtCursor();
  const current = info && info.levels[info.level].format === 'bullet' ? info.levels[info.level] : null;
  const items = [{ element: el('div', { class: 'popup-note' }, t('Bullet library')) }];
  const grid = el('div', { class: 'list-library' });
  grid.append(el('button', { type: 'button', class: 'list-library-item none', onmousedown: (e) => e.preventDefault(), onclick: () => runFromMenu(removeList) }, t('None')));
  for (const b of BULLET_LIBRARY) {
    const node = el('button', {
      type: 'button', class: 'list-library-item' + (current && current.text === b.text ? ' checked' : ''),
      onmousedown: (e) => e.preventDefault(),
      onclick: () => runFromMenu(() => changeListLevels('bullet', (old) => ({ ...old, format: 'bullet', text: b.text, font: b.font, picture: '' }))),
    }, b.text);
    if (b.font) node.style.fontFamily = `"${b.font}"`;
    grid.append(node);
  }
  items.push({ element: grid });
  // as in Word: the bullets of the document that are not in the library (own symbols, pictures)
  const own = documentBullets().filter((b) => b.picture || !BULLET_LIBRARY.some((x) => x.text === b.text && x.font === b.font));
  if (own.length) {
    const docGrid = el('div', { class: 'list-library' });
    for (const b of own) {
      const node = el('button', {
        type: 'button', class: 'list-library-item' + (current && current.text === b.text && current.picture === b.picture ? ' checked' : ''),
        onmousedown: (e) => e.preventDefault(),
        onclick: () => runFromMenu(() => changeListLevels('bullet', (old) => ({ ...old, format: 'bullet', text: b.text, font: b.font, color: b.color, picture: b.picture }))),
      }, b.picture ? el('img', { src: b.picture, class: 'list-library-picture', alt: '' }) : b.text);
      if (b.font) node.style.fontFamily = `"${b.font}"`;
      if (b.color) node.style.color = b.color;
      docGrid.append(node);
    }
    items.push({ element: el('div', { class: 'popup-note' }, t('Document bullets')) }, { element: docGrid });
  }
  items.push({ separator: true });
  items.push({ label: t('Change list level'), enabled: !!info, run: () => listLevelMenu(ribbonAnchor('bullets')) });
  items.push({ label: t('Define new bullet...'), run: () => defineBullet() });
  return items;
}

function numberMenu() {
  const info = listAtCursor();
  const current = info && info.levels[info.level].format !== 'bullet' ? info.levels[info.level] : null;
  const items = [{ element: el('div', { class: 'popup-note' }, t('Numbering library')) }];
  const grid = el('div', { class: 'list-library numbers' });
  grid.append(el('button', { type: 'button', class: 'list-library-item none', onmousedown: (e) => e.preventDefault(), onclick: () => runFromMenu(removeList) }, t('None')));
  for (const n of NUMBER_LIBRARY) {
    const sample = [1, 2, 3].map((k) => n.text.replace('%1', formatListNumber(k, n.format))).join('\n');
    const level = info?.level ?? 0;
    const checked = current && current.format === n.format && current.text === n.text.replace('%1', `%${level + 1}`);
    grid.append(el('button', {
      type: 'button', class: 'list-library-item' + (checked ? ' checked' : ''),
      onmousedown: (e) => e.preventDefault(),
      onclick: () => runFromMenu(() => changeListLevels('number', (old, l) => ({ ...old, format: n.format, text: n.text.replace('%1', `%${l + 1}`), font: old.format === 'bullet' ? '' : old.font }))),
    }, sample));
  }
  items.push({ element: grid }, { separator: true });
  items.push({ label: t('Change list level'), enabled: !!info, run: () => listLevelMenu(ribbonAnchor('numbers')) });
  items.push({ label: t('Define new number format...'), run: () => defineNumberFormat() });
  items.push({ label: t('Set numbering value...'), enabled: !!info, run: () => setNumberingValue() });
  return items;
}

function multiLevelMenu() {
  const items = [{ element: el('div', { class: 'popup-note' }, t('List library')) }];
  for (const [cls, label] of [['ml-legal', '1. / 1.1. / 1.1.1.'], ['ml-outline', '1. / a) / i)'], ['ml-classic', 'I. / A. / 1. / a) / i)'], ['ml-bullets', '• / o / ▪']]) {
    items.push({ label, run: () => setMultiLevel(cls) });
  }
  items.push({ separator: true });
  items.push({ label: t('Change list level'), enabled: !!listAtCursor(), run: () => listLevelMenu(document.querySelector('.rb-menu[title="' + CSS.escape(t('Multilevel list')) + '"]') || document.body) });
  items.push({ label: t('Define new multilevel list...'), run: () => defineMultilevel() });
  return items;
}

function setMultiLevel(cls) {
  const levels = Array.from({ length: MAX_LEVELS }, (_, l) => cleanLevel({ ...defaultLevel(l, cls === 'ml-bullets'), ...MULTILEVEL_LIBRARY[cls](l) }, l));
  editor.edit(() => {
    const area = listArea();
    const tops = new Set(selectedListItems(cls === 'ml-bullets' ? 'bullet' : 'number').map((li) => topList(li, area)).filter(Boolean));
    for (const top of tops) applyDefinition(top, levels, area);
  });
}

// A definition for a list and the lists that continue it.
function applyDefinition(top, levels, area) {
  for (const list of continuedLists(top, area)) setDefinition(list, levels);
}

// The different bullets used in the lists of the document.
function documentBullets() {
  const seen = new Map();
  for (const top of listArea().querySelectorAll('[data-list]')) {
    for (const l of definitionOf(top)) {
      if (l.format !== 'bullet') continue;
      const key = `${l.text}|${l.font}|${l.color}|${l.picture.length}:${l.picture.slice(-32)}`;
      if (!seen.has(key) && seen.size < 12) seen.set(key, l);
    }
  }
  return [...seen.values()];
}

async function defineBullet() {
  const info = listAtCursor();
  const level = info?.level ?? 0;
  const base = info?.levels[level] || defaultLevel(level, true);
  const result = await bulletDialog(base, level, { pickPicture: pickBulletPicture });
  if (result) {
    changeListLevels('bullet', (old) => ({ ...old, format: 'bullet', text: result.text, font: result.font, color: result.color,
      align: result.align, picture: result.picture }));
  }
}

// A picture for a bullet: the chosen image as a small PNG (at most 64 pixels).
async function pickBulletPicture() {
  const file = await ws.pickFile([{ name: plain(t('Insert image')), extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'] }]);
  if (!file) return null;
  const ext = file.name.split('.').pop().toLowerCase();
  const type = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif', bmp: 'bmp', webp: 'webp', svg: 'svg+xml' }[ext] || 'png';
  const url = URL.createObjectURL(new Blob([file.data], { type: `image/${type}` }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 64 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round((img.naturalWidth || 16) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || 16) * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } catch {
    message(t('Define new bullet'), t('The picture could not be read.'));
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function defineNumberFormat() {
  const info = listAtCursor();
  const level = info?.level ?? 0;
  const levels = info?.levels || Array.from({ length: MAX_LEVELS }, (_, l) => defaultLevel(l));
  const result = await numberFormatDialog(levels, level);
  if (!result) return;
  changeListLevels('number', (old, l) => (l === level || !info ? { ...old, ...result, pos: old.pos, indent: old.indent, follow: old.follow,
    text: result.text.replace(`%${level + 1}`, `%${l + 1}`) } : old));
}

async function defineMultilevel() {
  const info = listAtCursor();
  const levels = info?.levels || Array.from({ length: MAX_LEVELS }, (_, l) => defaultLevel(l));
  const result = await multilevelDialog(levels, info?.level ?? 0);
  if (!result) return;
  editor.edit(() => {
    const area = listArea();
    const kind = result[0].format === 'bullet' ? 'bullet' : 'number';
    const tops = new Set(selectedListItems(kind).map((li) => topList(li, area)).filter(Boolean));
    for (const top of tops) applyDefinition(top, result, area);
  });
}

async function adjustListIndents() {
  const info = listAtCursor();
  if (!info) return;
  const result = await indentDialog(info.levels[info.level]);
  if (result) changeListLevels(null, (old, l) => (l === info.level ? { ...old, ...result } : old));
}

// The number of an item as the list counts it now (from the drawn number).
function currentNumber(info) {
  const def = info.levels[info.level];
  if (def.format === 'bullet' || def.format === 'none') return def.start;
  const items = [...info.top.querySelectorAll('li')].filter((li) => levelOf(li, listArea()) === info.level && li.hasAttribute('data-marker'));
  let n = def.start;
  for (const li of items) {
    if (li.hasAttribute('value')) n = Number(li.getAttribute('value'));
    if (li === info.li) return n;
    n++;
  }
  return def.start;
}

// The list from an item on as a list of its own (a top-level item); returns the new list.
function splitListAt(li) {
  const list = li.parentElement;
  if (!li.previousElementSibling) return list;
  const rest = list.cloneNode(false);
  rest.removeAttribute('start');
  rest.removeAttribute('data-continue');
  for (let n = li; n;) {
    const next = n.nextSibling;
    rest.append(n);
    n = next;
  }
  list.after(rest);
  return rest;
}

function restartNumbering(value = null) {
  const info = listAtCursor();
  if (!info) return;
  editor.edit(() => {
    const start = value ?? info.levels[info.level].start;
    if (info.level === 0 && info.li.parentElement === info.top) {
      const list = splitListAt(info.li);
      list.removeAttribute('data-continue');
      if (start !== info.levels[0].start) list.setAttribute('start', String(start));
      else list.removeAttribute('start');
      info.li.removeAttribute('value');
    } else {
      info.li.setAttribute('value', String(start));
    }
  });
}

function continueNumbering() {
  const info = listAtCursor();
  if (!info) return;
  editor.edit(() => {
    info.li.removeAttribute('value');
    if (info.level === 0 && info.li.parentElement === info.top && !info.li.previousElementSibling) {
      info.top.setAttribute('data-continue', '');
      info.top.removeAttribute('start');
    }
  });
}

async function setNumberingValue() {
  const info = listAtCursor();
  if (!info) return;
  const first = info.level === 0 && !info.li.previousElementSibling;
  const result = await numberingValueDialog(currentNumber(info), first);
  if (!result) return;
  if (result.mode === 'continue') continueNumbering();
  else restartNumbering(result.value);
}

// The context menu of list items.
function listMenu(event) {
  const li = event.target.closest?.('li');
  if (!li || !editor.areaOf(li)) return false;
  event.preventDefault();
  const anchor = { getBoundingClientRect: () => new DOMRect(event.clientX, event.clientY, 0, 0) };
  popupMenu(anchor, [
    { label: t('Adjust list indents...'), run: () => adjustListIndents() },
    { separator: true },
    { label: t('Restart at 1'), run: () => restartNumbering() },
    { label: t('Continue numbering'), run: () => continueNumbering() },
    { label: t('Set numbering value...'), run: () => setNumberingValue() },
  ]);
  return true;
}

// Mirrors the format at the cursor into the ribbon.
function syncRibbon() {
  ribbon.update();
  const info2 = editor.styleAtCursor();
  if (!info2) return;
  const cs = info2.style;
  if (document.activeElement !== fontBox) {
    const family = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim();
    if (family && ![...fontBox.options].some((o) => o.value === family)) fontBox.append(el('option', { value: family }, family));
    fontBox.value = family;
  }
  if (document.activeElement !== sizeBox) sizeBox.value = String(Math.round(parseFloat(cs.fontSize) * 0.75 * 2) / 2);
  const block = info2.block;
  if (block) {
    const bs = getComputedStyle(block);
    const lh = parseFloat(bs.lineHeight) / parseFloat(bs.fontSize) / SINGLE_LINE * 100;
    const nearest = [100, 115, 150, 200, 250, 300].reduce((a, b) => (Math.abs(b - lh) < Math.abs(a - lh) ? b : a));
    if (document.activeElement !== lineSpacingBox) lineSpacingBox.value = String(nearest);
    if (document.activeElement !== spaceBeforeBox) spaceBeforeBox.value = String(Math.round(parseFloat(bs.marginTop) * 0.75));
    if (document.activeElement !== spaceAfterBox) spaceAfterBox.value = String(Math.round(parseFloat(bs.marginBottom) * 0.75));
    const style = doc.styles.styleOf(block);
    for (const b of styleGallery.children) b.classList.toggle('checked', b.dataset.style === style?.id);
  }
  ribbon.showContextual('table', inTable());
  ribbon.showContextual('picture', !!editor.currentImage());
  updateContextMenu();
}

function updateContextMenu() {
  const items = [];
  if (inTable()) {
    for (const id of ['rowAbove', 'rowBelow', 'columnLeft', 'columnRight', 'deleteRow', 'deleteColumn', 'merge', 'split']) {
      items.push({ id, label: commands[id].label });
    }
  }
  ws.setContextExtra(items);
}

// ---------------------------------------------------------------------------
// Status bar, views and zoom
// ---------------------------------------------------------------------------

let pageLabel;
let wordsLabel;
let zoomSlider;
let zoomLabel;

function buildStatusBar() {
  const bar = document.getElementById('statusbar');
  pageLabel = el('span', { class: 'sb-item' });
  wordsLabel = el('button', { type: 'button', class: 'sb-item sb-link', onclick: () => wordCount() });
  const viewButtons = el('div', { class: 'sb-views' }, ['viewRead', 'viewPrint', 'viewWeb', 'viewOutline'].map((id) => {
    const c = commands[id];
    const b = el('button', { type: 'button', class: 'sb-button', title: c.label, onclick: () => { c.run(); syncRibbon(); } }, icon(c.icon, 16));
    b.dataset.view = id;
    return b;
  }));
  zoomSlider = el('input', { type: 'range', min: 10, max: 500, step: 1, class: 'sb-zoom', title: t('Zoom'),
    oninput: () => setZoom(Number(zoomSlider.value) / 100) });
  zoomLabel = el('button', { type: 'button', class: 'sb-item sb-link', onclick: async () => {
    const z = await prompt(t('Zoom'), t('Zoom') + ' (%)', Math.round(view.zoom * 100), { type: 'number', min: 10, max: 500 });
    if (z) setZoom(z / 100);
  } });
  bar.append(pageLabel, wordsLabel, el('div', { class: 'sb-spacer' }), viewButtons,
    el('button', { type: 'button', class: 'sb-button', title: t('Zoom out'), onclick: () => stepZoom(-1) }, icon('zoomout', 16)),
    zoomSlider,
    el('button', { type: 'button', class: 'sb-button', title: t('Zoom in'), onclick: () => stepZoom(1) }, icon('zoomin', 16)),
    zoomLabel);
}

let statusTimer = 0;
function updateStatus() {
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    if (doc.kind === 'code') {
      const text = codeView.value;
      wordsLabel.textContent = [t('Lines: %1', codeView.lineCount.toLocaleString(language())),
        t('Characters: %1', text.length.toLocaleString(language())), languageName(codeView.language)].filter(Boolean).join('   ');
      updatePageLabel();
      return;
    }
    const words = countWords(editor.plainText());
    wordsLabel.textContent = t('Words: %1', words.toLocaleString(language()));
    updatePageLabel();
  }, 200);
}

function updatePageLabel() {
  if (doc.kind === 'code') {
    const c = codeView.cursor();
    pageLabel.textContent = t('Line %1, column %2', c.line, c.column);
    return;
  }
  const r = editor.range() || editor.lastRange;
  const page = editor.hasFocusInside() && r ? view.pageOf(r.startContainer) : view.visiblePage();
  pageLabel.textContent = view.printLayout ? t('Page %1 of %2', page + 1, view.pageCount) : '';
}

export function countWords(text) {
  const m = text.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu);
  return m ? m.length : 0;
}

// Formatted text or source code (code view): the code view has only the View tab.
function setKind(kind) {
  doc.kind = kind;
  const code = kind === 'code';
  document.body.dataset.kind = kind;
  document.getElementById('scroller').hidden = code;
  document.getElementById('code-view').hidden = !code;
  if (code) {
    document.getElementById('outline-pane').hidden = true;
    commentsPane.show(false);
    grammar.clear();
    hideFind();
    ribbon.select('view');
  } else {
    document.getElementById('outline-pane').hidden = view.mode !== 'outline';
    if (ribbon.current === 'view') ribbon.select('home');
  }
  ribbon.update();
}

// Commands that work in the code view (the others format text).
const CODE_COMMANDS = new Set(['newDoc', 'open', 'save', 'saveAs', 'settings', 'about', 'quit', 'undo', 'redo', 'cut', 'copy',
  'paste', 'selectAll', 'zoomIn', 'zoomOut', 'zoomReset', 'find', 'replace']);

function setView(mode) {
  view.setMode(mode);
  document.getElementById('outline-pane').hidden = mode !== 'outline';
  if (mode === 'outline') buildOutline();
  for (const b of document.querySelectorAll('.sb-views button')) {
    b.classList.toggle('checked', b.dataset.view === `view${mode[0].toUpperCase()}${mode.slice(1)}`);
  }
  ribbon.update();
  updateStatus();
}

function setZoom(zoom) {
  const z = Math.min(5, Math.max(0.1, zoom));
  document.getElementById('code-view').style.setProperty('--code-zoom', String(z));
  view.setZoom(z);
  zoomSlider.value = String(Math.round(z * 100));
  zoomLabel.textContent = `${Math.round(z * 100)} %`;
  clearTimeout(setZoom.timer);
  setZoom.timer = setTimeout(() => ws.setSettings({ zoom: z }), 500);
}

function stepZoom(direction) {
  const z = view.zoom;
  const next = direction > 0 ? ZOOM_STEPS.find((s) => s > z + 0.001) : [...ZOOM_STEPS].reverse().find((s) => s < z - 0.001);
  if (next) setZoom(next);
}

function fitWidth() {
  const g = view.geometry();
  setZoom((view.scroller.clientWidth - 48) / g.W);
}

function buildOutline() {
  const pane = document.getElementById('outline-pane');
  const headings = [...editor.root.querySelectorAll('h1, h2, h3, h4, h5, h6')];
  pane.replaceChildren(el('div', { class: 'pane-title' }, t('Outline view')));
  if (!headings.length) {
    pane.append(el('div', { class: 'pane-empty' }, t('The document has no headings. Apply a heading style first.')));
    return;
  }
  for (const h of headings) {
    const level = Number(h.nodeName[1]);
    pane.append(el('button', {
      type: 'button', class: 'outline-item', style: { paddingLeft: `${8 + (level - 1) * 14}px` },
      onclick: () => {
        h.scrollIntoView({ block: 'start' });
        placeCaret(h, true);
      },
    }, h.textContent.trim() || t('(empty heading)')));
  }
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function connectEvents() {
  editor.addEventListener('change', () => {
    view.schedule();
    markModified();
    updateStatus();
    if (view.mode === 'outline') scheduleOutline();
    scheduleComments();
    grammar.schedule();
  });
  editor.addEventListener('content', () => {
    markCitations(editor.root);
    grammar.schedule(100);
  });
  editor.root.addEventListener('contextmenu', (event) => grammarMenu(event) || listMenu(event));
  editor.root.addEventListener('mousedown', (event) => dragFreeImage(event));
  // A double click on the picture of an audio or video file plays it.
  editor.root.addEventListener('dblclick', (event) => {
    const img = event.target.closest?.('img[data-media]');
    if (!img || !doc.media.get(img.dataset.media)) return;
    event.preventDefault();
    playMedia(img);
  });
  view.scroller.addEventListener('scroll', () => mediaPlayer.close());
  // A double click on a citation edits it.
  editor.root.addEventListener('dblclick', (event) => {
    const cite = event.target.closest?.('span[data-cite]');
    if (!cite || doc.kind === 'code') return;
    event.preventDefault();
    const r = document.createRange();
    r.selectNode(cite);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    insertCitation();
  });
  editor.addEventListener('selection', () => {
    syncRibbon();
    updatePageLabel();
  });
  editor.addEventListener('history', () => ribbon.update());
  editor.addEventListener('autolist', () => toast(t('List created automatically. Ctrl+Z keeps the typed text.')));
  editor.addEventListener('table-command', (e) => commands[e.detail]?.run());
  view.addEventListener('layout', () => {
    updatePageLabel();
    if (commentsPane.visible && !commentsPane.host.contains(document.activeElement)) commentsPane.render();
  });
  view.addEventListener('scroll', () => {
    if (!editor.hasFocusInside()) updatePageLabel();
  });

  document.addEventListener('keydown', (e) => {
    if (!document.getElementById('dialog-layer').hidden) return;
    if (e.key === 'Escape' && !document.getElementById('backstage').hidden) {
      showBackstage(false);
      return;
    }
    const inCode = doc.kind === 'code';
    for (const [id, c] of Object.entries(commands)) {
      if (c.shortcut && matchesShortcut(e, c.shortcut)) {
        if (inCode && !CODE_COMMANDS.has(id)) return;
        // the text box of the code view handles undo, redo and the clipboard itself
        if (inCode && ['Mod+Z', 'Mod+Y', 'Mod+C', 'Mod+X', 'Mod+V', 'Mod+A'].includes(c.shortcut) &&
          document.activeElement === codeView.input) return;
        // the editor handles undo, redo and the clipboard itself
        if (['Mod+Z', 'Mod+Y', 'Mod+C', 'Mod+X', 'Mod+V', 'Mod+A'].includes(c.shortcut) && editor.hasFocusInside()) return;
        if (c.shortcut === 'Mod+Enter') return;  // page break: the editor
        e.preventDefault();
        c.run();
        syncRibbon();
        return;
      }
    }
    if (e.key === 'F7' && !inCode) {
      e.preventDefault();
      commands.spelling.run();
    }
  });

  document.getElementById('scroller').addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    stepZoom(e.deltaY < 0 ? 1 : -1);
  }, { passive: false });

  // Clicking beside the text (on the sheet) puts the cursor into the text.
  document.getElementById('scroller').addEventListener('mousedown', (e) => {
    if (e.target.closest('#editor') || e.target.closest('.sheet-header, .sheet-footer')) return;
    if (e.button !== 0 || view.mode === 'read') return;
    e.preventDefault();
    const r = document.caretRangeFromPoint(Math.min(Math.max(e.clientX, editor.root.getBoundingClientRect().left + 2),
      editor.root.getBoundingClientRect().right - 2), e.clientY);
    editor.root.focus({ preventScroll: true });
    if (r && editor.root.contains(r.startContainer)) {
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
    }
  });

  // Headers and footers are edited directly on the sheet (double click).
  document.getElementById('scroller').addEventListener('dblclick', (e) => {
    const part = e.target.closest('.sheet-header, .sheet-footer');
    if (part) startHeaderFooterEditing(part);
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => ribbon.update());
}

let commentsTimer = 0;
function scheduleComments() {
  if (!commentsPane.visible) return;
  clearTimeout(commentsTimer);
  commentsTimer = setTimeout(() => {
    if (!commentsPane.host.contains(document.activeElement)) commentsPane.render();
  }, 300);
}

let outlineTimer = 0;
function scheduleOutline() {
  clearTimeout(outlineTimer);
  outlineTimer = setTimeout(buildOutline, 500);
}

// ---------------------------------------------------------------------------
// Formatting commands
// ---------------------------------------------------------------------------

// The colours of the split buttons (as in Word: the last chosen colour).
let lastTextColor = '#ff0000';
let lastHighlight = '#ffff00';
let textColorButton = null;
let highlightButton = null;

function chooseTextColor(anchor) {
  colorPalette(anchor, {
    value: rgbToHex(currentStyle()?.color) || '', title: t('Font color'),
    onPick: (color) => {
      lastTextColor = color;
      textColorButton.setColor(color || '#000000');
      editor.setInlineStyle('color', color);
    },
  });
}

// The highlight colours of Word, with their names.
const highlights = () => [
  ['#ffff00', t('Yellow')], ['#00ff00', t('Bright green')], ['#00ffff', t('Turquoise')], ['#ff00ff', t('Pink')],
  ['#0000ff', t('Blue')], ['#ff0000', t('Red')], ['#000080', t('Dark blue')], ['#008080', t('Teal')],
  ['#008000', t('Green')], ['#800080', t('Violet')], ['#800000', t('Dark red')], ['#808000', t('Dark yellow')],
  ['#808080', t('Gray 50%')], ['#c0c0c0', t('Gray 25%')], ['#000000', t('Black')],
];

function chooseHighlight(anchor) {
  const current = rgbToHex(currentStyle()?.backgroundColor);
  const pick = (color) => {
    lastHighlight = color;
    highlightButton.setColor(color);
    editor.setInlineStyle('background-color', color);
  };
  const items = highlights().map(([color, name]) => ({ label: name, swatch: color, checked: current === color, run: () => pick(color) }));
  items.push({ separator: true });
  items.push({ label: t('No Color'), swatch: 'transparent', run: () => pick('') });
  popupMenu(anchor, items);
}

function rgbToHex(value) {
  return normalizeColor(value) || null;
}

async function characterSpacing() {
  const style = currentStyle();
  const current = style ? Math.round(100 + (parseFloat(style.letterSpacing) || 0) / parseFloat(style.fontSize) * 100) : 100;
  const value = await prompt(t('Character spacing'), t('Spacing in percent:'), current, { type: 'number', min: 50, max: 300 });
  if (value !== null) editor.setInlineStyle('letter-spacing', `${(value - 100) / 100}em`);
}

async function openFontDialog() {
  const cs = currentStyle();
  if (!cs) return;
  const line = cs.textDecorationLine || '';
  const current = {
    family: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(),
    size: Math.round(parseFloat(cs.fontSize) * 0.75 * 2) / 2,
    bold: Number(cs.fontWeight) >= 600, italic: cs.fontStyle === 'italic',
    underline: line.includes('underline') ? (cs.textDecorationStyle || 'solid') : 'none',
    underlineColor: rgbToHex(cs.textDecorationColor), color: rgbToHex(cs.color),
    strike: line.includes('line-through'), overline: line.includes('overline'),
    caps: cs.fontVariantCaps === 'small-caps' ? 'small-caps' : (cs.textTransform !== 'none' ? cs.textTransform : 'none'),
    position: cs.verticalAlign === 'super' || cs.verticalAlign === 'sub' ? cs.verticalAlign : 'baseline',
    spacing: Math.round((parseFloat(cs.letterSpacing) || 0) / parseFloat(cs.fontSize) * 100),
    scale: parseFloat(cs.fontStretch) || 100, kerning: cs.fontKerning !== 'none',
    features: cs.fontFeatureSettings || '',
  };
  const r = await fontDialog(current, fonts);
  if (!r) return;
  // Only the properties that were changed in the dialog are applied.
  const before = fontProps(current);
  for (const [p, v] of Object.entries(fontProps(r))) {
    if (v !== before[p] && (v !== '' || p === 'color')) editor.setInlineStyle(p, v);
  }
}

// The CSS properties of the values of the font dialog.
function fontProps(r) {
  return {
    'font-family': r.family ? quoteFamily(r.family) : '', 'font-size': `${r.size}pt`,
    'font-weight': r.bold ? 'bold' : 'normal', 'font-style': r.italic ? 'italic' : 'normal',
    'text-decoration-line': [r.underline !== 'none' ? 'underline' : '', r.strike ? 'line-through' : '', r.overline ? 'overline' : ''].filter(Boolean).join(' ') || 'none',
    'text-decoration-style': r.underline !== 'none' ? r.underline : '',
    'text-decoration-color': r.underline !== 'none' ? r.underlineColor || '' : '',
    color: r.color || '', 'font-variant': r.caps === 'small-caps' ? 'small-caps' : 'normal',
    'text-transform': ['uppercase', 'lowercase', 'capitalize'].includes(r.caps) ? r.caps : 'none',
    'vertical-align': r.position, 'letter-spacing': r.spacing ? `${r.spacing / 100}em` : 'normal',
    'font-stretch': `${r.scale}%`, 'font-kerning': r.kerning ? 'auto' : 'none',
    'font-feature-settings': r.features || 'normal',
  };
}

function codeCommand(name) {
  codeView.focus();
  if (name === 'selectAll') codeView.input.select();
  else document.execCommand(name);
}

async function pasteFromClipboard() {
  if (doc.kind === 'code') {
    codeView.focus();
    if (!document.execCommand('paste')) {
      try {
        document.execCommand('insertText', false, await navigator.clipboard.readText());
      } catch {
        // no access to the clipboard
      }
    }
    return;
  }
  editor.focus();
  // The clipboard of the system: Electron allows reading it for the paste command.
  if (!document.execCommand('paste')) {
    try {
      const text = await navigator.clipboard.readText();
      editor.edit(() => document.execCommand('insertText', false, text));
    } catch {
      // nothing to paste
    }
  }
}

// ---------------------------------------------------------------------------
// Insert
// ---------------------------------------------------------------------------

async function insertTable() {
  const size = await insertTableDialog();
  if (!size) return;
  const table = tables.createTable(size.rows, size.columns);
  editor.insertBlock(table);
  const first = table.querySelector('td');
  if (first) placeCaret(first, true);
}

async function insertImage() {
  const file = await ws.pickFile([{ name: plain(t('Insert image')), extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'] }]);
  if (!file) return;
  const ext = file.name.split('.').pop().toLowerCase();
  const type = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif', bmp: 'bmp', webp: 'webp', svg: 'svg+xml' }[ext] || 'png';
  const blob = new Blob([file.data], { type: `image/${type}` });
  editor.insertImageFile(new File([blob], file.name, { type: blob.type }));
}

// ---------------------------------------------------------------------------
// Audio and video
// ---------------------------------------------------------------------------

const mediaPlayer = new MediaPlayer();

async function insertMedia() {
  const all = [...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS];
  let file;
  try {
    file = await ws.pickFile([{ name: plain(t('Audio and video (%1);;All files (*)', '')).split(' (')[0], extensions: all }]);
  } catch {
    message(t('Insert audio or video'), t('The file is too large.'));
    return;
  }
  if (!file) return;
  if (file.data.length > MAX_MEDIA_SIZE) {
    message(t('Insert audio or video'), t('The file is too large.'));
    return;
  }
  const item = { name: file.name, video: isVideoFile(file.name), data: file.data };
  const poster = await posterOf(item);
  const id = doc.media.add(item);
  // Shown at three quarters of its size in pixels (like a picture of 96 dpi in points).
  const scale = Math.min(0.75, 420 / poster.width);
  editor.insertImage(poster.src, poster.width * scale, poster.height * scale, { media: String(id) });
}

function playMedia(img) {
  const item = img && doc.media.get(img.dataset.media);
  if (item) mediaPlayer.open(img, item);
}

async function insertShape() {
  const shape = await shapeDialog();
  if (!shape) return;
  editor.insertImage(images.drawShape(shape), shape.width, shape.height);
}

async function insertLink() {
  const r = editor.range() || editor.lastRange;
  const existing = r && (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement).closest('a');
  const url = await prompt(t('Link...').replace(/\.\.\.$/, ''), 'URL:', existing?.getAttribute('href') || 'https://');
  if (url === null) return;
  if (!url.trim()) {
    editor.exec('unlink');
    return;
  }
  let href;
  try {
    href = new URL(url.trim()).href;
  } catch {
    href = new URL(`https://${url.trim()}`).href;
  }
  if (r && r.collapsed) editor.edit(() => document.execCommand('insertHTML', false, `<a href="${href.replace(/"/g, '&quot;')}">${href.replace(/</g, '&lt;')}</a>`));
  else editor.exec('createLink', href);
}

// ---------------------------------------------------------------------------
// Text columns
// ---------------------------------------------------------------------------

function cursorNode() {
  const r = editor.range() || editor.lastRange;
  return r && editor.root.contains(r.startContainer) ? r.startContainer : null;
}

function currentColumns() {
  const section = sectionOf(editor.root, cursorNode());
  return section ? parseColumns(section.dataset.columns) : equalColumns(1);
}

function setColumns(def, scope, node = cursorNode()) {
  if (!node) {
    message(t('Columns'), t('Columns can only be set in the text of the document.'));
    return;
  }
  editor.edit(() => applyColumns(editor.root, def, scope, node));
  view.layoutNow();
  if (scope === 'here' && def.count > 1) toast(t('The new columns start on a new page.'));
}

async function moreColumns() {
  const node = cursorNode();
  const result = await columnsDialog(currentColumns(), !!sectionOf(editor.root, node));
  if (result) setColumns(result.def, result.scope, node);
}

// ---------------------------------------------------------------------------
// Reference management
// ---------------------------------------------------------------------------

const sourceFiles = {
  pick: (filters) => ws.pickFile(filters),
  save: (name, filters) => ws.saveDialog(doc.path ? doc.path.replace(/[^\\/]*$/, name) : name, filters),
  write: (path, text) => ws.writeFile(path, new TextEncoder().encode(text), false),
};

async function manageSources() {
  const library = await libraryDialog(doc.library, sourceFiles);
  if (!library) return;
  doc.library = library;
  markModified(true);
  refreshCitations(false);
}

// Writes the citations and the reference list again (one undo step, only if something changed).
function refreshCitations(always) {
  const probe = editor.root.cloneNode(true);
  if (!updateCitations(probe, doc.library, t) && !always) return;
  editor.edit(() => updateCitations(editor.root, doc.library, t));
}

// The citation in or selected by a range.
function citationIn(range) {
  if (!range) return null;
  const node = range.startContainer;
  const element = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  const inside = element?.closest?.('span[data-cite]');
  if (inside) return inside;
  const selected = node?.nodeType === Node.ELEMENT_NODE ? node.childNodes[range.startOffset] : null;
  return selected?.matches?.('span[data-cite]') && range.toString() === selected.textContent ? selected : null;
}

async function insertCitation() {
  const saved = (editor.range() || editor.lastRange)?.cloneRange();
  if (doc.library.isEmpty) {
    await manageSources();
    if (doc.library.isEmpty) return;
  }
  const existing = citationIn(saved);
  const old = existing ? parseCite(existing.dataset.cite) : null;
  const result = await citationDialog(doc.library, old?.keys, old?.locator);
  if (!result) return;
  editor.edit(() => {
    if (existing) {
      existing.dataset.cite = makeCite(result.keys, result.locator);
    } else {
      const span = document.createElement('span');
      span.dataset.cite = makeCite(result.keys, result.locator);
      span.textContent = '\u2026';
      const r = saved && editor.root.contains(saved.startContainer) ? saved : editor.range();
      if (!r) return;
      r.deleteContents();
      r.insertNode(span);
      // The cursor goes behind the citation (into a text node, so that typing is not part of it).
      const after = document.createTextNode('');
      span.after(after);
      placeCaret(after, false);
    }
    updateCitations(editor.root, doc.library, t);
  });
}

function insertBibliography() {
  if (editor.root.querySelector('[data-bibliography]')) {
    refreshCitations(true);
    return;
  }
  editor.edit(() => {
    const p = document.createElement('p');
    p.dataset.bibliography = '1';
    const r = editor.range() || editor.lastRange;
    let block = r ? editor.blockOf(r.startContainer) : null;
    while (block && block.parentElement !== editor.root && !isSection(block.parentElement)) block = block.parentElement;
    if (block) block.before(p);
    else editor.root.append(p);
    updateCitations(editor.root, doc.library, t);
  });
}

function insertToc() {
  const headings = [...editor.root.querySelectorAll('h1, h2, h3, h4, h5, h6')];
  if (!headings.length) {
    message(t('Table of contents'), t('The document has no headings. Apply a heading style first.'));
    return;
  }
  editor.edit(() => {
    const old = [...editor.root.querySelectorAll('p[data-toc]')];
    const entries = headings.map((h) => {
      const p = document.createElement('p');
      p.dataset.toc = '1';
      p.dataset.level = h.nodeName[1];
      const page = view.printLayout ? view.pageOf(h) + Number(view.hf.firstNumber || 1) : '';
      p.append(el('span', { class: 'ws-toc-text' }, h.textContent.trim() || t('(empty heading)')),
        el('span', { class: 'ws-toc-page' }, String(page)));
      return p;
    });
    const fragment = document.createDocumentFragment();
    fragment.append(...entries);
    if (old.length) {
      old[0].before(fragment);
      old.forEach((p) => p.remove());
    } else {
      const r = editor.range() || editor.lastRange;
      let block = r ? editor.blockOf(r.startContainer) : editor.root.firstElementChild;
      while (block && block.parentElement !== editor.root && !isSection(block.parentElement)) block = block.parentElement;
      if (block) block.before(fragment);
      else editor.root.prepend(fragment);
    }
  });
  // The page numbers are right only after the layout: update them once more.
  requestAnimationFrame(() => {
    view.layoutNow();
    const entries = [...editor.root.querySelectorAll('p[data-toc]')];
    entries.forEach((p, i) => {
      const page = p.querySelector('.ws-toc-page');
      if (page && headings[i] && view.printLayout) page.textContent = String(view.pageOf(headings[i]) + Number(view.hf.firstNumber || 1));
    });
  });
}

// ---------------------------------------------------------------------------
// Headers and footers
// ---------------------------------------------------------------------------

function editHeaderFooter(part) {
  if (!view.printLayout) setView('print');
  const page = view.visiblePage();
  const sheet = view.sheets.children[page];
  const node = sheet?.querySelector(part === 'header' ? '.sheet-header' : '.sheet-footer');
  if (node) startHeaderFooterEditing(node);
}

function startHeaderFooterEditing(node) {
  if (view.hfEditing) finishHeaderFooterEditing();
  const part = node.dataset.part;
  const kind = node.dataset.kind;
  view.hfEditing = { node, part, kind };
  node.innerHTML = view.hf[part][kind] || '<p><br></p>';
  node.contentEditable = 'true';
  editor.areas.add(node);
  node.classList.add('editing');
  document.body.classList.add('hf-editing');
  node.focus();
  placeCaret(node, false);
  const finish = (e) => {
    if (e.type === 'keydown' && e.key !== 'Escape') return;
    if (e.type === 'mousedown' && node.contains(e.target)) return;
    document.removeEventListener('mousedown', finish, true);
    node.removeEventListener('keydown', finish);
    finishHeaderFooterEditing();
  };
  node.addEventListener('keydown', finish);
  setTimeout(() => document.addEventListener('mousedown', finish, true), 0);
  toast(`${t(part === 'header' ? 'Header' : 'Footer')}: Esc`);
}

function finishHeaderFooterEditing() {
  const editing = view.hfEditing;
  if (!editing) return;
  const { node, part, kind } = editing;
  const holder = document.createElement('div');
  holder.innerHTML = node.innerHTML;
  const html = holder.textContent.trim() || holder.querySelector('img') ? holder.innerHTML : '';
  if (html !== (view.hf[part][kind] || '')) {
    view.hf[part][kind] = html;
    markModified(true);
  }
  node.contentEditable = 'false';
  editor.areas.delete(node);
  node.classList.remove('editing');
  document.body.classList.remove('hf-editing');
  view.hfEditing = null;
  view.layoutNow();
  editor.focus();
}

function pageNumberMenu() {
  const anchor = document.querySelector('.rb-button[aria-label="' + CSS.escape(commands.pageNumber.label) + '"]') || document.body;
  const add = (part, align) => () => {
    const text = `<p style="text-align:${align}">{PAGE}</p>`;
    view.hf[part].primary = text;
    if (view.hf.differentFirstPage) view.hf[part].first = text;
    if (view.hf.differentOddEven) view.hf[part].even = text;
    view.layoutNow();
    markModified(true);
  };
  popupMenu(anchor, [
    { label: `${t('Header')}: ${t('Left')}`, icon: 'alignleft', run: add('header', 'left') },
    { label: `${t('Header')}: ${t('Center')}`, icon: 'aligncenter', run: add('header', 'center') },
    { label: `${t('Header')}: ${t('Right')}`, icon: 'alignright', run: add('header', 'right') },
    { separator: true },
    { label: `${t('Footer')}: ${t('Left')}`, icon: 'alignleft', run: add('footer', 'left') },
    { label: `${t('Footer')}: ${t('Center')}`, icon: 'aligncenter', run: add('footer', 'center') },
    { label: `${t('Footer')}: ${t('Right')}`, icon: 'alignright', run: add('footer', 'right') },
    { separator: true },
    { label: t('Page %1 of %2', '{PAGE}', '{PAGES}'), run: () => {
      view.hf.footer.primary = `<p style="text-align:center">${t('Page %1 of %2', '{PAGE}', '{PAGES}')}</p>`;
      view.layoutNow();
      markModified(true);
    } },
    { separator: true },
    { label: t('Options...'), run: () => headerFooterOptions() },
  ]);
}

async function headerFooterOptions() {
  const result = await headerFooterOptionsDialog(view.hf);
  if (!result) return;
  Object.assign(view.hf, result);
  view.layoutNow();
  markModified(true);
}

// ---------------------------------------------------------------------------
// Page setup
// ---------------------------------------------------------------------------

function setPage(patch) {
  const page = { ...view.page, ...patch, margins: { ...view.page.margins, ...(patch.margins || {}) } };
  if (patch.size && PAPER_SIZES[patch.size]) [page.width, page.height] = PAPER_SIZES[patch.size];
  view.setPage(page);
  markModified(true);
  ribbon.update();
}

function setOrientation(orientation) {
  setPage({ orientation });
}

async function pageSetup() {
  const result = await pageSetupDialog(view.page);
  if (result) setPage(result);
}

// ---------------------------------------------------------------------------
// Tables and pictures
// ---------------------------------------------------------------------------

// The cells of the selection (or the cell of the cursor).
function selectedCells(cell) {
  const r = editor.range() || editor.lastRange;
  if (!r || r.collapsed) return [cell];
  const all = tables.cellsOfTable(cell);
  const selected = all.filter((c) => r.intersectsNode(c));
  return selected.length ? selected : [cell];
}

function mergeCells() {
  const cell = editor.currentCell();
  if (!cell) {
    message(t('Table'), t('Place the cursor in a table first.'));
    return;
  }
  const r = editor.range() || editor.lastRange;
  const endNode = r.endContainer.nodeType === 1 ? r.endContainer : r.endContainer.parentElement;
  let other = endNode.closest('td, th');
  if (!other || other === cell) {
    // without a selection over several cells: merge with the cell to the right
    other = cell.nextElementSibling;
  }
  if (!other) return;
  editor.edit(() => tables.mergeCells(cell, other));
}

async function columnWidth() {
  const cell = editor.currentCell();
  if (!cell) return message(t('Table'), t('Place the cursor in a table first.'));
  const cm = await prompt(t('Column width'), t('Width in centimetres:'), (cell.offsetWidth / (96 / 2.54)).toFixed(2),
    { type: 'number', min: 0.2, max: 100, step: 0.1 });
  if (cm) editor.edit(() => tables.setColumnWidth(cell, cm * 96 / 2.54));
}

async function rowHeight() {
  const cell = editor.currentCell();
  if (!cell) return message(t('Table'), t('Place the cursor in a table first.'));
  const cm = await prompt(t('Row height'), t('Height in centimetres:'), (cell.closest('tr').offsetHeight / (96 / 2.54)).toFixed(2),
    { type: 'number', min: 0, max: 100, step: 0.1 });
  if (cm !== null) editor.edit(() => tables.setRowHeight(cell, cm * 96 / 2.54));
}

function commandAnchor(id) {
  return document.querySelector('.rb-button[aria-label="' + CSS.escape(commands[id].label) + '"]:not([hidden])') || document.body;
}

async function cellColor() {
  const cell = editor.currentCell();
  if (!cell) return message(t('Table'), t('Place the cursor in a table first.'));
  colorPalette(commandAnchor('cellColor'), {
    value: rgbToHex(getComputedStyle(cell).backgroundColor) || '', empty: 'none', title: t('Cell color...'),
    onPick: (color) => editor.edit(() => tables.setCellStyle(selectedCells(cell), { 'background-color': color || '' })),
  });
}

async function borderColor() {
  const cell = editor.currentCell();
  if (!cell) return message(t('Table'), t('Place the cursor in a table first.'));
  colorPalette(commandAnchor('borderColor'), {
    value: rgbToHex(getComputedStyle(cell).borderTopColor) || '', title: t('Border color...'),
    onPick: (color) => editor.edit(() => tables.setCellStyle(tables.cellsOfTable(cell), { 'border-color': color || '#000000' })),
  });
}

async function borderWidth() {
  const cell = editor.currentCell();
  if (!cell) return message(t('Table'), t('Place the cursor in a table first.'));
  const px = await prompt(t('Border width'), t('Width in pixels:'), parseFloat(getComputedStyle(cell).borderTopWidth) || 1,
    { type: 'number', min: 0, max: 20 });
  if (px === null) return;
  editor.edit(() => {
    const color = getComputedStyle(cell).borderTopColor;
    tables.setCellStyle(tables.cellsOfTable(cell), { border: px ? `${px}px solid ${color}` : 'none' });
  });
}

async function exportTable() {
  const cell = editor.currentCell();
  if (!cell) return message(t('Table'), t('Place the cursor in a table first.'));
  const path = await ws.saveDialog('table.xlsx', [
    { name: t('Excel workbook'), extensions: ['xlsx'] },
    { name: t('OpenDocument spreadsheet'), extensions: ['ods'] },
    { name: t('Excel 97-2003 workbook'), extensions: ['xls'] },
    { name: t('CSV file'), extensions: ['csv'] },
  ]);
  if (!path) return;
  const extension = (/\.([^.\\/]+)$/.exec(path)?.[1] || 'csv').toLowerCase();
  const data = await exportSheet(cell.closest('table'), extension);
  await ws.writeFile(path, data, false);
  toast(t('Table exported'));
}

function setImageWrap(mode) {
  const img = editor.currentImage();
  if (!img) return;
  editor.edit(() => {
    if (mode === 'inline') delete img.dataset.wrap;
    else img.dataset.wrap = mode;
    if (mode !== 'behind' && mode !== 'front') {
      delete img.dataset.offsetX;
      delete img.dataset.offsetY;
    }
  });
}

// Pictures behind or in front of the text are moved with the mouse (their offset from the
// paragraph). While dragging only a transform moves; the offset is set at the end (one undo step).
function dragFreeImage(event) {
  const img = event.target;
  if (event.button !== 0 || img.nodeName !== 'IMG' || !['behind', 'front'].includes(img.dataset.wrap)) return;
  if (view.mode === 'read') return;
  event.preventDefault();
  const x0 = event.clientX;
  const y0 = event.clientY;
  const z = view.printLayout ? view.zoom : 1;
  let dx = 0;
  let dy = 0;
  const move = (e) => {
    dx = (e.clientX - x0) / z;
    dy = (e.clientY - y0) / z;
    img.style.translate = `${dx}px ${dy}px`;
  };
  const up = () => {
    document.removeEventListener('mousemove', move, true);
    document.removeEventListener('mouseup', up, true);
    img.style.removeProperty('translate');
    if (!img.getAttribute('style')) img.removeAttribute('style');
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    editor.edit(() => {
      img.dataset.offsetX = String(Math.round((parseFloat(img.dataset.offsetX) || 0) + dx));
      img.dataset.offsetY = String(Math.round((parseFloat(img.dataset.offsetY) || 0) + dy));
    });
  };
  document.addEventListener('mousemove', move, true);
  document.addEventListener('mouseup', up, true);
}

// ---------------------------------------------------------------------------
// Review
// ---------------------------------------------------------------------------

function toggleSpelling() {
  editor.root.spellcheck = !editor.root.spellcheck;
  // Chromium draws the marks again when the text is focused again.
  editor.root.blur();
  editor.focus();
  settings.spellcheck = editor.root.spellcheck;
  ws.setSettings({ spellcheck: settings.spellcheck });
  grammar.check();
  ribbon.update();
}

// The context menu of a grammar issue: the message, the correction and "Ignore". It replaces
// the usual menu (the spelling suggestions are not needed for these marks).
function grammarMenu(event) {
  const issue = grammar.issueAtPoint(event.clientX, event.clientY);
  if (!issue) return false;
  event.preventDefault();
  const anchor = { getBoundingClientRect: () => new DOMRect(event.clientX, event.clientY, 0, 0) };
  const items = [{ element: el('div', { class: 'popup-note' }, t(issue.message)) }, { separator: true }];
  for (const r of issue.replacements) {
    items.push({
      label: r === '' ? t('Remove') : r === ' ' ? t('One space') : r,
      run: () => {
        if (!issue.range.toString() && r === '') return;
        editor.edit(() => replaceRange(issue.range, r));
        grammar.check();
      },
    });
  }
  items.push({ label: t('Ignore'), run: () => grammar.ignore(issue) });
  popupMenu(anchor, items);
  return true;
}

function commentAuthor() {
  return settings.author || info.userName || t('Unknown author');
}

function showComments(on) {
  commentsPane.show(on);
  ribbon.update();
}

function newComment() {
  const r = editor.range() || editor.lastRange;
  if (!r || !editor.root.contains(r.commonAncestorContainer)) {
    return message(t('New comment'), t('Place the cursor in the text first.'));
  }
  if (r.collapsed) {
    editor.focus();
    editor.selectWordAtCursor();
  }
  const current = editor.range();
  if (!current || current.collapsed) return message(t('New comment'), t('Select the text that the comment is about.'));
  const id = comments.add(commentAuthor());
  if (!editor.edit(() => markSelection(editor, id))) {
    comments.remove(id);
    return;
  }
  showComments(true);
  commentsPane.edit(id);
}

function stepComment(delta) {
  if (!commentsPane.visible) showComments(true);
  if (!commentsPane.step(delta)) toast(t('The document has no comments.'));
}

function readAloud() {
  if (speechSynthesis.speaking) {
    speechSynthesis.cancel();
    ribbon.update();
    return;
  }
  const r = editor.range() || editor.lastRange;
  let text = r && !r.collapsed ? r.toString() : '';
  if (!text && r) {
    const rest = document.createRange();
    rest.setStart(r.startContainer, r.startOffset);
    rest.setEndAfter(editor.root.lastChild);
    text = rest.toString();
  }
  if (!text.trim()) text = editor.plainText();
  if (!text.trim()) {
    message(t('Read aloud'), t('There is no text to read.'));
    return;
  }
  const utterance = new SpeechSynthesisUtterance(text.slice(0, 32000));
  utterance.lang = (settings.spellLanguages || [])[0] || language();
  utterance.onend = () => ribbon.update();
  utterance.onerror = (e) => {
    ribbon.update();
    if (e.error !== 'canceled' && e.error !== 'interrupted') toast(t('Speech output failed: %1', e.error));
  };
  speechSynthesis.speak(utterance);
  ribbon.update();
}

function wordCount() {
  const text = editor.plainText();
  const words = countWords(text);
  const chars = text.replace(/\n/g, '').length;
  const charsNoSpaces = text.replace(/\s/g, '').length;
  const paragraphs = text.split(/\n+/).filter((p) => p.trim()).length;
  const rows = [
    [t('Pages'), view.printLayout ? view.pageCount : '–'], [t('Words: %1', '').replace(/[:\s]+$/, ''), words],
    [t('Characters: %1', '').replace(/[:\s]+$/, ''), chars], [t('Characters (without spaces)'), charsNoSpaces],
    [t('Paragraph'), paragraphs],
  ];
  dialog(t('Word count'), el('table', { class: 'stats' },
    rows.map(([label, value]) => el('tr', null, el('td', null, label), el('td', null, String(value))))));
}

// ---------------------------------------------------------------------------
// Find and replace
// ---------------------------------------------------------------------------

let findBar;
let findInput;
let replaceInput;
let findStatus;
let matchCase;

function buildFindBar() {
  findInput = el('input', { type: 'search', placeholder: t('Find:').replace(/:$/, ''), onkeydown: (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      doFind(e.shiftKey);
    }
    if (e.key === 'Escape') hideFind();
  }, oninput: () => { findStatus.textContent = ''; } });
  replaceInput = el('input', { type: 'text', placeholder: t('Replace with'), onkeydown: (e) => {
    if (e.key === 'Escape') hideFind();
    if (e.key === 'Enter') replaceOne();
  } });
  matchCase = el('input', { type: 'checkbox' });
  findStatus = el('span', { class: 'find-status' });
  findBar = el('div', { id: 'find-bar', hidden: true },
    el('div', { class: 'find-row' }, findInput,
      el('button', { type: 'button', title: t('Previous'), onclick: () => doFind(true) }, '▲'),
      el('button', { type: 'button', title: t('Next'), onclick: () => doFind(false) }, '▼'),
      el('label', { class: 'check', title: t('Match case') }, matchCase, 'Aa'),
      el('button', { type: 'button', title: t('Close'), onclick: () => hideFind() }, '✕')),
    el('div', { class: 'find-row replace-row' }, replaceInput,
      el('button', { type: 'button', onclick: () => replaceOne() }, t('Replace')),
      el('button', { type: 'button', onclick: () => replaceAll() }, t('Replace all'))),
    findStatus);
  document.getElementById('workspace').append(findBar);
}

function showFind(replace) {
  findBar.hidden = false;
  findBar.classList.toggle('with-replace', replace);
  const r = editor.range();
  if (doc.kind === 'code') {
    const ta = codeView.input;
    const selected = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    if (selected && selected.length < 200 && !selected.includes('\n')) findInput.value = selected;
  } else if (r && !r.collapsed && r.toString().length < 200) findInput.value = r.toString();
  findInput.focus();
  findInput.select();
}

function hideFind() {
  if (!findBar || findBar.hidden) return;
  findBar.hidden = true;
  if (doc.kind === 'code') codeView.focus();
  else editor.focus();
}

// Finding in the code view: in the text of the text box.
function codeFind(backward) {
  const ta = codeView.input;
  const query = findInput.value;
  if (!query) return false;
  const text = matchCase.checked ? ta.value : ta.value.toLowerCase();
  const q = matchCase.checked ? query : query.toLowerCase();
  let at = backward ? text.lastIndexOf(q, ta.selectionStart - 1) : text.indexOf(q, ta.selectionEnd);
  if (at < 0) at = backward ? text.lastIndexOf(q) : text.indexOf(q);  // from the other end
  if (at < 0) {
    findStatus.textContent = t('Not found');
    return false;
  }
  findStatus.textContent = '';
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(at, at + query.length);
  // scroll the match into view: the line at a third of the height
  const line = ta.value.slice(0, at).split('\n').length - 1;
  const lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 18;
  ta.scrollTop = Math.max(0, line * lineHeight - ta.clientHeight / 3);
  findInput.focus();
  return true;
}

function codeReplace(all) {
  const ta = codeView.input;
  const query = findInput.value;
  if (!query) return;
  const same = (a) => (matchCase.checked ? a === query : a.toLowerCase() === query.toLowerCase());
  if (!all) {
    if (same(ta.value.slice(ta.selectionStart, ta.selectionEnd))) {
      ta.focus();
      document.execCommand('insertText', false, replaceInput.value);
    }
    codeFind(false);
    return;
  }
  const flags = matchCase.checked ? 'g' : 'gi';
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
  const count = (ta.value.match(pattern) || []).length;
  if (!count) {
    findStatus.textContent = t('Not found');
    return;
  }
  ta.focus();
  ta.select();
  // one undo step for the whole replacement
  document.execCommand('insertText', false, ta.value.replace(pattern, () => replaceInput.value));
  findStatus.textContent = t('%1 replaced', count);
}

function doFind(backward) {
  if (doc.kind === 'code') return codeFind(backward);
  const range = findNext(editor.root, findInput.value, { caseSensitive: matchCase.checked }, backward);
  if (!range) {
    findStatus.textContent = t('Not found');
    return null;
  }
  findStatus.textContent = '';
  selectRange(range);
  editor.lastRange = range.cloneRange();
  return range;
}

function replaceOne() {
  if (doc.kind === 'code') return codeReplace(false);
  const sel = window.getSelection();
  const r = sel.rangeCount ? sel.getRangeAt(0) : null;
  const query = findInput.value;
  const same = r && editor.root.contains(r.startContainer) &&
    (matchCase.checked ? r.toString() === query : r.toString().toLowerCase() === query.toLowerCase());
  if (same) {
    editor.edit(() => replaceRange(r, replaceInput.value));
  }
  doFind(false);
}

function replaceAll() {
  if (doc.kind === 'code') return codeReplace(true);
  const ranges = findAll(editor.root, findInput.value, { caseSensitive: matchCase.checked });
  if (!ranges.length) {
    findStatus.textContent = t('Not found');
    return;
  }
  editor.edit(() => {
    // from the end, so that earlier ranges stay valid
    for (const r of ranges.reverse()) replaceRange(r, replaceInput.value);
  });
  findStatus.textContent = t('%1 replaced', ranges.length);
}

// ---------------------------------------------------------------------------
// File view (backstage)
// ---------------------------------------------------------------------------

function buildBackstage() {
  const stage = document.getElementById('backstage');
  const nav = el('nav', { class: 'bs-nav' },
    el('button', { type: 'button', class: 'bs-back', onclick: () => showBackstage(false) }, icon('back', 24), t('Back')),
    ...['newDoc', 'open', 'save', 'saveAs', 'exportPdf', 'print'].map((id) => bsItem(id)),
    el('div', { class: 'bs-gap' }),
    ...['settings', 'about', 'quit'].map((id) => bsItem(id)));
  const pane = el('div', { class: 'bs-pane' });
  stage.append(nav, pane);
}

function bsItem(id) {
  const c = commands[id];
  return el('button', { type: 'button', class: 'bs-item', onclick: () => {
    showBackstage(false);
    c.run();
  } }, icon(c.icon, 20), el('span', null, c.label.replace(/\.\.\.$/, '')));
}

async function showBackstage(show) {
  const stage = document.getElementById('backstage');
  if (!show) {
    stage.hidden = true;
    editor.focus();
    return;
  }
  const pane = stage.querySelector('.bs-pane');
  const recent = await ws.recent();
  pane.replaceChildren(
    el('h1', null, t('Welcome to WordSpace')),
    el('div', { class: 'bs-templates' },
      el('button', { type: 'button', class: 'bs-template', onclick: () => {
        showBackstage(false);
        commands.newDoc.run();
      } }, el('div', { class: 'bs-template-page' }), el('span', null, t('Blank document')))),
    el('h2', null, t('Recent')),
    recent.length
      ? el('div', { class: 'bs-recent' }, recent.map((p) => el('button', {
        type: 'button', class: 'bs-recent-item', title: p,
        onclick: async () => {
          showBackstage(false);
          if (await maySaveFirst()) await openPath(p);
        },
      }, icon(fileIcon(p), 20), el('span', { class: 'bs-recent-name' }, basename(p)), el('span', { class: 'bs-recent-path' }, dirname(p)))))
      : el('p', { class: 'bs-empty' }, t('No recently opened documents.')));
  stage.hidden = false;
  stage.querySelector('.bs-back').focus();
}

function fileIcon(p) {
  return /\.pdf$/i.test(p) ? 'pdf' : 'new';
}

function basename(p) {
  return p.split(/[\\/]/).pop();
}

function dirname(p) {
  const parts = p.split(/[\\/]/);
  parts.pop();
  return parts.join(p.includes('\\') ? '\\' : '/');
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

// Loads the comments of a file; marks of unknown comments are removed and changed ids renumbered.
function applyComments(html, list) {
  const ids = comments.load(list);
  if (!html.includes('data-comment')) return html;
  const holder = document.createElement('div');
  holder.innerHTML = html;
  for (const span of holder.querySelectorAll('[data-comment]')) {
    const id = ids.get(span.dataset.comment);
    if (id && !comments.get(id).parent) span.dataset.comment = String(id);
    else delete span.dataset.comment;
  }
  return holder.innerHTML;
}

function newDocument() {
  setKind('rich');
  doc.path = null;
  doc.name = t('Untitled');
  doc.format = settings.defaultFormat === 'html' ? 'html' : settings.defaultFormat === 'txtp' ? 'txtp' : 'wsd';
  doc.styles = new StyleSet();
  doc.extras = [];
  doc.library = new Library();
  doc.media = new MediaStore();
  mediaPlayer.close();
  comments.clear();
  doc.lineEnding = null;
  view.page = defaultPage();
  view.hf = defaultHeaderFooter();
  view.noteFormats = defaultNoteFormats();
  applyStyles();
  fillStyleGallery();
  editor.setHtml('<p><br></p>');
  view.layoutNow();
  commentsPane.render();
  editor.history.markSaved();
  updateTitle();
  updateStatus();
}

async function newDocumentAsk() {
  if (await maySaveFirst()) newDocument();
}

function isModified() {
  if (doc.kind === 'code') return !!doc.codeModified;
  return editor.history.isModified() || doc.settingsModified;
}

// Changes outside the text (page setup, headers) do not go through the undo history.
function markModified(outsideText = false) {
  if (outsideText) doc.settingsModified = true;
  updateTitle();
}

function updateTitle() {
  const title = `${doc.name}${isModified() ? ' •' : ''} – WordSpace`;
  document.title = title;
  ws.setTitle(title, isModified());
}

// Asks whether to save the changes. Returns false if the user cancelled.
async function maySaveFirst() {
  if (!isModified()) return true;
  const answer = await dialog(t('Unsaved changes'), el('div', { class: 'message' }, t('Do you want to save the changes to "%1"?', doc.name)), [
    { label: t('Cancel'), value: null },
    { label: t("Don't save"), value: 'discard' },
    { label: t('Save'), value: 'save', primary: true },
  ]);
  if (answer === 'save') return save(false);
  return answer === 'discard';
}


function extensionOf(p) {
  const m = /\.([^.\\/]+)$/.exec(p || '');
  return m ? m[1].toLowerCase() : '';
}

function documentState() {
  return {
    html: editor.html(), page: view.page, hf: view.hf, noteFormats: view.noteFormats, styles: doc.styles, extras: doc.extras,
    comments: comments.used(editor.root), library: doc.library, media: doc.media,
    lang: (settings.spellLanguages || [])[0] || language(),
  };
}

const OPEN_FILTERS = () => [
  { name: plain(t('Supported documents (*.txtp *.txt %1)', '')).replace(/\s*\(.*\)$/, ''),
    extensions: [...new Set(['wsd', 'txtp', 'docx', 'doc', 'odt', 'rtf', 'epub', 'html', 'htm', 'txt', ...TEXT_EXTENSIONS, ...CODE_EXTENSIONS])] },
  { name: `${t('WordSpace document')} (.wsd)`, extensions: ['wsd'] },
  { name: 'TextPAD (.txtp)', extensions: ['txtp'] },
  { name: t('Word document (.docx)'), extensions: ['docx'] },
  { name: t('Word 97-2003 document (.doc)'), extensions: ['doc'] },
  { name: t('OpenDocument Text (.odt)'), extensions: ['odt'] },
  { name: t('Rich Text Format (.rtf)'), extensions: ['rtf'] },
  { name: t('E-book (.epub)'), extensions: ['epub'] },
  { name: 'HTML', extensions: ['html', 'htm'] },
  { name: plain(t('Plain text')), extensions: ['txt'] },
  { name: t('Source code'), extensions: CODE_EXTENSIONS },
  { name: plain(t('All files (*)')).replace(/\s*\(.*\)$/, ''), extensions: ['*'] },
];

async function openDialog() {
  if (!await maySaveFirst()) return;
  let file;
  try {
    file = await ws.openDialog(OPEN_FILTERS());
  } catch (err) {
    return openFailed(t('Untitled'), err);
  }
  if (file) await loadFile(file);
}

async function openPath(p) {
  let file;
  try {
    file = await ws.readFile(p);
  } catch (err) {
    return openFailed(basename(p), err);
  }
  await loadFile(file);
}

function openFailed(name, err) {
  const text = String(err?.message || err).includes('TOO_LARGE')
    ? t('The file is larger than the supported limit of 64 MiB.')
    : String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  return message(t('Open failed'), t('Could not open "%1":\n%2', name, text));
}

async function loadFile(file) {
  const ext = extensionOf(file.name);
  const bytes = file.data;
  try {
    let parsed;
    let format;
    if (ext === 'wsd' || ext === 'txtp') {
      parsed = parseTxtp(new TextDecoder('utf-8').decode(bytes));
      format = ext;
    } else if (ext === 'html' || ext === 'htm') {
      const { text } = decodeText(bytes);
      parsed = parseHtml(text);
      format = 'html';
    } else if (ext === 'docx') {
      parsed = await parseDocx(bytes);
      format = 'docx';
    } else if (ext === 'odt') {
      parsed = await parseOdt(bytes);
      format = 'odt';
    } else if (ext === 'rtf') {
      parsed = parseRtf(bytes);
      format = 'rtf';
    } else if (ext === 'epub') {
      parsed = await parseEpub(bytes);
      format = 'epub';
    } else if (ext === 'doc') {
      // .doc files are sometimes RTF (also those written by TextPAD) or DOCX
      const head = String.fromCharCode(...bytes.subarray(0, 5));
      if (head === '{\\rtf') parsed = parseRtf(bytes);
      else if (head.startsWith('PK')) parsed = await parseDocx(bytes);
      else parsed = parseDoc(bytes);
      format = 'doc';
    } else if (ext === 'pdf') {
      throw new FormatError(t('This file format is not supported yet: %1', `.${ext}`));
    } else if (CODE_EXTENSIONS.includes(ext)) {
      const { text, ok } = decodeText(bytes);
      if (!ok && !await confirm(t('Open document'), t('The file is not valid UTF-8 text and cannot be edited safely.'))) return;
      openCode(file, text, languageOf(ext));
      return;
    } else {
      const { text, ok } = decodeText(bytes);
      if (!ok && !await confirm(t('Open document'), t('The file is not valid UTF-8 text and cannot be edited safely.'))) return;
      parsed = parseText(text);
      doc.lineEnding = parsed.lineEnding;
      format = 'txt';
    }
    setKind('rich');
    doc.path = file.path;
    doc.name = file.name;
    doc.format = format;
    doc.styles = parsed.styles || new StyleSet();
    doc.extras = parsed.extras || [];
    doc.library = parsed.library || new Library();
    doc.media = parsed.media || new MediaStore();
    doc.settingsModified = false;
    view.page = parsed.page || defaultPage();
    view.hf = parsed.hf || defaultHeaderFooter();
    view.noteFormats = parsed.noteFormats || defaultNoteFormats();
    applyStyles();
    fillStyleGallery();
    editor.setHtml(applyComments(parsed.html || '<p><br></p>', parsed.comments));
    view.layoutNow();
    editor.history.markSaved();
    view.scroller.scrollTop = 0;
    if (comments.map.size) showComments(true);
    else commentsPane.render();
    placeCaret(editor.root.firstElementChild, true);
    if (view.mode === 'outline') buildOutline();
    updateTitle();
    updateStatus();
    syncRibbon();
  } catch (err) {
    const text = String(err?.message || err);
    message(t('Open failed'), t('Could not open "%1":\n%2', file.name, text));
  }
}

// A source file in the code view. The line endings are kept when it is saved.
function openCode(file, text, lang) {
  const crlf = (text.match(/\r\n/g) || []).length;
  const lf = (text.match(/\n/g) || []).length - crlf;
  doc.lineEnding = crlf > lf ? '\r\n' : lf ? '\n' : null;
  setKind('code');
  doc.path = file.path;
  doc.name = file.name;
  doc.format = 'code';
  doc.language = lang;
  doc.codeModified = false;
  doc.extras = [];
  comments.clear();
  editor.setHtml('<p><br></p>');
  codeView.setText(text.replace(/\r\n?/g, '\n'), lang);
  codeView.focus();
  updateTitle();
  updateStatus();
  syncRibbon();
}

async function saveCode(askForPath) {
  let path = doc.path;
  if (askForPath || !path) {
    const ext = extensionOf(doc.name) || 'txt';
    path = await ws.saveDialog(doc.path || doc.name, [
      { name: languageName(doc.language) || plain(t('Plain text')), extensions: [ext] },
      { name: plain(t('Plain text')), extensions: ['txt'] },
    ]);
    if (!path) return false;
  }
  const ending = settings.lineEndings === 'crlf' ? '\r\n' : settings.lineEndings === 'lf' ? '\n'
    : doc.lineEnding || (info.platform === 'win32' ? '\r\n' : '\n');
  try {
    await ws.writeFile(path, codeView.value.replace(/\n/g, ending));
  } catch (err) {
    message(t('Save failed'), t('Could not save "%1":\n%2', basename(path), String(err?.message || err)));
    return false;
  }
  doc.path = path;
  doc.name = basename(path);
  const lang = languageOf(extensionOf(path));
  if (lang !== doc.language) {
    doc.language = lang;
    codeView.language = lang;
    codeView.render();
  }
  doc.codeModified = false;
  updateTitle();
  updateStatus();
  toast(t('Document saved'));
  return true;
}

const SAVE_FORMATS = () => [
  { format: 'wsd', name: `${t('WordSpace document')} (.wsd)`, extensions: ['wsd'] },
  { format: 'txtp', name: 'TextPAD (.txtp)', extensions: ['txtp'] },
  { format: 'docx', name: t('Word document (.docx)'), extensions: ['docx'] },
  { format: 'odt', name: t('OpenDocument Text (.odt)'), extensions: ['odt'] },
  { format: 'rtf', name: t('Rich Text Format (.rtf)'), extensions: ['rtf'] },
  { format: 'epub', name: t('E-book (.epub)'), extensions: ['epub'] },
  { format: 'html', name: 'HTML (.html)', extensions: ['html', 'htm'] },
  { format: 'txt', name: plain(t('Plain text')) + ' (.txt)', extensions: ['txt'] },
];

// Saves the document. Returns true when it was saved.
async function save(askForPath) {
  if (doc.kind === 'code') return saveCode(askForPath);
  let path = doc.path;
  let format = doc.format;
  if (askForPath || !path || !['wsd', 'txtp', 'docx', 'odt', 'rtf', 'epub', 'html', 'txt'].includes(format)) {
    const formats = SAVE_FORMATS();
    const preferred = formats.find((f) => f.format === format) || formats[0];
    const ordered = [preferred, ...formats.filter((f) => f !== preferred)];
    const base = doc.path ? doc.path.replace(/\.[^.\\/]+$/, '') : doc.name.replace(/\.[^.]+$/, '');
    path = await ws.saveDialog(`${base}.${preferred.extensions[0]}`, ordered.map(({ name, extensions }) => ({ name, extensions })));
    if (!path) return false;
    const ext = extensionOf(path);
    const known = { htm: 'html', html: 'html', txt: 'txt', txtp: 'txtp', wsd: 'wsd', docx: 'docx', odt: 'odt', rtf: 'rtf', epub: 'epub' };
    if (known[ext]) {
      format = known[ext];
    } else if (TEXT_EXTENSIONS.includes(ext)) {
      format = 'txt';
    } else {
      format = 'wsd';  // an unknown extension: the own format
    }
  }
  const state = documentState();
  let data;
  try {
    if (format === 'wsd' || format === 'txtp') {
      data = await writeTxtp(state, format === 'wsd' ? 'wordspace' : 'textpad', info.version);
    } else if (format === 'docx' || format === 'odt' || format === 'rtf') {
      const title = doc.name.replace(/\.[^.]+$/, '');
      const writer = { docx: writeDocx, odt: writeOdt, rtf: writeRtf }[format];
      // These formats keep headers, footers and comments; the citations stay as text.
      if ((!state.library.isEmpty || /data-media="/.test(state.html)) && !await warnLostFeatures(format.toUpperCase(),
        { ...state, hf: defaultHeaderFooter(), comments: [] })) return false;
      data = await writer({ ...state, title });
    } else if (format === 'epub') {
      if (!await warnLostFeatures('EPUB', state)) return false;
      data = await writeEpub({ ...state, title: doc.name.replace(/\.[^.]+$/, '') });
    } else if (format === 'html') {
      if (!await warnLostFeatures('HTML', state)) return false;
      data = writeHtml(state, doc.name.replace(/\.[^.]+$/, ''));
    } else {
      if (hasFormatting(state.html) && !await confirm(t('Formatting will be lost'),
        t('This document contains formatting that plain text cannot store. Save it anyway?'))) return false;
      const ending = settings.lineEndings === 'crlf' ? '\r\n' : settings.lineEndings === 'lf' ? '\n'
        : doc.lineEnding || (info.platform === 'win32' ? '\r\n' : '\n');
      data = htmlToText(state.html, ending, state.noteFormats);
    }
    await ws.writeFile(path, data);
  } catch (err) {
    message(t('Save failed'), t('Could not save "%1":\n%2', basename(path), String(err?.message || err)));
    return false;
  }
  doc.path = path;
  doc.name = basename(path);
  doc.format = format;
  doc.settingsModified = false;
  editor.history.markSaved();
  updateTitle();
  toast(t('Document saved'));
  return true;
}

// Headers and footers live only in WordSpace's own format and in printouts.
async function warnLostFeatures(formatName, state) {
  const lost = [];
  const hf = state.hf;
  if (['header', 'footer'].some((p) => hf[p].primary || hf[p].first || hf[p].even)) lost.push(t('headers and footers'));
  if (state.comments.length) lost.push(t('comments'));
  if (state.library && !state.library.isEmpty) lost.push(t('the sources of the citations'));
  if (/data-media="/.test(state.html)) lost.push(t('audio and video (only their pictures are kept)'));
  if (!lost.length) return true;
  return confirm(t('Features will be lost'), t('The format "%1" cannot store the following parts of this document: %2.\nSave it anyway?', formatName, lost.join(', ')));
}

// The pages for printing and PDF, laid out by the page view (in the print layout).
function printDocumentHtml() {
  if (view.hfEditing) finishHeaderFooterEditing();
  const mode = view.mode;
  if (!view.printLayout) view.setMode('print');
  else view.layoutNow();
  const html = printHtml(view, documentState(), doc.name.replace(/\.[^.]+$/, ''));
  if (mode !== view.mode) view.setMode(mode);
  return html;
}

async function exportPdf() {
  const base = doc.path ? doc.path.replace(/\.[^.\\/]+$/, '') : doc.name.replace(/\.[^.]+$/, '');
  const path = await ws.saveDialog(`${base}.pdf`, [{ name: plain(t('PDF document (*.pdf)')).replace(/\s*\(.*\)$/, ''), extensions: ['pdf'] }]);
  if (!path) return;
  try {
    await ws.exportPdf(printDocumentHtml(), path);
    toast(t('PDF exported'));
  } catch (err) {
    message(t('Export as PDF'), `${t('The PDF file could not be written.')}\n${String(err?.message || err)}`);
  }
}

async function printDocument() {
  const result = await ws.print(printDocumentHtml());
  if (result?.success) toast(t('Document sent to the printer'));
  else if (result && result.reason && !/cancel/i.test(result.reason)) message(t('Print'), t('The document could not be printed.'));
}

async function openSettings() {
  const languages = await ws.spellLanguages();
  const result = await settingsDialog(settings, languages);
  if (!result) return;
  const languageChanged = (result.language || 'system') !== (settings.language || 'system');
  settings = await ws.setSettings(result);
  editor.autoList = settings.autoList !== false;
  editor.root.spellcheck = settings.spellcheck !== false;
  setListLanguage((settings.spellLanguages || [])[0] || language());
  editor.renumber();
  if (languageChanged) message(t('Language changed'), t('The new interface language takes effect after restarting WordSpace.'));
  ribbon.update();
}

function about() {
  message(t('About WordSpace'), t('WordSpace %1\n\nPart of PAD Office.\nLicensed under the GNU General Public License v3 or later.', info.version));
}

main();
