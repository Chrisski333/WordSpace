// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Small helpers for building the interface: elements, icons, dialogs and messages.

import { ICONS } from './icons.js';
import { t } from './i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const COLOR_TOKENS = { '{fg}': 'var(--icon-fg)', '{ac}': 'var(--icon-ac)', '{rd}': 'var(--icon-rd)', '{bg}': 'var(--icon-bg)' };

// Creates an element: el('div', {class: 'x', onclick: fn}, child, 'text', ...).
export function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2), value);
      } else if (key === 'class') {
        node.className = value;
      } else if (key === 'style' && typeof value === 'object') {
        Object.assign(node.style, value);
      } else if (key === 'dataset') {
        Object.assign(node.dataset, value);
      } else if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

// An icon of the set as inline SVG. Colours follow the theme through CSS variables.
export function icon(name, size = 20) {
  const body = ICONS[name] || ICONS.new;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  // The bodies come from our own icon set (tools/icons/icons.py), not from documents.
  const template = document.createElementNS(SVG_NS, 'g');
  template.innerHTML = body;
  svg.append(template);
  for (const node of svg.querySelectorAll('*')) {
    for (const attr of ['fill', 'stroke']) {
      const value = node.getAttribute(attr);
      if (value && COLOR_TOKENS[value]) {
        node.removeAttribute(attr);
        node.style.setProperty(attr, COLOR_TOKENS[value]);
      }
    }
  }
  return svg;
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

// Shows a modal dialog. content: element; buttons: [{label, value, primary}].
// Resolves with the value of the button (or null for Esc / close).
export function dialog(title, content, buttons = [{ label: t('OK'), value: true, primary: true }], options = {}) {
  return new Promise((resolve) => {
    const layer = document.getElementById('dialog-layer');
    const previousFocus = document.activeElement;
    const previousRange = savedSelection();
    let done = false;
    const close = (value) => {
      if (done) return;
      if (value !== null && options.validate && options.validate(value) === false) return;
      done = true;
      box.remove();
      if (!layer.children.length) layer.hidden = true;
      if (previousFocus && previousFocus.focus) previousFocus.focus({ preventScroll: true });
      restoreSelection(previousRange);
      resolve(value);
    };
    const footer = el('div', { class: 'dialog-buttons' },
      buttons.map((b) => el('button', {
        class: b.primary ? 'primary' : '',
        type: 'button',
        onclick: () => close(b.value),
      }, b.label)));
    const box = el('div', { class: 'dialog-backdrop' },
      el('div', { class: 'dialog' + (options.wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        el('div', { class: 'dialog-title' }, title),
        el('div', { class: 'dialog-body' }, content),
        footer));
    box.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close(null);
      } else if (event.key === 'Enter' && !(event.target instanceof HTMLTextAreaElement) &&
                 !(event.target instanceof HTMLButtonElement) && !event.target.isContentEditable) {
        const primary = buttons.find((b) => b.primary);
        if (primary) {
          event.preventDefault();
          close(primary.value);
        }
      }
    });
    layer.append(box);
    layer.hidden = false;
    const first = box.querySelector('[autofocus], input, select, textarea, button.primary, button');
    if (first) setTimeout(() => first.focus(), 0);
    if (options.onOpen) options.onOpen(close, box);
  });
}

// The selection of the page (in the text) before a dialog or menu takes the focus, and back.
function savedSelection() {
  const sel = window.getSelection();
  if (!sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  const host = r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement;
  return host?.isContentEditable ? r.cloneRange() : null;
}

function restoreSelection(range) {
  if (!range || !range.startContainer.isConnected || !range.endContainer.isConnected) return;
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

export function okCancel() {
  return [
    { label: t('Cancel'), value: null },
    { label: t('OK'), value: true, primary: true },
  ];
}

export function message(title, text) {
  return dialog(title, el('div', { class: 'message' }, text));
}

export async function confirm(title, text, yes = t('Yes'), no = t('No')) {
  return (await dialog(title, el('div', { class: 'message' }, text),
    [{ label: no, value: false }, { label: yes, value: true, primary: true }])) === true;
}

// Asks for one value. kind: 'number' | 'text'. Returns the value or null.
export async function prompt(title, label, value, opts = {}) {
  const input = el('input', {
    type: opts.type || 'text', value: value ?? '', min: opts.min, max: opts.max, step: opts.step, autofocus: true,
  });
  const result = await dialog(title, el('label', { class: 'field' }, el('span', null, label), input), okCancel());
  if (!result) return null;
  if (opts.type === 'number') {
    const n = Number(input.value);
    if (!Number.isFinite(n)) return null;
    return Math.min(opts.max ?? Infinity, Math.max(opts.min ?? -Infinity, n));
  }
  return input.value;
}

// A colour choice with the system colour picker.
export async function pickColor(title, value = '#000000') {
  const input = el('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(value) ? value : '#000000' });
  const result = await dialog(title, el('label', { class: 'field' }, el('span', null, t('Color:')), input), okCancel());
  return result ? input.value : null;
}

// A short message at the bottom of the window.
let toastTimer = 0;
export function toast(text) {
  const node = document.getElementById('toast');
  node.textContent = text;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, 3500);
}

// A small popup menu below an anchor element. items: [{label, icon, run, checked, separator}]
export function popupMenu(anchor, items) {
  closePopup();
  const previousRange = savedSelection();
  menuRange = previousRange;
  const menu = el('div', { class: 'popup-menu', role: 'menu' });
  for (const item of items) {
    if (item.separator) {
      menu.append(el('div', { class: 'popup-separator' }));
      continue;
    }
    if (item.element) {
      menu.append(item.element);
      continue;
    }
    const row = el('button', {
      type: 'button', role: 'menuitem', class: 'popup-item' + (item.checked ? ' checked' : ''),
      disabled: item.enabled === false,
      onclick: () => {
        closePopup();
        restoreSelection(previousRange);
        item.run();
      },
    }, item.icon ? icon(item.icon, 16) : item.swatch ? el('span', { class: 'popup-swatch', style: `background:${item.swatch}` })
      : el('span', { class: 'popup-icon-space' }),
    el('span', { class: 'popup-label', style: item.style }, item.label));
    menu.append(row);
  }
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  menu.style.left = Math.max(4, Math.min(r.left, window.innerWidth - m.width - 4)) + 'px';
  const below = r.bottom + 2;
  menu.style.top = (below + m.height > window.innerHeight ? Math.max(4, r.top - m.height - 2) : below) + 'px';
  setTimeout(() => {
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', escape, true);
  }, 0);
  const first = menu.querySelector('button:not([disabled])');
  if (first) first.focus();
  return menu;
}

function outside(event) {
  const menu = document.querySelector('.popup-menu');
  if (menu && !menu.contains(event.target)) closePopup();
}

function escape(event) {
  if (event.key === 'Escape') {
    event.preventDefault();
    closePopup();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const menu = document.querySelector('.popup-menu');
    if (!menu) return;
    const items = [...menu.querySelectorAll('button:not([disabled])')];
    const i = items.indexOf(document.activeElement);
    const next = items[(i + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
    if (next) next.focus();
    event.preventDefault();
  }
}

// For buttons inside menus (element items): closes the menu, restores the selection, runs fn.
let menuRange = null;
export function runFromMenu(fn) {
  closePopup();
  restoreSelection(menuRange);
  fn();
}

export function closePopup() {
  document.querySelectorAll('.popup-menu').forEach((m) => m.remove());
  document.removeEventListener('mousedown', outside, true);
  document.removeEventListener('keydown', escape, true);
}

// Escapes text for HTML.
export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
