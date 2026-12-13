// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// HTML files: reading (sanitized; pictures only when they are embedded as data URIs, nothing is
// loaded from the network or the disk) and writing as a complete page with the styles.

import { CONTENT_CSS } from '../content-css.js';
import { sanitizeFragment } from '../sanitize.js';
import { escapeHtml } from '../ui.js';

export function parseHtml(text) {
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const holder = document.createElement('div');
  holder.append(sanitizeFragment(doc.body));
  return { html: holder.innerHTML, title: doc.title || '' };
}

export function writeHtml(doc, title) {
  return `<!DOCTYPE html>
<html lang="${escapeHtml(doc.lang || 'en')}">
<head>
<meta charset="utf-8">
<meta name="generator" content="WordSpace">
<title>${escapeHtml(title || '')}</title>
<style>
body { max-width: 800px; margin: 2em auto; padding: 0 1em; background: #fff; }
${CONTENT_CSS}
${doc.styles.css('.ws-doc')}
.ws-doc hr.ws-page-break { border: 0; border-top: 1px dashed #bbb; margin: 2em 0; }
</style>
</head>
<body>
<div class="ws-doc">
${doc.html}
</div>
</body>
</html>
`;
}
