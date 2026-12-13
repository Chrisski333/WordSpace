// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// ZIP archives (for DOCX and other office formats): reading with the central directory,
// writing with "deflate" compression. Compression and decompression use the streams built into
// the browser engine (CompressionStream / DecompressionStream with "deflate-raw").
// Limits protect against damaged or hostile files ("zip bombs").

const MAX_ENTRIES = 20000;
const MAX_ENTRY_SIZE = 512 * 1024 * 1024;   // uncompressed size of one entry
const MAX_TOTAL_SIZE = 1024 * 1024 * 1024;  // uncompressed size of all entries read

export class ZipError extends Error {}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function transform(bytes, stream, limit) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      reader.cancel().catch(() => {});
      throw new ZipError('entry too large');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export class ZipReader {
  // bytes: Uint8Array of the whole archive
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.entries = new Map();  // name -> {method, compressedSize, size, offset}
    this.total = 0;
    this.readDirectory();
  }

  readDirectory() {
    const v = this.view;
    const n = this.bytes.length;
    // the end of central directory record is in the last 64 KiB + 22 bytes
    let eocd = -1;
    for (let i = n - 22; i >= Math.max(0, n - 65557); i--) {
      if (v.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new ZipError('not a ZIP archive');
    let count = v.getUint16(eocd + 10, true);
    let dirOffset = v.getUint32(eocd + 16, true);
    // ZIP64
    if (count === 0xffff || dirOffset === 0xffffffff) {
      const locator = eocd - 20;
      if (locator >= 0 && v.getUint32(locator, true) === 0x07064b50) {
        const z64 = Number(v.getBigUint64(locator + 8, true));
        if (z64 >= 0 && z64 + 56 <= n && v.getUint32(z64, true) === 0x06064b50) {
          count = Number(v.getBigUint64(z64 + 32, true));
          dirOffset = Number(v.getBigUint64(z64 + 48, true));
        }
      }
    }
    if (count > MAX_ENTRIES) throw new ZipError('too many entries');
    let p = dirOffset;
    const decoder = new TextDecoder('utf-8');
    for (let i = 0; i < count; i++) {
      if (p + 46 > n || v.getUint32(p, true) !== 0x02014b50) throw new ZipError('damaged directory');
      const flags = v.getUint16(p + 8, true);
      const method = v.getUint16(p + 10, true);
      let compressedSize = v.getUint32(p + 20, true);
      let size = v.getUint32(p + 24, true);
      const nameLength = v.getUint16(p + 28, true);
      const extraLength = v.getUint16(p + 30, true);
      const commentLength = v.getUint16(p + 32, true);
      let offset = v.getUint32(p + 42, true);
      const nameBytes = this.bytes.subarray(p + 46, p + 46 + nameLength);
      const name = (flags & 0x800) ? decoder.decode(nameBytes) : latin1(nameBytes);
      // ZIP64 extra field
      let e = p + 46 + nameLength;
      const extraEnd = e + extraLength;
      while (e + 4 <= extraEnd) {
        const id = v.getUint16(e, true);
        const len = v.getUint16(e + 2, true);
        if (id === 1) {
          let q = e + 4;
          if (size === 0xffffffff) { size = Number(v.getBigUint64(q, true)); q += 8; }
          if (compressedSize === 0xffffffff) { compressedSize = Number(v.getBigUint64(q, true)); q += 8; }
          if (offset === 0xffffffff) { offset = Number(v.getBigUint64(q, true)); }
        }
        e += 4 + len;
      }
      if (!name.endsWith('/')) this.entries.set(name, { method, compressedSize, size, offset, flags });
      p = extraEnd + commentLength;
    }
  }

  has(name) {
    return this.entries.has(name);
  }

  // The name of an entry regardless of case (Word itself ignores the case of part names).
  find(name) {
    if (this.entries.has(name)) return name;
    const lower = name.toLowerCase();
    for (const key of this.entries.keys()) if (key.toLowerCase() === lower) return key;
    return null;
  }

  async read(name) {
    const key = this.find(name);
    if (!key) return null;
    const entry = this.entries.get(key);
    if (entry.flags & 1) throw new ZipError('encrypted entry');
    const v = this.view;
    const p = entry.offset;
    if (p + 30 > this.bytes.length || v.getUint32(p, true) !== 0x04034b50) throw new ZipError('damaged entry');
    const start = p + 30 + v.getUint16(p + 26, true) + v.getUint16(p + 28, true);
    const data = this.bytes.subarray(start, start + entry.compressedSize);
    const limit = Math.min(MAX_ENTRY_SIZE, MAX_TOTAL_SIZE - this.total);
    let out;
    if (entry.method === 0) {
      if (data.length > limit) throw new ZipError('entry too large');
      out = data.slice();
    } else if (entry.method === 8) {
      out = await transform(data, new DecompressionStream('deflate-raw'), limit);
    } else {
      throw new ZipError('unsupported compression');
    }
    this.total += out.length;
    return out;
  }

  async text(name) {
    const bytes = await this.read(name);
    return bytes ? new TextDecoder('utf-8').decode(bytes) : null;
  }
}

function latin1(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return s;
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

export class ZipWriter {
  constructor() {
    this.files = [];  // {name, data (Uint8Array), compress}
  }

  add(name, data, compress = true) {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    this.files.push({ name, data: bytes, compress });
  }

  async finish() {
    const encoder = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    // DOS date and time of now
    const d = new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    for (const f of this.files) {
      const name = encoder.encode(f.name);
      const crc = crc32(f.data);
      let body = f.data;
      let method = 0;
      if (f.compress && f.data.length > 64) {
        const packed = await transform(f.data, new CompressionStream('deflate-raw'), Infinity);
        if (packed.length < f.data.length) {
          body = packed;
          method = 8;
        }
      }
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x800, true);  // names in UTF-8
      local.setUint16(8, method, true);
      local.setUint16(10, time, true);
      local.setUint16(12, date, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, body.length, true);
      local.setUint32(22, f.data.length, true);
      local.setUint16(26, name.length, true);
      local.setUint16(28, 0, true);
      parts.push(new Uint8Array(local.buffer), name, body);

      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true);
      c.setUint16(4, 20, true);
      c.setUint16(6, 20, true);
      c.setUint16(8, 0x800, true);
      c.setUint16(10, method, true);
      c.setUint16(12, time, true);
      c.setUint16(14, date, true);
      c.setUint32(16, crc, true);
      c.setUint32(20, body.length, true);
      c.setUint32(24, f.data.length, true);
      c.setUint16(28, name.length, true);
      c.setUint32(42, offset, true);
      central.push(new Uint8Array(c.buffer), name);
      offset += 30 + name.length + body.length;
    }
    const centralSize = central.reduce((n, p) => n + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.files.length, true);
    end.setUint16(10, this.files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    const all = [...parts, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
    let pos = 0;
    for (const p of all) {
      out.set(p, pos);
      pos += p.length;
    }
    return out;
  }
}
