// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Table tools (spec 5.7): inserting tables, rows and columns, deleting, merging and splitting
// cells, sizes, colours, borders, vertical alignment, header rows and export as CSV.
// All functions work on the table that contains the cursor and run as one undo step.

import { tableGrid } from './formats/txtp.js';

export const MAX_ROWS = 400;
export const MAX_COLUMNS = 50;

function newCell(template) {
  const td = document.createElement('td');
  if (template) {
    for (const p of ['borderTop', 'borderRight', 'borderBottom', 'borderLeft', 'padding', 'verticalAlign']) {
      if (template.style[p]) td.style[p] = template.style[p];
    }
  }
  const p = document.createElement('p');
  p.append(document.createElement('br'));
  td.append(p);
  return td;
}

export function createTable(rows, columns) {
  const table = document.createElement('table');
  table.style.width = '100%';
  table.style.borderCollapse = 'collapse';
  const colgroup = document.createElement('colgroup');
  for (let c = 0; c < columns; c++) {
    const col = document.createElement('col');
    col.style.width = `${Math.round(10000 / columns) / 100}%`;
    colgroup.append(col);
  }
  table.append(colgroup);
  const body = document.createElement('tbody');
  for (let r = 0; r < rows; r++) {
    const tr = document.createElement('tr');
    for (let c = 0; c < columns; c++) tr.append(newCell());
    body.append(tr);
  }
  table.append(body);
  return table;
}

// The position of a cell in the grid of its table.
function locate(cell) {
  const table = cell.closest('table');
  const grid = tableGrid(table);
  const entry = grid.cells.find((e) => e.cell === cell);
  return { table, grid, row: entry.row, column: entry.column };
}

function rowElements(table) {
  return [...table.rows].filter((r) => r.closest('table') === table);
}

export function insertRow(cell, below) {
  const { table, grid, row } = locate(cell);
  const rows = rowElements(table);
  if (rows.length >= MAX_ROWS) return null;
  const target = below ? row + (cell.rowSpan || 1) - 1 : row;
  const tr = document.createElement('tr');
  const insertIndex = below ? target + 1 : target;
  const grown = new Set();
  for (let c = 0; c < grid.columns; c++) {
    // A cell that spans over the new row grows instead of getting a neighbour.
    const above = grid.taken[insertIndex - 1]?.[c];
    const at = grid.taken[insertIndex]?.[c];
    if (above && at && above === at) {
      if (!grown.has(above)) {
        above.rowSpan = (above.rowSpan || 1) + 1;
        grown.add(above);
      }
      continue;
    }
    tr.append(newCell(cell));
  }
  if (below) rows[target].after(tr);
  else rows[target].before(tr);
  return tr.cells[0] || null;
}

export function insertColumn(cell, right) {
  const { table, grid, column } = locate(cell);
  if (grid.columns >= MAX_COLUMNS) return;
  const target = right ? column + (cell.colSpan || 1) : column;
  const rows = rowElements(table);
  const handled = new Set();
  rows.forEach((tr, r) => {
    const at = grid.taken[r][target];
    const before = grid.taken[r][target - 1];
    if (at && before && at === before) {
      if (!handled.has(at)) {
        at.colSpan = (at.colSpan || 1) + 1;
        handled.add(at);
      }
      return;
    }
    if (at && handled.has(at)) return;
    // insert before the first cell that starts at or after the target column
    const td = newCell(cell);
    const next = [...tr.cells].find((c) => grid.cells.find((e) => e.cell === c).column >= target);
    if (next) next.before(td);
    else tr.append(td);
  });
  const colgroup = table.querySelector(':scope > colgroup');
  if (colgroup) {
    const cols = [...colgroup.children];
    const col = document.createElement('col');
    if (cols[target]) cols[target].before(col);
    else colgroup.append(col);
    const all = [...colgroup.children];
    if (all.every((c) => !c.style.width || c.style.width.endsWith('%'))) {
      all.forEach((c) => { c.style.width = `${Math.round(10000 / all.length) / 100}%`; });
    }
  }
}

export function deleteRow(cell) {
  const { table, grid, row } = locate(cell);
  const rows = rowElements(table);
  if (rows.length <= 1) {
    table.remove();
    return;
  }
  for (let c = 0; c < grid.columns; c++) {
    const owner = grid.taken[row][c];
    if (!owner) continue;
    const entry = grid.cells.find((e) => e.cell === owner);
    if ((owner.rowSpan || 1) > 1) {
      if (entry.row === row) {
        // the cell starts here: move it down one row
        const nextRow = rows[row + 1];
        const moved = owner;
        moved.rowSpan -= 1;
        const after = [...nextRow.cells].find((x) => grid.cells.find((e) => e.cell === x).column > entry.column);
        if (after) after.before(moved);
        else nextRow.append(moved);
      } else {
        owner.rowSpan -= 1;
      }
      c += (owner.colSpan || 1) - 1;
    }
  }
  rows[row].remove();
}

export function deleteColumn(cell) {
  const { table, grid, column } = locate(cell);
  if (grid.columns <= 1) {
    table.remove();
    return;
  }
  const done = new Set();
  for (let r = 0; r < grid.rows; r++) {
    const owner = grid.taken[r][column];
    if (!owner || done.has(owner)) continue;
    done.add(owner);
    if ((owner.colSpan || 1) > 1) owner.colSpan -= 1;
    else owner.remove();
  }
  const cols = table.querySelectorAll(':scope > colgroup > col');
  if (cols[column]) cols[column].remove();
}

// Merges the cells of the rectangle between two cells into the first one.
export function mergeCells(a, b) {
  const { table, grid, row: r1, column: c1 } = locate(a);
  const lb = locate(b);
  if (lb.table !== table) return false;
  let top = Math.min(r1, lb.row);
  let left = Math.min(c1, lb.column);
  let bottom = Math.max(r1 + (a.rowSpan || 1) - 1, lb.row + (b.rowSpan || 1) - 1);
  let right = Math.max(c1 + (a.colSpan || 1) - 1, lb.column + (b.colSpan || 1) - 1);
  // grow the rectangle until no cell sticks out
  let changed = true;
  while (changed) {
    changed = false;
    for (const e of grid.cells) {
      const eb = e.row + (e.cell.rowSpan || 1) - 1;
      const er = e.column + (e.cell.colSpan || 1) - 1;
      const inside = e.row <= bottom && eb >= top && e.column <= right && er >= left;
      if (!inside) continue;
      if (e.row < top) { top = e.row; changed = true; }
      if (eb > bottom) { bottom = eb; changed = true; }
      if (e.column < left) { left = e.column; changed = true; }
      if (er > right) { right = er; changed = true; }
    }
  }
  const target = grid.taken[top][left];
  const others = [...new Set(grid.cells.filter((e) => e.row >= top && e.row <= bottom && e.column >= left && e.column <= right)
    .map((e) => e.cell))].filter((c) => c !== target);
  if (!others.length) return false;
  for (const cell of others) {
    const empty = !cell.textContent.trim() && !cell.querySelector('img, table');
    if (!empty) while (cell.firstChild) target.append(cell.firstChild);
    cell.remove();
  }
  target.rowSpan = bottom - top + 1;
  target.colSpan = right - left + 1;
  // rows that lost all their cells
  for (const tr of rowElements(table)) if (!tr.cells.length) tr.remove();
  return true;
}

export function splitCell(cell) {
  const { table, grid, row, column } = locate(cell);
  const rs = cell.rowSpan || 1;
  const cs = cell.colSpan || 1;
  if (rs === 1 && cs === 1) return false;
  const rows = rowElements(table);
  for (let r = row; r < row + rs; r++) {
    for (let c = column; c < column + cs; c++) {
      if (r === row && c === column) continue;
      const td = newCell(cell);
      const tr = rows[r];
      const next = [...tr.cells].find((x) => {
        const e = grid.cells.find((g) => g.cell === x);
        return e && e.column > c && x !== cell;
      });
      if (r === row) {
        // directly after the split cell (or its new siblings)
        let anchor = cell;
        while (anchor.nextElementSibling && anchor.nextElementSibling.dataset.split) anchor = anchor.nextElementSibling;
        td.dataset.split = '1';
        anchor.after(td);
      } else if (next) {
        next.before(td);
      } else {
        tr.append(td);
      }
    }
  }
  table.querySelectorAll('[data-split]').forEach((c) => delete c.dataset.split);
  cell.rowSpan = 1;
  cell.colSpan = 1;
  cell.removeAttribute('rowspan');
  cell.removeAttribute('colspan');
  return true;
}

export function cellsOfTable(cell) {
  const table = cell.closest('table');
  return [...table.querySelectorAll('td, th')].filter((c) => c.closest('table') === table);
}

export function setColumnWidth(cell, px) {
  const { table, grid, column } = locate(cell);
  let colgroup = table.querySelector(':scope > colgroup');
  if (!colgroup) {
    colgroup = document.createElement('colgroup');
    for (let c = 0; c < grid.columns; c++) colgroup.append(document.createElement('col'));
    table.prepend(colgroup);
  }
  // fixed widths for all columns, so that the others keep their size
  const cols = [...colgroup.children];
  const widths = cols.map((col, i) => {
    const e = grid.cells.find((g) => g.column === i && (g.cell.colSpan || 1) === 1);
    return e ? e.cell.offsetWidth : 100;  // offsetWidth is not affected by the zoom
  });
  cols.forEach((col, i) => { col.style.width = `${Math.round(i === column ? px : widths[i])}px`; });
  table.style.width = 'auto';
  table.style.tableLayout = 'fixed';
}

export function setRowHeight(cell, px) {
  const tr = cell.closest('tr');
  for (const c of tr.cells) c.style.height = px ? `${px}px` : '';
}

export function setCellStyle(cells, properties) {
  for (const c of cells) {
    for (const [p, v] of Object.entries(properties)) {
      if (v === null) c.style.removeProperty(p);
      else c.style.setProperty(p, v);
    }
  }
}

// Repeats the rows from the top to the row of the cursor on every page (as <thead>).
export function toggleHeaderRows(cell) {
  const table = cell.closest('table');
  if (table.tHead) {
    const head = table.tHead;
    const body = table.tBodies[0] || table.appendChild(document.createElement('tbody'));
    for (const tr of [...head.rows].reverse()) body.prepend(tr);
    head.remove();
    return false;
  }
  const { row } = locate(cell);
  const rows = rowElements(table);
  const head = document.createElement('thead');
  for (let r = 0; r <= row; r++) head.append(rows[r]);
  const colgroup = table.querySelector(':scope > colgroup');
  if (colgroup) colgroup.after(head);
  else table.prepend(head);
  return true;
}

// The table as CSV (RFC 4180, separator ";" for the spreadsheet programs of most languages).
export function tableToCsv(table, separator = ';') {
  const grid = tableGrid(table);
  const lines = [];
  for (let r = 0; r < grid.rows; r++) {
    const fields = [];
    for (let c = 0; c < grid.columns; c++) {
      const owner = grid.taken[r][c];
      const entry = owner && grid.cells.find((e) => e.cell === owner);
      const text = owner && entry.row === r && entry.column === c ? owner.innerText.trim() : '';
      fields.push(/[";\n,]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
    }
    lines.push(fields.join(separator));
  }
  return '﻿' + lines.join('\r\n') + '\r\n';
}
