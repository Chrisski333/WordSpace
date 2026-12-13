// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Undo and redo with snapshots of the document. Commands call record() before and after the
// change; typing is grouped: a new step starts after a pause or when the kind of input changes.

import { cleanForSave } from './sanitize.js';

const MAX_STEPS = 200;
const TYPING_PAUSE = 800;  // ms

export class History {
  constructor(editor) {
    this.editor = editor;
    this.states = [];
    this.index = -1;
    this.typingTimer = 0;
    this.typingKind = null;
    this.savedIndex = 0;  // the state that matches the file on disk
  }

  snapshot() {
    return { html: cleanForSave(this.editor.root).innerHTML, selection: this.editor.saveSelection() };
  }

  reset() {
    clearTimeout(this.typingTimer);
    this.typingKind = null;
    this.states = [this.snapshot()];
    this.index = 0;
    this.savedIndex = 0;
  }

  // Stores the current state as a new step if it differs from the current step.
  record(after = false) {
    this.flushTyping();
    const snap = this.snapshot();
    const top = this.states[this.index];
    if (top && top.html === snap.html) {
      if (after) top.selection = snap.selection;
      return;
    }
    this.states.splice(this.index + 1);
    this.states.push(snap);
    if (this.states.length > MAX_STEPS) {
      this.states.shift();
      this.savedIndex--;
    }
    this.index = this.states.length - 1;
    this.editor.dispatchEvent(new Event('history'));
  }

  // Called before each input of the user.
  typing(kind) {
    const group = kind.startsWith('delete') ? 'delete' : 'insert';
    if (this.typingKind !== group) {
      this.flushTyping();
      this.typingKind = group;
    }
    clearTimeout(this.typingTimer);
    this.typingTimer = setTimeout(() => this.flushTyping(), TYPING_PAUSE);
  }

  flushTyping() {
    clearTimeout(this.typingTimer);
    if (!this.typingKind) return;
    this.typingKind = null;
    this.record(true);
  }

  canUndo() {
    return this.index > 0 || (this.typingKind !== null);
  }

  canRedo() {
    return this.index < this.states.length - 1;
  }

  undo() {
    this.flushTyping();
    if (this.index <= 0) return;
    this.index--;
    this.apply(this.states[this.index], this.states[this.index + 1].selection);
  }

  redo() {
    this.flushTyping();
    if (this.index >= this.states.length - 1) return;
    this.index++;
    this.apply(this.states[this.index], this.states[this.index].selection);
  }

  apply(state, selection) {
    // The snapshots were taken from the editor itself, so they are already clean.
    this.editor.root.innerHTML = state.html;
    this.editor.ensureParagraph();
    this.editor.restoreSelection(selection || state.selection);
    this.editor.changed('history');
    this.editor.dispatchEvent(new Event('history'));
  }

  markSaved() {
    this.flushTyping();
    this.savedIndex = this.index;
  }

  isModified() {
    return this.typingKind !== null || this.savedIndex !== this.index;
  }
}
