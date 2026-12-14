// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Audio and video files in a document (ported from TextPAD's Media).
//
// A media file is shown in the text as a picture: a player bar for audio, the first frame of a
// video (or a drawn placeholder). The picture is <img data-media="id">; the file itself is kept
// in the MediaStore of the document and stored in .wsd/.txtp files as
//   <media><item id name video>base64</item></media>
// A double click on the picture (or "Play" on the Picture tab) opens a player over it.

export const MAX_MEDIA_SIZE = 40 * 1024 * 1024;
export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus', 'wma'];
export const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'webm', 'mkv', 'mov', 'avi', 'wmv', 'ogv'];

const MIME = {
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4',
  aac: 'audio/aac', opus: 'audio/ogg', wma: 'audio/x-ms-wma', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm',
  mkv: 'video/x-matroska', mov: 'video/quicktime', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv', ogv: 'video/ogg',
};

function extensionOf(name) {
  return String(name).split('.').pop().toLowerCase();
}

export function isVideoFile(name) {
  return VIDEO_EXTENSIONS.includes(extensionOf(name));
}

export function mimeOf(name) {
  return MIME[extensionOf(name)] || 'application/octet-stream';
}

function toBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

function fromBase64(text) {
  const raw = atob(text.replace(/\s+/g, ''));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function xmlEscape(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// The media files of a document by id (> 0).
export class MediaStore {
  constructor() {
    this.items = new Map();
  }

  get isEmpty() {
    return this.items.size === 0;
  }

  get(id) {
    return this.items.get(Number(id)) || null;
  }

  // item: {name, video, data: Uint8Array}; returns the new id.
  add(item) {
    const id = Math.max(0, ...this.items.keys()) + 1;
    this.items.set(id, { name: String(item.name).slice(0, 255), video: !!item.video, data: item.data });
    return id;
  }

  // The ids used by the pictures in an element.
  usedIds(root) {
    const ids = new Set();
    for (const img of root.querySelectorAll('img[data-media]')) if (this.items.has(Number(img.dataset.media))) ids.add(Number(img.dataset.media));
    return ids;
  }

  // The <media> element of the files that are used (ids: a set, or all when omitted).
  toXml(ids) {
    let out = '<media>';
    for (const [id, item] of this.items) {
      if (ids && !ids.has(id)) continue;
      out += `<item id="${id}" name="${xmlEscape(item.name)}" video="${item.video ? 1 : 0}">${toBase64(item.data)}</item>`;
    }
    return out + '</media>';
  }

  static fromElement(element) {
    const store = new MediaStore();
    for (const node of element.children) {
      if (node.localName !== 'item') continue;
      const id = Math.round(Number(node.getAttribute('id')));
      if (!(id > 0 && id <= 1000000)) continue;
      let data;
      try {
        data = fromBase64(node.textContent || '');
      } catch {
        continue;
      }
      if (!data.length || data.length > MAX_MEDIA_SIZE) continue;
      store.items.set(id, { name: (node.getAttribute('name') || '').slice(0, 255), video: node.getAttribute('video') === '1', data });
    }
    return store;
  }
}

// ---------------------------------------------------------------------------
// The picture in the text
// ---------------------------------------------------------------------------

function playSymbol(ctx, x, y, radius, background) {
  ctx.fillStyle = background;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.moveTo(x - radius * 0.3, y - radius * 0.5);
  ctx.lineTo(x + radius * 0.55, y);
  ctx.lineTo(x - radius * 0.3, y + radius * 0.5);
  ctx.closePath();
  ctx.fill();
}

function elide(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  let a = Math.floor(text.length / 2);
  let b = a;
  while (a > 1 && ctx.measureText(text.slice(0, a) + '…' + text.slice(b)).width > width) {
    a -= 1;
    b += 1;
  }
  return text.slice(0, a) + '…' + text.slice(b);
}

// A drawn player: a bar for audio, a dark frame for a video without a picture.
function drawnPoster(item) {
  const [w, h] = item.video ? [480, 270] : [420, 56];
  const canvas = document.createElement('canvas');
  canvas.width = w * 2;
  canvas.height = h * 2;
  const ctx = canvas.getContext('2d');
  ctx.scale(2, 2);
  ctx.fillStyle = item.video ? '#202020' : '#f1f3f4';
  ctx.strokeStyle = '#787878';
  ctx.beginPath();
  ctx.roundRect(0.5, 0.5, w - 1, h - 1, 10);
  ctx.fill();
  ctx.stroke();
  ctx.font = `${item.video ? 16 : 14}px "Segoe UI", system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  if (item.video) {
    playSymbol(ctx, w / 2, h / 2 - 12, 30, 'rgba(255,255,255,.24)');
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.fillText(elide(ctx, item.name, w - 24), w / 2, h - 29);
  } else {
    playSymbol(ctx, 28, 28, 16, '#00853a');
    ctx.fillStyle = '#282828';
    ctx.fillText(elide(ctx, item.name, w - 70), 56, 17);
    ctx.fillStyle = '#c8c8c8';
    ctx.beginPath();
    ctx.roundRect(56, 36, w - 72, 5, 2.5);
    ctx.fill();
  }
  return { src: canvas.toDataURL('image/png'), width: w, height: h };
}

// The first frame of a video with a play symbol, or null when it cannot be decoded.
function videoFrame(item) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([item.data], { type: mimeOf(item.name) }));
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), 5000);
    video.addEventListener('error', () => finish(null));
    video.addEventListener('loadeddata', () => {
      video.currentTime = Math.min(0.5, (video.duration || 0) / 4);
    });
    video.addEventListener('seeked', () => {
      if (!video.videoWidth) return finish(null);
      const scale = Math.min(1, 640 / video.videoWidth, 360 / video.videoHeight);
      const w = Math.round(video.videoWidth * scale);
      const h = Math.round(video.videoHeight * scale);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(video, 0, 0, w, h);
      playSymbol(ctx, w / 2, h / 2, 34, 'rgba(0,0,0,.55)');
      finish({ src: canvas.toDataURL('image/png'), width: w, height: h });
    });
    video.src = url;
  });
}

// The picture of a media file: {src, width, height} (width and height in CSS pixels).
export async function posterOf(item) {
  if (item.video) {
    const frame = await videoFrame(item);
    if (frame) return frame;
  }
  return drawnPoster(item);
}

// ---------------------------------------------------------------------------
// The player
// ---------------------------------------------------------------------------

export class MediaPlayer {
  constructor() {
    this.box = null;
    this.url = null;
    this.onKey = (event) => {
      if (event.key === 'Escape') this.close();
    };
  }

  // Plays a media file over its picture.
  open(img, item) {
    this.close();
    const rect = img.getBoundingClientRect();
    this.url = URL.createObjectURL(new Blob([item.data], { type: mimeOf(item.name) }));
    const player = document.createElement(item.video ? 'video' : 'audio');
    player.controls = true;
    player.autoplay = true;
    player.src = this.url;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'media-close';
    close.textContent = '×';
    close.addEventListener('click', () => this.close());
    this.box = document.createElement('div');
    this.box.className = 'media-player' + (item.video ? ' video' : '');
    this.box.append(player, close);
    const width = Math.max(rect.width, item.video ? 240 : 300);
    this.box.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - width - 4))}px`;
    this.box.style.top = `${Math.max(4, rect.top)}px`;
    this.box.style.width = `${width}px`;
    if (item.video) player.style.height = `${Math.max(rect.height, 135)}px`;
    document.body.append(this.box);
    document.addEventListener('keydown', this.onKey, true);
    player.focus();
  }

  get isOpen() {
    return !!this.box;
  }

  close() {
    if (!this.box) return;
    const player = this.box.querySelector('audio, video');
    player.pause();
    player.removeAttribute('src');
    player.load();
    this.box.remove();
    this.box = null;
    URL.revokeObjectURL(this.url);
    this.url = null;
    document.removeEventListener('keydown', this.onKey, true);
  }
}
