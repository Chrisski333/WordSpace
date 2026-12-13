// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Picture tools: rotating, flipping and cropping change the picture itself (it is drawn again
// with a canvas); shapes are drawn as pictures (spec 5.4).

async function load(src) {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

function output(canvas, src) {
  return /^data:image\/jpeg/.test(src) ? canvas.toDataURL('image/jpeg', 0.92) : canvas.toDataURL('image/png');
}

// Turns the picture by 90 degrees (clockwise when right is true); width and height swap.
export async function rotate(img, right) {
  const image = await load(img.src);
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalHeight;
  canvas.height = image.naturalWidth;
  const ctx = canvas.getContext('2d');
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((right ? 90 : -90) * Math.PI / 180);
  ctx.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
  const w = img.getAttribute('width');
  const h = img.getAttribute('height');
  img.src = output(canvas, img.src);
  if (w || h) {
    const width = Number(w) || img.width;
    const height = Number(h) || Math.round(width * image.naturalHeight / image.naturalWidth);
    img.setAttribute('width', String(Math.round(height)));
    img.setAttribute('height', String(Math.round(width)));
  }
}

export async function flip(img, horizontal) {
  const image = await load(img.src);
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (horizontal) {
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
  } else {
    ctx.translate(0, canvas.height);
    ctx.scale(1, -1);
  }
  ctx.drawImage(image, 0, 0);
  img.src = output(canvas, img.src);
}

// Cuts off the given percentages of each side.
export async function crop(img, { left, top, right, bottom }) {
  const image = await load(img.src);
  const W = image.naturalWidth;
  const H = image.naturalHeight;
  const x = Math.round(W * left / 100);
  const y = Math.round(H * top / 100);
  const w = Math.max(1, Math.round(W * (100 - left - right) / 100));
  const h = Math.max(1, Math.round(H * (100 - top - bottom) / 100));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(image, x, y, w, h, 0, 0, w, h);
  const displayWidth = Number(img.getAttribute('width')) || W;
  img.src = output(canvas, img.src);
  img.setAttribute('width', String(Math.max(1, Math.round(displayWidth * w / W))));
  img.removeAttribute('height');
}

// Draws a shape as a PNG picture. kind: rectangle | rounded | ellipse | triangle | diamond | star | arrow
export function drawShape({ kind, width, height, fill, fillColor, outline, outlineWidth }) {
  const scale = 2;  // sharp on high resolution screens and in print
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const lw = Math.max(0, outlineWidth);
  const x = lw / 2;
  const y = lw / 2;
  const w = width - lw;
  const h = height - lw;
  ctx.beginPath();
  switch (kind) {
    case 'rounded': {
      const r = Math.min(w, h) * 0.15;
      ctx.roundRect(x, y, w, h, r);
      break;
    }
    case 'ellipse':
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      break;
    case 'triangle':
      ctx.moveTo(x + w / 2, y);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.closePath();
      break;
    case 'diamond':
      ctx.moveTo(x + w / 2, y);
      ctx.lineTo(x + w, y + h / 2);
      ctx.lineTo(x + w / 2, y + h);
      ctx.lineTo(x, y + h / 2);
      ctx.closePath();
      break;
    case 'star': {
      const cx = x + w / 2;
      const cy = y + h / 2;
      for (let i = 0; i < 10; i++) {
        const angle = -Math.PI / 2 + i * Math.PI / 5;
        const r = i % 2 === 0 ? 1 : 0.4;
        const px = cx + Math.cos(angle) * (w / 2) * r;
        const py = cy + Math.sin(angle) * (h / 2) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    case 'arrow':
      ctx.moveTo(x, y + h * 0.3);
      ctx.lineTo(x + w * 0.6, y + h * 0.3);
      ctx.lineTo(x + w * 0.6, y);
      ctx.lineTo(x + w, y + h / 2);
      ctx.lineTo(x + w * 0.6, y + h);
      ctx.lineTo(x + w * 0.6, y + h * 0.7);
      ctx.lineTo(x, y + h * 0.7);
      ctx.closePath();
      break;
    default:
      ctx.rect(x, y, w, h);
  }
  if (fill) {
    ctx.fillStyle = fillColor;
    ctx.fill();
  }
  if (lw > 0) {
    ctx.lineWidth = lw;
    ctx.strokeStyle = outline;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
  return canvas.toDataURL('image/png');
}
