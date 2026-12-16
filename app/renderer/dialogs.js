// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// The dialogs of WordSpace. Each function shows a dialog and resolves with the result
// (or null when the dialog was cancelled).

import { dialog, el, okCancel } from './ui.js';
import { LANGUAGES, t } from './i18n.js';
import { PAPER_SIZES } from './pages.js';
import { colorButton } from './colors.js';
import { isBuiltIn, styleDeclarations } from './styles.js';
import { cssToFeatures, dialogValues, featuresFromDialog, featuresToCss } from './typography.js';

function field(label, input) {
  return el('label', { class: 'field' }, el('span', null, label), input);
}

function numberInput(value, min, max, step = 1) {
  return el('input', { type: 'number', value: String(value), min, max, step });
}

function select(options, value) {
  const s = el('select', null, options.map(([v, label]) => el('option', { value: v }, label)));
  s.value = value;
  return s;
}

function checkbox(label, checked) {
  const input = el('input', { type: 'checkbox' });
  input.checked = !!checked;
  return { input, node: el('label', { class: 'check' }, input, el('span', null, label)) };
}

function readNumber(input, min, max, fallback) {
  if (String(input.value).trim() === '') return fallback;
  const n = Number(input.value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

// ---------------------------------------------------------------------------

export async function pageSetupDialog(page) {
  const size = select([...Object.keys(PAPER_SIZES).map((k) => [k, k === 'Letter' ? t('US Letter') : k === 'Legal' ? 'US Legal' : `DIN ${k}`]),
    ['Custom', t('Custom')]], page.size);
  const width = numberInput(page.width, 20, 2000, 0.1);
  const height = numberInput(page.height, 20, 2000, 0.1);
  const orientation = select([['portrait', t('Portrait')], ['landscape', t('Landscape')]], page.orientation);
  const m = page.margins;
  const top = numberInput(m.top, 0, 200, 0.5);
  const bottom = numberInput(m.bottom, 0, 200, 0.5);
  const left = numberInput(m.left, 0, 200, 0.5);
  const right = numberInput(m.right, 0, 200, 0.5);
  const syncCustom = () => {
    const custom = size.value === 'Custom';
    width.disabled = !custom;
    height.disabled = !custom;
    if (!custom) {
      [width.value, height.value] = PAPER_SIZES[size.value].map(String);
    }
  };
  size.addEventListener('change', syncCustom);
  syncCustom();
  const content = el('div', { class: 'form-grid' },
    el('div', { class: 'form-section' }, t('Paper')),
    field(t('Paper size:'), size), field(t('Width:') + ' (mm)', width), field(t('Height:') + ' (mm)', height),
    field(t('Orientation:'), orientation),
    el('div', { class: 'form-section' }, t('Margins') + ' (mm)'),
    field(t('Top:'), top), field(t('Bottom:'), bottom), field(t('Left:'), left), field(t('Right:'), right));
  if (!await dialog(t('Page setup'), content, okCancel())) return null;
  return {
    size: size.value,
    width: readNumber(width, 20, 2000, page.width),
    height: readNumber(height, 20, 2000, page.height),
    orientation: orientation.value,
    margins: {
      top: readNumber(top, 0, 200, m.top), bottom: readNumber(bottom, 0, 200, m.bottom),
      left: readNumber(left, 0, 200, m.left), right: readNumber(right, 0, 200, m.right),
    },
  };
}

// A grid to pick the size of a new table, plus number fields for larger tables.
export async function insertTableDialog() {
  const rows = numberInput(3, 1, 400);
  const columns = numberInput(3, 1, 50);
  const grid = el('div', { class: 'table-picker' });
  const cells = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 10; c++) {
      const cell = el('div', { class: 'tp-cell' });
      cell.dataset.r = r;
      cell.dataset.c = c;
      cells.push(cell);
      grid.append(cell);
    }
  }
  const mark = (R, C) => {
    for (const cell of cells) cell.classList.toggle('on', Number(cell.dataset.r) < R && Number(cell.dataset.c) < C);
  };
  mark(3, 3);
  let chosen = null;
  grid.addEventListener('mouseover', (e) => {
    const cell = e.target.closest('.tp-cell');
    if (!cell) return;
    mark(Number(cell.dataset.r) + 1, Number(cell.dataset.c) + 1);
    rows.value = String(Number(cell.dataset.r) + 1);
    columns.value = String(Number(cell.dataset.c) + 1);
  });
  const content = el('div', null, grid,
    el('div', { class: 'form-grid' }, field(t('Rows:'), rows), field(t('Columns:'), columns)));
  const result = await dialog(t('Insert table...').replace(/\.\.\.$/, ''), content, okCancel(), {
    onOpen: (close) => grid.addEventListener('click', (e) => {
      const cell = e.target.closest('.tp-cell');
      if (!cell) return;
      chosen = { rows: Number(cell.dataset.r) + 1, columns: Number(cell.dataset.c) + 1 };
      close(true);
    }),
  });
  if (!result) return null;
  return chosen || { rows: readNumber(rows, 1, 400, 3), columns: readNumber(columns, 1, 50, 3) };
}

// Creating or changing a style (as Word's "Modify Style"): properties, font, paragraph, border.
export async function styleDialog(style, styles, isNew, fonts) {
  const builtIn = !isNew && isBuiltIn(style.id);
  const name = el('input', { type: 'text', value: styleLabel(style) });
  name.disabled = builtIn;
  const type = select([['paragraph', t('Paragraph')], ['character', t('Character')]], style.type || 'paragraph');
  type.disabled = !isNew;
  const next = select(styles.paragraphStyles().map((s) => [s.id, styleLabel(s)]), style.next || 'normal');
  const quick = checkbox(t('Add to the Styles gallery'), style.quick);
  // font
  const family = fontSelect(fonts, style.family, t('Default font of the document'));
  const size = numberInput(style.size || '', 0, 400, 0.5);
  const bold = checkbox(t('Bold'), style.bold);
  const italic = checkbox(t('Italic'), style.italic);
  const underline = checkbox(t('Underline'), style.underline);
  const smallCaps = checkbox(t('Small capitals'), style.smallCaps);
  const allCaps = checkbox(t('All capitals'), style.allCaps);
  const color = colorButton(style.color, { onChange: () => update() });
  const spacing = numberInput(style.spacing, -50, 200, 0.05);
  const position = select([['', t('Normal')], ['super', t('Superscript')], ['sub', t('Subscript')]], style.vertAlign || '');
  // paragraph
  const align = select([['left', t('Left')], ['center', t('Centered')], ['right', t('Right')], ['justify', t('Justified')]], style.align);
  const before = numberInput(style.before, 0, 500, 1);
  const after = numberInput(style.after, 0, 500, 1);
  const lineHeight = select([['100', '1,0'], ['115', '1,15'], ['150', '1,5'], ['200', '2,0'], ['250', '2,5'], ['300', '3,0']],
    String(style.lineHeight));
  const indent = numberInput(style.indent, 0, 500, 1);
  const right = numberInput(style.right, 0, 500, 1);
  const firstLine = numberInput(style.firstLine, -500, 500, 1);
  const contextual = checkbox(t("Don't add space between paragraphs of the same style"), style.contextual);
  const level = select([['0', t('Body text')], ...[1, 2, 3, 4, 5, 6].map((n) => [String(n), t('Level %1', n)])], String(style.headingLevel));
  level.disabled = !isNew;
  const border = select([['', t('None')], ['bottom', t('Bottom border')], ['top-bottom', t('Top and bottom border')], ['box', t('Box')]], style.border || '');
  const borderColor = colorButton(style.borderColor, { onChange: () => update() });
  const shading = colorButton(style.shading, { empty: 'none', onChange: () => update() });
  const preview = el('div', { class: 'style-preview' }, el('p', null, t('Previous paragraph')),
    el('p', { class: 'style-preview-own' }, t('Sample text of the style. Sample text of the style. Sample text of the style.')),
    el('p', null, t('Following paragraph')));

  const result = () => ({
    ...style,
    name: builtIn ? style.name : (name.value.trim() || style.id).slice(0, 64),
    type: type.value, quick: quick.input.checked,
    family: family.value,
    size: type.value === 'character' ? readNumber(size, 0, 400, 0) : readNumber(size, 1, 400, style.size || 11),
    bold: bold.input.checked, italic: italic.input.checked, underline: underline.input.checked,
    smallCaps: smallCaps.input.checked, allCaps: allCaps.input.checked, color: color.value,
    spacing: readNumber(spacing, -50, 200, 0), vertAlign: type.value === 'character' ? position.value : '',
    align: align.value,
    before: readNumber(before, 0, 500, 0), after: readNumber(after, 0, 500, 0),
    lineHeight: Number(lineHeight.value), indent: readNumber(indent, 0, 500, 0), right: readNumber(right, 0, 500, 0),
    firstLine: readNumber(firstLine, -500, 500, 0), contextual: contextual.input.checked,
    headingLevel: type.value === 'character' ? 0 : Number(level.value), next: next.value,
    border: border.value, borderColor: border.value ? borderColor.value : '', shading: shading.value,
  });
  const paragraphOnly = [];
  const characterOnly = [];
  const section = (title, ...children) => el('div', { class: 'style-section' }, el('div', { class: 'form-section' }, title), ...children);
  const paragraphSection = section(t('Paragraph'),
    el('div', { class: 'form-grid' },
      field(t('Alignment:'), align), field(t('Line spacing:'), lineHeight),
      field(t('Space before:') + ' (pt)', before), field(t('Space after:') + ' (pt)', after),
      field(t('Left indent:') + ' (pt)', indent), field(t('Right indent:') + ' (pt)', right),
      field(t('First line:') + ' (pt)', firstLine), field(t('Outline level:'), level)),
    contextual.node);
  const borderSection = section(t('Borders and shading'),
    el('div', { class: 'form-grid' }, field(t('Border:'), border), field(t('Border color:'), borderColor.node), field(t('Shading:'), shading.node)));
  paragraphOnly.push(paragraphSection, borderSection, field(t('Style for the following paragraph:'), next));
  const positionField = field(t('Position:'), position);
  characterOnly.push(positionField);
  const content = el('div', { class: 'style-dialog' },
    section(t('Properties'), el('div', { class: 'form-grid' },
      field(t('Name:'), name), field(t('Style type:'), type), paragraphOnly[2], quick.node)),
    section(t('Font'), el('div', { class: 'form-grid' },
      field(t('Font:'), family), field(t('Size:') + ' (pt)', size),
      el('div', { class: 'form-row' }, bold.node, italic.node, underline.node),
      el('div', { class: 'form-row' }, smallCaps.node, allCaps.node),
      field(t('Font color:'), color.node), field(t('Character spacing:') + ' (pt)', spacing), positionField)),
    paragraphSection, borderSection,
    el('div', { class: 'form-section' }, t('Preview')), preview);
  function update() {
    const r = result();
    const character = r.type === 'character';
    for (const node of paragraphOnly) node.hidden = character;
    for (const node of characterOnly) node.hidden = !character;
    const own = preview.querySelector('.style-preview-own');
    own.setAttribute('style', styleDeclarations({ ...r, size: Math.min(r.size || 11, 28) }));
    if (character) own.style.margin = '6px 0';
  }
  content.addEventListener('input', update);
  content.addEventListener('change', update);
  update();
  if (!await dialog(isNew ? t('Create New Style from Formatting') : t('Modify Style'), content, okCancel(), { wide: true })) return null;
  return result();
}

// The names of the built-in styles as Word shows them.
const STYLE_NAMES = () => ({
  normal: t('Normal'), noSpacing: t('No Spacing'), title: t('Title'), subtitle: t('Subtitle'), subtleEmphasis: t('Subtle Emphasis'),
  emphasis: t('Emphasis'), intenseEmphasis: t('Intense Emphasis'), strong: t('Strong'), quote: t('Quote'), intenseQuote: t('Intense Quote'),
  subtleReference: t('Subtle Reference'), intenseReference: t('Intense Reference'), bookTitle: t('Book Title'),
  listParagraph: t('List Paragraph'), caption: t('Caption'), footnoteText: t('Footnote Text'), endnoteText: t('Endnote Text'),
  header: t('Header'), footer: t('Footer'), footnoteReference: t('Footnote Reference'), endnoteReference: t('Endnote Reference'),
  hyperlink: t('Hyperlink'),
});

export function styleLabel(style) {
  const m = /^heading([1-6])$/.exec(style.id);
  if (m) return t('Heading %1', m[1]);
  if (isBuiltIn(style.id)) return STYLE_NAMES()[style.id] || style.id;
  return style.name || style.id;
}

export function fontSelect(fonts, value, defaultLabel) {
  const options = defaultLabel ? [['', defaultLabel]] : [];
  const list = [...new Set([...(value ? [value] : []), ...fonts])].sort((a, b) => a.localeCompare(b));
  const s = select([...options, ...list.map((f) => [f, f])], value || '');
  return s;
}

// The font dialog (Ctrl+D): font, size, style, colour, effects and spacing of the selected text.
export async function fontDialog(current, fonts) {
  const family = fontSelect(fonts, current.family, null);
  const size = numberInput(current.size || 11, 1, 1638, 0.5);
  const bold = checkbox(t('Bold'), current.bold);
  const italic = checkbox(t('Italic'), current.italic);
  const underlineStyle = select([['none', t('None')], ['solid', t('Single')], ['double', 'Double'], ['dotted', t('Dotted')],
    ['dashed', t('Dashed')], ['wavy', t('Wave')]], current.underline || 'none');
  const underlineColor = colorButton(current.underlineColor === current.color ? '' : current.underlineColor, { onChange: () => update() });
  const color = colorButton(current.color, { onChange: () => update() });
  const strike = checkbox(t('Strikethrough'), current.strike);
  const overline = checkbox(t('Overline'), current.overline);
  const caps = select([['none', t('As typed')], ['small-caps', t('Small capitals')], ['uppercase', t('All capitals')],
    ['lowercase', t('All lowercase')], ['capitalize', t('Capitalize each word')]], current.caps || 'none');
  const position = select([['baseline', t('Normal')], ['super', t('Superscript')], ['sub', t('Subscript')]], current.position || 'baseline');
  const spacing = numberInput(current.spacing ?? 0, -50, 200, 1);
  const scale = numberInput(current.scale ?? 100, 25, 400, 1);
  const kerning = checkbox(t('Kerning'), current.kerning !== false);
  // OpenType features
  const ot = dialogValues(cssToFeatures(current.features));
  const ligatures = select([['default', t('As the font sets them')], ['none', t('None')], ['standard', t('Standard')],
    ['contextual', t('Standard and contextual')], ['all', t('All')]], ot.ligatures);
  const numForm = select([['default', t('Default')], ['lining', t('Lining')], ['oldstyle', t('Old-style')]], ot.numForm);
  const numSpacing = select([['default', t('Default')], ['proportional', t('Proportional')], ['tabular', t('Tabular')]], ot.numSpacing);
  const styleSet = select([['0', t('Default')], ...Array.from({ length: 20 }, (_, i) => [String(i + 1), String(i + 1)])], String(ot.set));
  const calt = checkbox(t('Contextual alternates'), ot.calt);
  const frac = checkbox(t('Fractions'), ot.frac);
  const ordn = checkbox(t('Ordinals'), ot.ordn);
  const zero = checkbox(t('Slashed zero'), ot.zero);
  const swsh = checkbox(t('Swashes'), ot.swsh);
  const caseForms = checkbox(t('Case-sensitive forms'), ot.case);
  const features = () => featuresToCss(featuresFromDialog({
    ligatures: ligatures.value, numForm: numForm.value, numSpacing: numSpacing.value, set: Number(styleSet.value),
    calt: calt.input.checked, frac: frac.input.checked, ordn: ordn.input.checked, zero: zero.input.checked,
    swsh: swsh.input.checked, case: caseForms.input.checked,
  }));
  const preview = el('div', { class: 'font-preview' }, 'AaBbYyZz 0123 1/2 fi ffl 1st – WordSpace');
  const update = () => {
    const s = preview.style;
    s.fontFamily = family.value ? `"${family.value}"` : '';
    s.fontSize = `${Math.min(48, Number(size.value) || 11)}pt`;
    s.fontWeight = bold.input.checked ? 'bold' : 'normal';
    s.fontStyle = italic.input.checked ? 'italic' : 'normal';
    const lines = [];
    if (underlineStyle.value !== 'none') lines.push('underline');
    if (strike.input.checked) lines.push('line-through');
    if (overline.input.checked) lines.push('overline');
    s.textDecorationLine = lines.join(' ') || 'none';
    s.textDecorationStyle = underlineStyle.value === 'none' ? '' : underlineStyle.value;
    s.textDecorationColor = underlineColor.value || 'currentcolor';
    s.color = color.value || '';
    s.fontVariant = caps.value === 'small-caps' ? 'small-caps' : 'normal';
    s.textTransform = ['uppercase', 'lowercase', 'capitalize'].includes(caps.value) ? caps.value : 'none';
    s.letterSpacing = `${(Number(spacing.value) || 0) / 100}em`;
    s.fontStretch = `${Number(scale.value) || 100}%`;
    s.fontKerning = kerning.input.checked ? 'auto' : 'none';
    s.fontFeatureSettings = features() || 'normal';
  };
  const content = el('div', null,
    el('div', { class: 'form-grid' },
      field(t('Font:'), family), field(t('Size:') + ' (pt)', size),
      el('div', { class: 'form-row' }, bold.node, italic.node),
      field(t('Font color:'), color.node),
      field(t('Underline:'), underlineStyle), field(t('Underline color:'), underlineColor.node),
      el('div', { class: 'form-row' }, strike.node, overline.node, kerning.node),
      field(t('Capitalization:'), caps), field(t('Position:'), position),
      field(t('Spacing:') + ' (%)', spacing), field(t('Scale:') + ' (%)', scale)),
    el('div', { class: 'form-section' }, 'OpenType'),
    el('div', { class: 'form-grid' },
      field(t('Ligatures:'), ligatures), field(t('Stylistic set:'), styleSet),
      field(t('Number forms:'), numForm), field(t('Number spacing:'), numSpacing),
      el('div', { class: 'form-row' }, calt.node, frac.node, ordn.node),
      el('div', { class: 'form-row' }, zero.node, swsh.node, caseForms.node)),
    el('div', { class: 'form-section' }, t('Preview')), preview);
  content.addEventListener('input', update);
  content.addEventListener('change', update);
  update();
  if (!await dialog(t('Font'), content, okCancel(), { wide: true })) return null;
  return {
    family: family.value, size: readNumber(size, 1, 1638, 11), bold: bold.input.checked, italic: italic.input.checked,
    underline: underlineStyle.value, underlineColor: underlineColor.value, color: color.value,
    strike: strike.input.checked, overline: overline.input.checked, caps: caps.value, position: position.value,
    spacing: readNumber(spacing, -50, 200, 0), scale: readNumber(scale, 25, 400, 100), kerning: kerning.input.checked,
    features: features(),
  };
}

export async function headerFooterOptionsDialog(hf) {
  const first = checkbox(t('Different first page'), hf.differentFirstPage);
  const oddEven = checkbox(t('Different odd and even pages'), hf.differentOddEven);
  const format = select([['arabic', '1, 2, 3'], ['roman', 'I, II, III'], ['lowerRoman', 'i, ii, iii'], ['lower', 'a, b, c'], ['upper', 'A, B, C']],
    hf.numberFormat);
  const start = numberInput(hf.firstNumber, -100000, 100000, 1);
  const content = el('div', { class: 'form-grid' }, first.node, oddEven.node,
    field(t('Page number format:'), format), field(t('Start numbering at:'), start));
  if (!await dialog(t('Header and footer options'), content, okCancel())) return null;
  return {
    differentFirstPage: first.input.checked, differentOddEven: oddEven.input.checked,
    numberFormat: format.value, firstNumber: Math.round(readNumber(start, -100000, 100000, 1)),
  };
}

export async function cropDialog() {
  const inputs = ['Left:', 'Top:', 'Right:', 'Bottom:'].map(() => numberInput(0, 0, 95, 1));
  const content = el('div', { class: 'form-grid' },
    ['Left:', 'Top:', 'Right:', 'Bottom:'].map((label, i) => field(t(label) + ' (%)', inputs[i])));
  if (!await dialog(t('Crop image...').replace(/\.\.\.$/, ''), content, okCancel())) return null;
  const [left, top, right, bottom] = inputs.map((i) => readNumber(i, 0, 95, 0));
  if (left + right >= 100 || top + bottom >= 100) return null;
  return { left, top, right, bottom };
}

export async function shapeDialog() {
  const kinds = [['rectangle', t('Rectangle')], ['rounded', t('Rounded rectangle')], ['ellipse', t('Ellipse')],
    ['triangle', t('Triangle')], ['diamond', t('Diamond')], ['star', t('Star')], ['arrow', t('Arrow')]];
  const kind = select(kinds, 'rectangle');
  const width = numberInput(4, 0.2, 40, 0.1);
  const height = numberInput(3, 0.2, 40, 0.1);
  const fill = checkbox(t('Fill the shape'), true);
  const fillColor = colorButton('#4472c4', { empty: 'none' });
  const outline = colorButton('#2f528f', { empty: 'none' });
  const outlineWidth = numberInput(1.5, 0, 20, 0.5);
  const content = el('div', { class: 'form-grid' }, field(t('Shape:'), kind),
    field(t('Width:') + ' (cm)', width), field(t('Height:') + ' (cm)', height),
    el('div', { class: 'form-row' }, fill.node, fillColor.node),
    field(t('Outline color:'), outline.node), field(t('Outline width:') + ' (pt)', outlineWidth));
  if (!await dialog(t('Insert shape'), content, okCancel())) return null;
  const cm = 96 / 2.54;
  return {
    kind: kind.value, width: readNumber(width, 0.2, 40, 4) * cm, height: readNumber(height, 0.2, 40, 3) * cm,
    fill: fill.input.checked && !!fillColor.value, fillColor: fillColor.value || '#ffffff', outline: outline.value || 'none',
    outlineWidth: readNumber(outlineWidth, 0, 20, 1.5) * 96 / 72,
  };
}

export async function settingsDialog(settings, spellLanguages) {
  const language = select([['system', t('System default')], ...LANGUAGES], settings.language || 'system');
  const theme = select([['system', t('Follow system')], ['light', t('Light')], ['dark', t('Dark')]], settings.theme || 'system');
  const format = select([['wsd', t('WordSpace document') + ' (.wsd)'], ['txtp', 'TextPAD (.txtp)'], ['html', 'HTML (.html)']],
    settings.defaultFormat || 'wsd');
  const lineEndings = select([['auto', t('Automatic (platform default)')], ['lf', t('Unix (LF)')], ['crlf', t('Windows (CRLF)')]],
    settings.lineEndings || 'auto');
  const author = el('input', { type: 'text', value: settings.author || '' });
  const autoList = checkbox(t('Create lists automatically while typing'), settings.autoList !== false);
  const spelling = checkbox(t('Check spelling while typing'), settings.spellcheck !== false);
  const spellLanguage = select([['', t('Automatic')], ...spellLanguages.map((l) => [l, l])], (settings.spellLanguages || [])[0] || '');
  const content = el('div', { class: 'form-grid' },
    field(t('Interface language:'), language), field(t('Appearance:'), theme),
    field(t('Default file format:'), format), field(t('Line endings for plain text:'), lineEndings),
    field(t('Your name (for comments):'), author), autoList.node,
    el('div', { class: 'form-section' }, t('Proofing')), spelling.node,
    field(t('Default language of texts:'), spellLanguage));
  if (!await dialog(t('Settings'), content, okCancel(), { wide: true })) return null;
  return {
    language: language.value, theme: theme.value, defaultFormat: format.value, lineEndings: lineEndings.value,
    author: author.value.trim().slice(0, 100), autoList: autoList.input.checked, spellcheck: spelling.input.checked,
    spellLanguages: spellLanguage.value ? [spellLanguage.value] : [],
  };
}

export async function noteOptionsDialog(formats) {
  const choices = [['arabic', '1, 2, 3, ...'], ['roman', 'I, II, III, ...'], ['lower', 'a, b, c, ...'],
    ['upper', 'A, B, C, ...'], ['symbols', '*, †, ‡, ...']];
  const foot = select(choices, formats.foot);
  const end = select(choices, formats.end);
  const content = el('div', { class: 'form-grid' }, field(t('Footnotes:'), foot), field(t('Endnotes:'), end));
  if (!await dialog(t('Note numbering'), content, okCancel())) return null;
  return { foot: foot.value, end: end.value };
}
