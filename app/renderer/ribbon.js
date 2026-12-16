// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// The ribbon (spec 3.1), as in TextPAD: a row of tabs with the "File" button on the left and the
// quick access buttons on the right; each tab shows groups of commands with their name below.
// Groups hold large buttons (icon above text), columns of up to three rows of small buttons,
// menu buttons and other widgets (font box, style gallery). Contextual tabs (Table, Picture)
// appear while the cursor is in a table or at a picture.
//
// Commands are objects {label, icon, run, checked(), enabled(), shortcut, tip}; the ribbon asks
// them for their state in update().

import { el, icon, popupMenu } from './ui.js';
import { t } from './i18n.js';

export class Ribbon {
  constructor(container, commands) {
    this.container = container;
    this.commands = commands;
    this.tabs = [];
    this.buttons = [];  // {node, command}
    this.collapsed = false;
    this.tabRow = el('div', { class: 'ribbon-tabs', role: 'tablist' });
    this.body = el('div', { class: 'ribbon-body' });
    this.quick = el('div', { class: 'ribbon-quick' });
    this.tabRow.append(el('div', { class: 'ribbon-tab-list' }), el('div', { class: 'ribbon-spacer' }), this.quick);
    container.append(this.tabRow, this.body);
  }

  command(id) {
    const command = this.commands[id];
    if (!command) throw new Error(`Unknown command ${id}`);
    return command;
  }

  tooltip(command) {
    const label = command.tip || command.label;
    return command.shortcut ? `${label} (${shortcutText(command.shortcut)})` : label;
  }

  // A button for a command. kind: 'large' | 'small' | 'smallText'
  button(id, kind) {
    const command = this.command(id);
    const large = kind === 'large';
    const node = el('button', {
      type: 'button', class: `rb-button ${large ? 'rb-large' : 'rb-small'}${kind === 'smallText' ? ' rb-with-text' : ''}`,
      title: this.tooltip(command), 'aria-label': command.label,
      onmousedown: (e) => e.preventDefault(),  // keep the selection in the text
      onclick: () => {
        command.run();
        this.update();
      },
    }, icon(command.icon, large ? 32 : 16), large || kind === 'smallText' ? el('span', { class: 'rb-label' }, command.label) : null);
    this.buttons.push({ node, command });
    return node;
  }

  // A small button for a command with an arrow beside it that opens a menu (bullets, numbers).
  splitButton(id, items) {
    const command = this.command(id);
    const main = this.button(id, 'small');
    const arrow = el('button', {
      type: 'button', class: 'rb-button rb-small rb-split-arrow', title: command.label, 'aria-label': `${command.label} ▾`,
      onmousedown: (e) => e.preventDefault(),
      onclick: () => popupMenu(node, items()),
    }, '▾');
    const node = el('span', { class: 'rb-split', 'data-command': id }, main, arrow);
    return node;
  }

  // A split button for a colour (text colour, highlight): the main part applies the colour shown
  // in the bar below the icon, the arrow calls open(anchor). Returns {node, setColor(color)}.
  colorButton(id, open) {
    const command = this.command(id);
    const main = this.button(id, 'small');
    const bar = el('span', { class: 'rb-color-bar' });
    main.append(bar);
    const arrow = el('button', {
      type: 'button', class: 'rb-button rb-small rb-split-arrow', title: command.label, 'aria-label': `${command.label} ▾`,
      onmousedown: (e) => e.preventDefault(),
      onclick: () => open(node),
    }, '▾');
    const node = el('span', { class: 'rb-split', 'data-command': id }, main, arrow);
    return { node, setColor: (color) => { bar.style.background = color || 'transparent'; } };
  }

  // A large button that opens a menu. items: function returning popup menu items.
  menuButton(iconName, label, items, large = true) {
    const node = el('button', {
      type: 'button', class: `rb-button ${large ? 'rb-large' : 'rb-small rb-with-text'} rb-menu`, title: label,
      onmousedown: (e) => e.preventDefault(),
      onclick: () => popupMenu(node, items()),
    }, icon(iconName, large ? 32 : 16), el('span', { class: 'rb-label' }, label, el('span', { class: 'rb-arrow' }, '▾')));
    return node;
  }

  // spec: [{label, items: [...]}] where an item is
  //   'id'                    large button
  //   {small: ['id', ...]}    column of small buttons with text (one per row)
  //   {row: ['id', ...]}      row of small icon buttons
  //   {rows: [[...], [...]]}  column of rows; entries are ids (icon buttons) or elements
  //   element                 any widget
  addTab(id, label, groups, { contextual = false } = {}) {
    const page = el('div', { class: 'ribbon-page', role: 'tabpanel', hidden: true });
    for (const group of groups) {
      const content = el('div', { class: 'rb-group-content' });
      for (const item of group.items) content.append(this.item(item));
      page.append(el('div', { class: 'rb-group' }, content, el('div', { class: 'rb-group-label' }, group.label)));
    }
    const tab = el('button', {
      type: 'button', role: 'tab', class: 'ribbon-tab' + (contextual ? ' contextual' : ''), hidden: contextual, 'data-tab': id,
      onmousedown: (e) => e.preventDefault(),
      onclick: () => this.select(id),
      ondblclick: () => this.setCollapsed(!this.collapsed),
    }, label);
    this.tabRow.firstChild.append(tab);
    this.body.append(page);
    this.tabs.push({ id, tab, page, contextual });
    return page;
  }

  item(item) {
    if (item instanceof Node) return item;
    if (typeof item === 'string') return this.button(item, 'large');
    if (item.small) {
      return el('div', { class: 'rb-column' }, item.small.map((x) => (typeof x === 'string' ? this.button(x, 'smallText') : x)));
    }
    if (item.row) return el('div', { class: 'rb-row' }, item.row.map((x) => (typeof x === 'string' ? this.button(x, 'small') : x)));
    if (item.rows) {
      return el('div', { class: 'rb-column' }, item.rows.map((row) =>
        el('div', { class: 'rb-row' }, row.map((x) => (typeof x === 'string' ? this.button(x, 'small') : x)))));
    }
    if (item.menu) return this.menuButton(item.icon, item.label, item.menu, item.large !== false);
    throw new Error('Unknown ribbon item');
  }

  addQuick(id) {
    const command = this.command(id);
    const node = el('button', {
      type: 'button', class: 'rb-button rb-quick', title: this.tooltip(command), 'aria-label': command.label,
      onmousedown: (e) => e.preventDefault(),
      onclick: () => {
        command.run();
        this.update();
      },
    }, icon(command.icon, 16));
    this.quick.append(node);
    this.buttons.push({ node, command });
  }

  addCollapseButton() {
    this.collapseButton = el('button', {
      type: 'button', class: 'rb-button rb-quick',
      onmousedown: (e) => e.preventDefault(),
      onclick: () => this.setCollapsed(!this.collapsed),
    }, icon('collapse', 16));
    this.quick.append(this.collapseButton);
    this.setCollapsed(false);
  }

  setCollapsed(collapsed) {
    this.collapsed = collapsed;
    this.container.classList.toggle('collapsed', collapsed);
    if (this.collapseButton) {
      this.collapseButton.replaceChildren(icon(collapsed ? 'expand' : 'collapse', 16));
      this.collapseButton.title = collapsed ? t('Expand the ribbon') : t('Collapse the ribbon');
    }
  }

  select(id) {
    for (const tab of this.tabs) {
      const active = tab.id === id;
      tab.tab.classList.toggle('active', active);
      tab.tab.setAttribute('aria-selected', String(active));
      tab.page.hidden = !active;
    }
    this.current = id;
    if (this.collapsed) this.body.classList.add('peek');
  }

  // Shows or hides a contextual tab. A hidden tab that was active returns to "Home".
  showContextual(id, visible) {
    const tab = this.tabs.find((x) => x.id === id);
    if (!tab || tab.tab.hidden === !visible) return;
    tab.tab.hidden = !visible;
    if (!visible && this.current === id) this.select('home');
  }

  update() {
    for (const { node, command } of this.buttons) {
      const enabled = command.enabled ? command.enabled() !== false : true;
      node.disabled = !enabled;
      if (command.checked) {
        const checked = !!command.checked();
        node.classList.toggle('checked', checked);
        node.setAttribute('aria-pressed', String(checked));
      }
    }
  }
}

export function shortcutText(shortcut) {
  const mac = navigator.platform.startsWith('Mac');
  return shortcut.split('+').map((k) => (k === 'Mod' ? (mac ? '⌘' : 'Ctrl') : k)).join(mac ? '' : '+');
}

// True if a key event matches a shortcut like "Mod+Shift+S".
export function matchesShortcut(event, shortcut) {
  const parts = shortcut.split('+');
  const key = parts.pop();
  const mod = parts.includes('Mod');
  const shift = parts.includes('Shift');
  const alt = parts.includes('Alt');
  if ((event.ctrlKey || event.metaKey) !== mod || event.shiftKey !== shift || event.altKey !== alt) return false;
  const k = event.key.length === 1 ? event.key.toUpperCase() : event.key;
  if (key === 'Space') return event.code === 'Space';
  if (key === 'Plus') return k === '+' || k === '=' || event.code === 'NumpadAdd';
  if (key === 'Minus') return k === '-' || event.code === 'NumpadSubtract';
  return k === key || event.code === `Key${key}`;
}
