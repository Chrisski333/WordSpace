// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// The dialogs of the lists (as in Word): a new bullet, a new number format, the numbering
// value, the list indents and a new multilevel list with all nine levels.

import { dialog, el, okCancel } from './ui.js';
import { t } from './i18n.js';
import { colorButton } from './colors.js';
import { BULLET_LIBRARY, LIST_FORMATS, MAX_LEVELS, cleanLevel, formatListNumber, markerText } from './lists.js';

const PT_CM = 2.54 / 72;
const cm = (pt) => String(Math.round(pt * PT_CM * 100) / 100);
const pt = (text, fallback) => {
  const v = parseFloat(String(text).replace(',', '.'));
  return Number.isFinite(v) ? Math.round((v / PT_CM) * 10) / 10 : fallback;
};

// The names of the number styles as Word shows them: the first numbers in that style.
const formatNames = () => Object.fromEntries(LIST_FORMATS.map((f) => [f,
  f === 'bullet' ? t('Bullet') : f === 'none' ? t('(none)') : [1, 2, 3].map((n) => formatListNumber(n, f)).join(', ') + ', ...']));
const field = (label, input) => el('label', { class: 'field' }, el('span', null, label), input);
const check = (input, label) => el('label', { class: 'check' }, input, el('span', null, label));
const row = (...children) => el('span', { class: 'form-row' }, ...children);

function select(options, value) {
  const s = el('select', null, options.map(([v, label]) => el('option', { value: v }, label)));
  s.value = value;
  return s;
}

function alignSelect(value) {
  return select([['left', t('Left')], ['center', t('Centered')], ['right', t('Right')]], value);
}

function followSelect(value) {
  return select([['tab', t('Tab character')], ['space', t('Space')], ['nothing', t('Nothing')]], value);
}

// A colour as in Word ('' = automatic, the colour of the text). Fires 'input' on .input when changed.
function colorInput(value) {
  const button = colorButton(value, { onChange: () => button.node.dispatchEvent(new Event('input', { bubbles: true })) });
  return { input: button.node, node: button.node, value: () => button.value, set: (v) => { button.value = v; } };
}

// The preview of a few items of a level (or of all levels).
function previewOf(levels, onlyLevel = null) {
  const box = el('div', { class: 'list-preview' });
  const counters = [];
  const lines = onlyLevel === null ? levels.map((_, l) => [l, 1]).slice(0, MAX_LEVELS) : [[onlyLevel, 3]];
  for (const [level, count] of lines) {
    for (let i = 0; i < count; i++) {
      counters[level] = counters[level] === undefined ? levels[level].start : counters[level] + 1;
      counters.length = level + 1;
      for (let k = 0; k < level; k++) if (counters[k] === undefined) counters[k] = levels[k].start;
      const def = levels[level];
      const marker = el('span', { class: 'list-preview-marker' }, markerText(levels, level, counters));
      if (def.font) marker.style.fontFamily = `"${def.font}"`;
      if (def.color) marker.style.color = def.color;
      if (def.bold) marker.style.fontWeight = 'bold';
      if (def.italic) marker.style.fontStyle = 'italic';
      if (def.format === 'bullet' && def.picture) {
        marker.textContent = '';
        marker.append(el('img', { src: def.picture, class: 'list-preview-picture', alt: '' }));
      }
      const scale = 0.6;
      const line = el('div', { class: 'list-preview-line' }, marker, el('span', { class: 'list-preview-text' }));
      line.style.paddingLeft = `${Math.max(0, def.pos) * scale}px`;
      marker.style.minWidth = `${Math.max(0, def.indent - def.pos) * scale}px`;
      marker.style.textAlign = def.align;
      box.append(line);
    }
  }
  return box;
}

// Define new bullet: the symbol, its font, colour and alignment.
export async function bulletDialog(level, levelIndex, { pickPicture } = {}) {
  const def = { ...level };
  let picture = def.format === 'bullet' ? def.picture || '' : '';
  const pictureButton = el('button', { type: 'button', onclick: async () => {
    const chosen = pickPicture ? await pickPicture() : null;
    if (chosen) {
      picture = chosen;
      update();
    }
  } }, t('Picture...'));
  const symbolButton = el('button', { type: 'button', onclick: () => {
    picture = '';
    update();
    symbol.focus();
  } }, t('Symbol...'));
  const symbol = el('input', { type: 'text', maxlength: 2, value: def.format === 'bullet' ? def.text : '•', class: 'symbol-input' });
  const symbols = el('div', { class: 'symbol-grid' }, [...BULLET_LIBRARY.map((b) => b.text), '·', '○', '●', '■', '♦', '✔', '✗', '☐', '☑', '➤', '⇒', '♥', '☺', '§', '¶', '+', '*', '>']
    .map((c) => el('button', { type: 'button', class: 'symbol-button', onclick: () => { symbol.value = c; picture = ''; update(); } }, c)));
  const font = el('input', { type: 'text', value: def.font, placeholder: t('As the text') });
  const color = colorInput(def.color);
  const align = alignSelect(def.align);
  const preview = el('div');
  const levelsFor = () => {
    const l = cleanLevel({ ...def, format: 'bullet', text: symbol.value || '•', font: font.value.trim(), color: color.value(), align: align.value, picture }, levelIndex);
    return Array.from({ length: levelIndex + 1 }, (_, i) => (i === levelIndex ? l : cleanLevel({ format: 'none', text: '' }, i)));
  };
  function update() {
    preview.replaceChildren(previewOf(levelsFor(), levelIndex));
  }
  for (const input of [symbol, font, align, color.input]) input.addEventListener('input', update);
  update();
  symbol.addEventListener('input', () => { picture = ''; });
  const content = el('div', { class: 'form-grid' },
    el('div', { class: 'field-title' }, t('Bullet character')), row(symbolButton, pictureButton),
    field(t('Symbol:'), symbol), symbols, field(t('Font:'), font), field(t('Color:'), color.node), field(t('Alignment:'), align),
    el('div', { class: 'field-title' }, t('Preview')), preview);
  if (!await dialog(t('Define new bullet'), content, okCancel())) return null;
  return levelsFor()[levelIndex];
}

// Define new number format: the style, the text around the number, the start and alignment.
export async function numberFormatDialog(levels, levelIndex) {
  const def = { ...levels[levelIndex] };
  const placeholder = `%${levelIndex + 1}`;
  const at = def.text.indexOf(placeholder);
  const style = select(LIST_FORMATS.filter((f) => f !== 'bullet').map((f) => [f, formatNames()[f]]), def.format === 'bullet' ? 'decimal' : def.format);
  const before = el('input', { type: 'text', maxlength: 20, value: at >= 0 ? def.text.slice(0, at) : '' });
  const after = el('input', { type: 'text', maxlength: 20, value: at >= 0 ? def.text.slice(at + placeholder.length) : '.' });
  const start = el('input', { type: 'number', min: 0, max: 32767, value: String(def.start) });
  const font = el('input', { type: 'text', value: def.font, placeholder: t('As the text') });
  const color = colorInput(def.color);
  const bold = el('input', { type: 'checkbox' });
  bold.checked = def.bold;
  const italic = el('input', { type: 'checkbox' });
  italic.checked = def.italic;
  const align = alignSelect(def.align);
  const sample = el('span', { class: 'number-sample' });
  const preview = el('div');
  const levelsFor = () => {
    const l = cleanLevel({ ...def, format: style.value, text: `${before.value}${style.value === 'none' ? '' : placeholder}${after.value}`,
      start: parseInt(start.value, 10) || 0, font: font.value.trim(), color: color.value(), bold: bold.checked, italic: italic.checked,
      align: align.value }, levelIndex);
    return levels.map((x, i) => (i === levelIndex ? l : x));
  };
  const update = () => {
    const all = levelsFor();
    sample.textContent = formatListNumber(all[levelIndex].start, all[levelIndex].format);
    preview.replaceChildren(previewOf(all, levelIndex));
  };
  for (const input of [style, before, after, start, font, align, bold, italic, color.input]) input.addEventListener('input', update);
  update();
  const content = el('div', { class: 'form-grid' },
    field(t('Number style:'), style),
    field(t('Formatting of the number:'), row(before, sample, after)),
    field(t('Start at:'), start),
    field(t('Font:'), font), field(t('Color:'), color.node), row(check(bold, t('Bold')), check(italic, t('Italic'))),
    field(t('Alignment:'), align),
    el('div', { class: 'field-title' }, t('Preview')), preview);
  if (!await dialog(t('Define new number format'), content, okCancel())) return null;
  return levelsFor()[levelIndex];
}

// Set numbering value: a new list or the previous one continued, and the value.
export async function numberingValueDialog(value, canContinue) {
  const fresh = el('input', { type: 'radio', name: 'numbering-mode', checked: true });
  const cont = el('input', { type: 'radio', name: 'numbering-mode', disabled: !canContinue });
  const number = el('input', { type: 'number', min: 0, max: 32767, value: String(value) });
  const sync = () => { number.disabled = cont.checked; };
  fresh.addEventListener('change', sync);
  cont.addEventListener('change', sync);
  const content = el('div', { class: 'form-grid' },
    check(fresh, t('Start new list')), check(cont, t('Continue from previous list')),
    field(t('Set value to:'), number));
  if (!await dialog(t('Set numbering value'), content, okCancel())) return null;
  return { mode: cont.checked ? 'continue' : 'new', value: Math.max(0, parseInt(number.value, 10) || 0) };
}

// Adjust list indents: number position, text indent and what follows the number.
export async function indentDialog(level) {
  const pos = el('input', { type: 'text', value: cm(level.pos) });
  const indent = el('input', { type: 'text', value: cm(level.indent) });
  const follow = followSelect(level.follow);
  const content = el('div', { class: 'form-grid' },
    field(t('Number position:'), row(pos, ' cm')), field(t('Text indent:'), row(indent, ' cm')),
    field(t('Follow number with:'), follow));
  if (!await dialog(t('Adjust list indents'), content, okCancel())) return null;
  return { pos: pt(pos.value, level.pos), indent: pt(indent.value, level.indent), follow: follow.value };
}

// Define new multilevel list: every level with style, text, start, positions and format.
export async function multilevelDialog(start, levelIndex = 0) {
  const levels = start.map((l) => ({ ...l }));
  let current = levelIndex;
  const list = el('div', { class: 'level-list', role: 'listbox' });
  const buttons = levels.map((_, i) => el('button', { type: 'button', class: 'level-button', onclick: () => choose(i) }, String(i + 1)));
  list.append(...buttons);
  const style = select(LIST_FORMATS.map((f) => [f, formatNames()[f]]), 'decimal');
  const text = el('input', { type: 'text', maxlength: 60 });
  const include = select([['', t('Include level number from:')], ...levels.map((_, i) => [String(i + 1), t('Level %1').replace('%1', String(i + 1))])], '');
  const startAt = el('input', { type: 'number', min: 0, max: 32767 });
  const legal = el('input', { type: 'checkbox' });
  const align = alignSelect('left');
  const pos = el('input', { type: 'text' });
  const indent = el('input', { type: 'text' });
  const follow = followSelect('tab');
  const font = el('input', { type: 'text', placeholder: t('As the text') });
  const color = colorInput('');
  const bold = el('input', { type: 'checkbox' });
  const italic = el('input', { type: 'checkbox' });
  const restart = el('select');
  const restartField = field(t('Restart list after:'), restart);
  const preview = el('div');
  const hint = el('div', { class: 'field-hint' }, t('In the number format, %1 to %9 stand for the numbers of the levels; for a bullet, enter the symbol.'));
  let loading = false;
  function load() {
    loading = true;
    const l = levels[current];
    buttons.forEach((b, i) => b.classList.toggle('checked', i === current));
    style.value = l.format;
    text.value = l.text;
    startAt.value = String(l.start);
    legal.checked = l.legal;
    align.value = l.align;
    pos.value = cm(l.pos);
    indent.value = cm(l.indent);
    follow.value = l.follow;
    font.value = l.font;
    color.set(l.color);
    bold.checked = l.bold;
    italic.checked = l.italic;
    restart.replaceChildren(el('option', { value: '0' }, t('(never)')),
      ...Array.from({ length: current }, (_, i) => el('option', { value: String(i + 1) }, t('Level %1').replace('%1', String(i + 1)))));
    restart.value = String(l.restart);
    restartField.hidden = current === 0;
    loading = false;
    preview.replaceChildren(previewOf(levels));
  }
  function store() {
    if (loading) return;
    const old = levels[current];
    let value = text.value;
    if (style.value === 'bullet' && old.format !== 'bullet' && /%\d/.test(value)) value = '•';
    if (style.value !== 'bullet' && style.value !== 'none' && old.format === 'bullet') value = `%${current + 1}.`;
    if (value !== text.value) text.value = value;
    levels[current] = cleanLevel({ format: style.value, text: value, start: parseInt(startAt.value, 10) || 0, legal: legal.checked,
      align: align.value, pos: pt(pos.value, old.pos), indent: pt(indent.value, old.indent), follow: follow.value,
      font: font.value.trim(), color: color.value(), bold: bold.checked, italic: italic.checked, size: old.size,
      restart: current === 0 ? 0 : Number(restart.value), picture: style.value === 'bullet' && value === old.text ? old.picture : '' }, current);
    preview.replaceChildren(previewOf(levels));
  }
  function choose(i) {
    store();
    current = i;
    load();
  }
  include.addEventListener('change', () => {
    if (!include.value) return;
    const pos2 = text.selectionStart ?? text.value.length;
    text.value = text.value.slice(0, pos2) + `%${include.value}` + text.value.slice(text.selectionEnd ?? pos2);
    include.value = '';
    store();
  });
  for (const input of [style, text, startAt, legal, align, pos, indent, follow, font, bold, italic, restart, color.input]) {
    input.addEventListener('input', store);
    input.addEventListener('change', store);
  }
  load();
  const content = el('div', { class: 'multilevel-dialog' },
    el('div', { class: 'multilevel-side' }, el('div', { class: 'field-title' }, t('Level')), list),
    el('div', { class: 'form-grid' },
      field(t('Number style:'), style),
      field(t('Formatting of the number:'), row(text, include)), hint,
      field(t('Start at:'), startAt), restartField, check(legal, t('Legal style numbering')),
      field(t('Number alignment:'), align),
      field(t('Aligned at:'), row(pos, ' cm')), field(t('Text indent at:'), row(indent, ' cm')),
      field(t('Follow number with:'), follow),
      field(t('Font:'), font), field(t('Color:'), color.node), row(check(bold, t('Bold')), check(italic, t('Italic'))),
      el('div', { class: 'field-title' }, t('Preview')), preview));
  if (!await dialog(t('Define new multilevel list'), content, okCancel(), { wide: true })) return null;
  store();
  return levels;
}
