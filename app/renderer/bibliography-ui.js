// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// The dialogs of the reference management: one source, the library of the document and the
// choice of sources for a citation.

import { dialog, el, message, okCancel } from './ui.js';
import { t } from './i18n.js';
import { FIELDS, TYPES, emptySource, importSources, toBibTeX, toRis, typeName } from './bibliography.js';

const LABELS = {
  title: 'Title:', container: 'Journal or book:', publisher: 'Publisher or institution:', place: 'Place:',
  year: 'Year:', volume: 'Volume:', issue: 'Issue:', pages: 'Pages:', url: 'URL:', accessed: 'Accessed on:',
  doi: 'DOI:', isbn: 'ISBN:', note: 'Note:',
};
// The labels above, marked for translation.
void [t('Title:'), t('Journal or book:'), t('Publisher or institution:'), t('Place:'), t('Year:'), t('Volume:'),
  t('Issue:'), t('Pages:'), t('URL:'), t('Accessed on:'), t('DOI:'), t('ISBN:'), t('Note:')];

function field(label, input) {
  return el('label', { class: 'field' }, el('span', null, label), input);
}

// Edits one source; resolves with the changed source or null.
export async function sourceDialog(source, library) {
  const type = el('select', null, TYPES.map((k) => el('option', { value: k }, typeName(k, t))));
  type.value = source.type;
  const people = (list) => {
    const area = el('textarea', { rows: 3, class: 'bib-people', placeholder: t('One person per line: Last name, First name') });
    area.value = list.join('\n');
    return area;
  };
  const authors = people(source.authors);
  const editors = people(source.editors);
  const inputs = {};
  for (const f of FIELDS) inputs[f] = el('input', { type: 'text', value: source[f] || '' });
  const editorsRow = field(t('Editors:'), editors);
  const sync = () => {
    editorsRow.hidden = type.value !== 'chapter';
    inputs.volume.closest('.field').hidden = type.value !== 'article';
    inputs.issue.closest('.field').hidden = type.value !== 'article';
  };
  const content = el('div', { class: 'form-grid bib-source' },
    field(t('Type:'), type),
    field(t('Authors:'), authors),
    editorsRow,
    ...FIELDS.map((f) => field(t(LABELS[f]), inputs[f])));
  type.addEventListener('change', sync);
  sync();
  const ok = await dialog(t('Source'), content, okCancel(), { wide: true });
  if (!ok) return null;
  const result = emptySource(type.value);
  const lines = (area) => area.value.split('\n').map((x) => x.trim()).filter(Boolean);
  result.authors = lines(authors);
  result.editors = type.value === 'chapter' ? lines(editors) : [];
  for (const f of FIELDS) result[f] = inputs[f].value.trim();
  if (type.value !== 'article') {
    result.volume = '';
    result.issue = '';
  }
  result.key = source.key || library.uniqueKey(result);
  return result;
}

// A list of the sources with a search field. options.multiple: checkboxes for a citation.
function sourceList(library, options = {}) {
  const search = el('input', { type: 'search', placeholder: t('Search'), class: 'bib-search' });
  const body = el('tbody');
  const table = el('table', { class: 'bib-table' },
    el('thead', null, el('tr', null, options.multiple ? el('th') : null,
      el('th', null, t('Authors')), el('th', null, t('Year')), el('th', null, t('Title')), el('th', null, t('Type')))),
    body);
  const checked = new Set(options.checked || []);
  let current = null;
  const render = () => {
    const q = search.value.trim().toLowerCase();
    body.replaceChildren();
    for (const s of library.sources) {
      const text = [s.key, s.authors.join(' '), s.title, s.year, s.container].join(' ').toLowerCase();
      if (q && !text.includes(q)) continue;
      const box = options.multiple ? el('input', { type: 'checkbox' }) : null;
      if (box) {
        box.checked = checked.has(s.key);
        box.addEventListener('change', () => (box.checked ? checked.add(s.key) : checked.delete(s.key)));
      }
      const row = el('tr', { class: s.key === current ? 'selected' : '', tabindex: -1 },
        box ? el('td', null, box) : null,
        el('td', null, s.authors.join('; ')), el('td', null, s.year), el('td', null, s.title), el('td', null, typeName(s.type, t)));
      row.addEventListener('click', (event) => {
        current = s.key;
        for (const r of body.children) r.classList.toggle('selected', r === row);
        if (box && event.target !== box) {
          box.checked = !box.checked;
          box.dispatchEvent(new Event('change'));
        }
      });
      row.addEventListener('dblclick', () => options.onActivate?.(s.key));
      body.append(row);
    }
    if (!body.children.length) body.append(el('tr', null, el('td', { colspan: 5, class: 'bib-empty' }, t('No sources'))));
  };
  search.addEventListener('input', render);
  render();
  return {
    node: el('div', { class: 'bib-list' }, search, el('div', { class: 'bib-scroll' }, table)),
    render,
    current: () => current,
    checked: () => library.sources.map((s) => s.key).filter((k) => checked.has(k)),
  };
}

// Manages the library: resolves with the changed copy, or null when the dialog was cancelled.
// files: {pick(filters), save(name, filters, text)} for importing and exporting.
export async function libraryDialog(original, files) {
  const library = original.clone();
  const edit = async (key) => {
    const s = key ? library.find(key) : emptySource();
    if (!s) return;
    const changed = await sourceDialog(s, library);
    if (!changed) return;
    library.set(changed);
    list.render();
  };
  const list = sourceList(library, { onActivate: (key) => edit(key) });
  const style = el('select', null,
    el('option', { value: 'author-year' }, t('Author and year, e.g. (Miller 2020)')),
    el('option', { value: 'numeric' }, t('Numbers, e.g. [1]')));
  style.value = library.style;
  style.addEventListener('change', () => { library.style = style.value; });
  const button = (label, run) => el('button', { type: 'button', onclick: run }, label);
  const buttons = el('div', { class: 'bib-buttons' },
    button(t('New source...'), () => edit(null)),
    button(t('Edit...'), () => edit(list.current())),
    button(t('Delete'), () => {
      if (!list.current()) return;
      library.remove(list.current());
      list.render();
    }),
    button(t('Import...'), async () => {
      const file = await files.pick([{ name: 'BibTeX, RIS', extensions: ['bib', 'ris'] }]);
      if (!file) return;
      try {
        const text = new TextDecoder().decode(file.data);
        importSources(library, text, file.name.split('.').pop().toLowerCase());
        list.render();
      } catch {
        message(t('Import sources'), t('The file could not be read.'));
      }
    }),
    button(t('Export...'), async () => {
      if (library.isEmpty) return;
      const path = await files.save('sources.bib', [{ name: 'BibTeX', extensions: ['bib'] }, { name: 'RIS', extensions: ['ris'] }]);
      if (!path) return;
      try {
        await files.write(path, /\.ris$/i.test(path) ? toRis(library.sources) : toBibTeX(library.sources));
      } catch {
        message(t('Export sources'), t('The file could not be written.'));
      }
    }));
  const content = el('div', { class: 'bib-manager' },
    el('div', { class: 'bib-main' }, list.node, buttons),
    field(t('Citation style:'), style));
  const ok = await dialog(t('Manage sources'), content, okCancel(), { wide: true });
  return ok ? library : null;
}

// Chooses the sources and the page of a citation: resolves with {keys, locator} or null.
// checked: the keys of the citation that is edited.
export async function citationDialog(library, checked = [], locator = '') {
  const list = sourceList(library, { multiple: true, checked });
  const page = el('input', { type: 'text', value: locator, placeholder: t('e.g. p. 12') });
  const content = el('div', { class: 'bib-manager' }, list.node, field(t('Page or passage:'), page));
  const ok = await dialog(t('Insert citation'), content, okCancel(), {
    wide: true,
    validate: () => list.checked().length > 0,
  });
  return ok ? { keys: list.checked(), locator: page.value.trim() } : null;
}
