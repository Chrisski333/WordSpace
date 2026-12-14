// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Comments: remarks attached to a part of the text, shown in a panel beside the pages.
//
// The commented text is wrapped in <span data-comment="id"> (several spans when it crosses
// paragraphs), so the mark moves with the text, survives copy and paste and is undone and redone
// with it. The comments themselves (author, date, text, done) are kept in a Comments store. A
// comment whose text was deleted is not shown and not saved, but it is kept until the document is
// closed, so that undo brings it back. A reply belongs to a comment (parent) and has no mark.

import { el, icon } from './ui.js';
import { t } from './i18n.js';

const MARKER = 'ws-comment-marker';
const MAX_ID = 1000000;

export class Comments extends EventTarget {
  constructor() {
    super();
    this.map = new Map();
    this.nextId = 1;
  }

  clear() {
    this.map.clear();
    this.nextId = 1;
  }

  // Comments read from a file ({id, author, date, text, done, parent}). Returns a map from the id in
  // the file to the id given here (they differ only for invalid or repeated ids).
  load(list) {
    this.clear();
    const ids = new Map();
    // comments before replies, so that every reply finds its comment
    const sorted = [...(list || [])].sort((a, b) => (a.parent ? 1 : 0) - (b.parent ? 1 : 0));
    for (const c of sorted) {
      let id = Number(c.id);
      if (!Number.isInteger(id) || id <= 0 || id > MAX_ID || this.map.has(id)) id = this.nextId;
      let parent = 0;
      if (c.parent) {
        parent = ids.get(String(c.parent)) || 0;
        if (!parent) continue;  // a reply to an unknown comment
        if (this.map.get(parent).parent) parent = this.map.get(parent).parent;  // replies to replies
      }
      ids.set(String(c.id), id);
      this.map.set(id, {
        id, author: String(c.author || '').slice(0, 200), date: validDate(c.date),
        text: String(c.text || '').slice(0, 100000), done: !!c.done, parent,
      });
      this.nextId = Math.max(this.nextId, id + 1);
    }
    return ids;
  }

  add(author, text = '', parent = 0) {
    const id = this.nextId++;
    this.map.set(id, { id, author, date: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), text, done: false, parent });
    this.changed();
    return id;
  }

  get(id) {
    return this.map.get(Number(id));
  }

  replies(id) {
    return [...this.map.values()].filter((c) => c.parent === Number(id));
  }

  update(id, changes) {
    const c = this.get(id);
    if (!c) return;
    Object.assign(c, changes);
    this.changed();
  }

  // Removes a reply (comments lose their mark in the text instead).
  remove(id) {
    this.map.delete(Number(id));
    this.changed();
  }

  changed() {
    this.dispatchEvent(new Event('change'));
  }

  // The comments used in the text (in the order of their first character), each followed by its
  // replies: the list that is saved.
  used(root) {
    const out = [];
    for (const id of usedIds(root)) {
      const c = this.get(id);
      if (!c) continue;
      out.push({ ...c });
      for (const r of this.replies(id)) out.push({ ...r });
    }
    return out;
  }
}

function validDate(value) {
  const d = new Date(value || '');
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().replace(/\.\d+Z$/, 'Z');
}

// The ids of the comments marked in a text, in the order of their first character.
export function usedIds(root) {
  const ids = [];
  for (const span of root.querySelectorAll('[data-comment]')) {
    const id = Number(span.dataset.comment);
    if (id > 0 && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

export function marksOf(root, id) {
  return [...root.querySelectorAll(`[data-comment="${Number(id)}"]`)];
}

// Wraps the current selection in comment marks (called inside editor.edit). Returns false when
// nothing is selected.
export function markSelection(editor, id) {
  const r = editor.range();
  if (!r || r.collapsed) return false;
  document.execCommand('styleWithCSS', false, false);
  document.execCommand('fontName', false, MARKER);
  const area = editor.currentArea() || editor.root;
  const fonts = [...area.querySelectorAll(`font[face="${MARKER}"], span[style*="${MARKER}"]`)];
  let first = null;
  let last = null;
  for (const font of fonts) {
    const span = document.createElement('span');
    if (font.nodeName === 'SPAN') {
      span.setAttribute('style', font.getAttribute('style'));
      span.style.removeProperty('font-family');
      if (!span.getAttribute('style')) span.removeAttribute('style');
    }
    span.dataset.comment = String(id);
    while (font.firstChild) span.append(font.firstChild);
    font.replaceWith(span);
    first = first || span;
    last = span;
  }
  if (!first) return false;
  const sel = window.getSelection();
  const nr = document.createRange();
  nr.setStartBefore(first);
  nr.setEndAfter(last);
  sel.removeAllRanges();
  sel.addRange(nr);
  return true;
}

// Removes the marks of a comment from the text (called inside editor.edit).
export function unmark(root, id) {
  for (const span of marksOf(root, id)) {
    delete span.dataset.comment;
    if (span.nodeName === 'SPAN' && !span.attributes.length) span.replaceWith(...span.childNodes);
  }
}

// ---------------------------------------------------------------------------
// The panel beside the pages
// ---------------------------------------------------------------------------

export class CommentsPane {
  // host: the element of the panel; scroller: the scrolling page area; store: Comments.
  constructor(host, scroller, editor, store, options) {
    this.host = host;
    this.scroller = scroller;
    this.editor = editor;
    this.store = store;
    this.options = options;  // {author(), modified(), locale()}
    this.active = 0;
    this.inner = el('div', { class: 'cm-inner' });
    host.append(this.inner);
    host.addEventListener('wheel', (e) => {
      scroller.scrollTop += e.deltaY;
      e.preventDefault();
    }, { passive: false });
    scroller.addEventListener('scroll', () => this.sync());
    store.addEventListener('change', () => this.render());
    editor.addEventListener('selection', () => this.followCursor());
    this.visible = false;
  }

  show(on) {
    this.visible = on;
    this.host.hidden = !on;
    this.render();
  }

  sync() {
    this.host.scrollTop = this.scroller.scrollTop;
  }

  // The comment at the cursor becomes the active one.
  followCursor() {
    const r = this.editor.range();
    const node = r?.startContainer;
    const span = (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.('[data-comment]');
    const id = span && this.editor.root.contains(span) ? Number(span.dataset.comment) : 0;
    if (id !== this.active) {
      this.active = id;
      this.highlight();
    }
  }

  highlight() {
    for (const mark of this.editor.root.querySelectorAll('[data-comment].cm-active')) mark.classList.remove('cm-active');
    if (this.active) for (const mark of marksOf(this.editor.root, this.active)) mark.classList.add('cm-active');
    for (const card of this.inner.children) card.classList.toggle('active', Number(card.dataset.id) === this.active);
  }

  // Shows the comment's card and focuses its text box (a new comment).
  edit(id) {
    this.active = id;
    this.render();
    const box = this.inner.querySelector(`.cm-card[data-id="${id}"] textarea`);
    box?.focus();
  }

  render() {
    if (!this.visible) return;
    const root = this.editor.root;
    this.inner.textContent = '';
    const ids = usedIds(root);
    if (!ids.length) {
      this.inner.append(el('div', { class: 'cm-empty' }, t('No comments')));
      this.inner.style.height = '';
      return;
    }
    for (const id of ids) {
      const c = this.store.get(id);
      if (!c) continue;
      const card = this.card(c, true);
      for (const reply of this.store.replies(id)) card.append(this.card(reply, false));
      this.inner.append(card);
    }
    this.position();
    this.highlight();
  }

  // Puts every card next to the start of its text, below the card before it.
  position() {
    const top0 = this.scroller.getBoundingClientRect().top - this.scroller.scrollTop;
    let next = 8;
    for (const card of this.inner.querySelectorAll(':scope > .cm-card')) {
      const mark = marksOf(this.editor.root, card.dataset.id)[0];
      const want = mark ? mark.getBoundingClientRect().top - top0 : next;
      const top = Math.max(want, next);
      card.style.top = `${top}px`;
      next = top + card.offsetHeight + 8;
    }
    this.inner.style.height = `${Math.max(next, this.scroller.scrollHeight)}px`;
    this.sync();
  }

  card(c, main) {
    const textBox = el('textarea', { class: 'cm-text', rows: 1, placeholder: t('Comment'), 'aria-label': t('Comment') });
    textBox.value = c.text;
    const fit = () => {
      textBox.style.height = 'auto';
      textBox.style.height = `${textBox.scrollHeight}px`;
    };
    requestAnimationFrame(() => {
      fit();
      this.position();
    });
    textBox.addEventListener('input', () => {
      c.text = textBox.value;
      fit();
      this.position();
      this.options.modified();
    });
    const date = c.date ? new Date(c.date) : null;
    const when = date ? date.toLocaleString(this.options.locale(), { dateStyle: 'short', timeStyle: 'short' }) : '';
    const button = (iconName, title, run) => el('button', { type: 'button', class: 'cm-button', title, 'aria-label': title,
      onclick: (e) => { e.stopPropagation(); run(); } }, icon(iconName, 16));
    const tools = el('div', { class: 'cm-tools' });
    if (main) {
      tools.append(
        button('commentreply', t('Reply'), () => this.reply(c.id)),
        button(c.done ? 'commentreopen' : 'commentdone', c.done ? t('Reopen') : t('Mark as done'), () => {
          this.store.update(c.id, { done: !c.done });
          this.options.modified();
        }),
      );
    }
    tools.append(button('commentdelete', main ? t('Delete comment') : t('Delete reply'), () => this.delete(c.id)));
    const card = el('div', { class: `cm-${main ? 'card' : 'reply'}${c.done ? ' done' : ''}`, 'data-id': String(c.id) },
      el('div', { class: 'cm-head' }, el('span', { class: 'cm-author' }, c.author || t('Unknown author')),
        el('span', { class: 'cm-date' }, when), tools),
      textBox);
    if (main) {
      card.addEventListener('mousedown', (e) => {
        if (e.target.closest('button, textarea')) return;
        this.select(c.id);
      });
    }
    return card;
  }

  // Selects the commented text.
  select(id) {
    const marks = marksOf(this.editor.root, id);
    if (!marks.length) return;
    const r = document.createRange();
    r.setStartBefore(marks[0]);
    r.setEndAfter(marks[marks.length - 1]);
    this.editor.root.focus({ preventScroll: true });
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    this.editor.lastRange = r.cloneRange();
    marks[0].scrollIntoView({ block: 'nearest' });
    this.active = Number(id);
    this.highlight();
  }

  reply(id) {
    const replyId = this.store.add(this.options.author(), '', Number(id));
    this.options.modified();
    this.render();
    this.inner.querySelector(`[data-id="${replyId}"] textarea`)?.focus();
  }

  delete(id) {
    const c = this.store.get(id);
    if (!c) return;
    if (c.parent) {
      this.store.remove(id);
      this.options.modified();
      return;
    }
    this.editor.edit(() => unmark(this.editor.root, id));
    this.render();
  }

  // The previous or next comment from the cursor on.
  step(delta) {
    const ids = usedIds(this.editor.root);
    if (!ids.length) return false;
    const index = ids.indexOf(this.active);
    let target;
    if (index >= 0) target = ids[(index + delta + ids.length) % ids.length];
    else {
      // the first comment after (or the last before) the cursor
      const r = this.editor.range() || this.editor.lastRange;
      const marks = ids.map((id) => marksOf(this.editor.root, id)[0]);
      const after = r ? marks.findIndex((m) => r.comparePoint(m, 0) > 0) : 0;
      target = delta > 0 ? ids[after >= 0 ? after : 0] : ids[(after >= 0 ? after : ids.length) - 1] ?? ids[ids.length - 1];
    }
    this.select(target);
    return true;
  }
}
