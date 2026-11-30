import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

/**
 * Renders the Cortex app icon (rounded gradient tile with a "C" ring and a small knowledge graph)
 * with signed-distance anti-aliasing and writes resources/icon.png plus a multi-size icon.ico.
 */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(size: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const clamp = (v: number, lo = 0, hi = 1): number => Math.max(lo, Math.min(hi, v));

function render(size: number): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  const s = size / 512;
  const nodes: [number, number, number][] = [
    [338, 196, 30],
    [372, 318, 26],
    [270, 262, 22],
  ];
  const segDist = (px: number, py: number, ax: number, ay: number, bx: number, by: number): number => {
    const t = clamp(((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2));
    return Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay)));
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = (x + 0.5) / s;
      const py = (y + 0.5) / s;
      // Rounded tile
      const r = 112;
      const qx = Math.max(Math.abs(px - 256) - (256 - 24 - r), 0);
      const qy = Math.max(Math.abs(py - 256) - (256 - 24 - r), 0);
      const tile = Math.hypot(qx, qy) - r;
      const tileA = clamp(0.5 - tile * s);
      const g = clamp((px + py) / 1024);
      let cr = 0x5b + (0x2c - 0x5b) * g;
      let cg = 0x7c + (0x3a - 0x7c) * g;
      let cb = 0xff + (0xc9 - 0xff) * g;
      // "C" ring (open on the right)
      const d = Math.hypot(px - 236, py - 256);
      const ring = Math.abs(d - 128) - 30;
      const angle = Math.atan2(py - 256, px - 236);
      const open = Math.abs(angle) < 0.75 ? 1 : 0;
      let white = open ? 0 : clamp(0.5 - ring * s);
      // Graph edges + nodes
      const edges: [number, number][] = [
        [0, 1],
        [1, 2],
        [2, 0],
      ];
      for (const [a, b] of edges) {
        const na = nodes[a] as [number, number, number];
        const nb = nodes[b] as [number, number, number];
        white = Math.max(white, clamp(0.5 - (segDist(px, py, na[0], na[1], nb[0], nb[1]) - 7) * s) * 0.9);
      }
      for (const [nx, ny, nr] of nodes) white = Math.max(white, clamp(0.5 - (Math.hypot(px - nx, py - ny) - nr) * s));
      cr = cr + (255 - cr) * white;
      cg = cg + (255 - cg) * white;
      cb = cb + (255 - cb) * white;
      const i = (y * size + x) * 4;
      out[i] = Math.round(cr);
      out[i + 1] = Math.round(cg);
      out[i + 2] = Math.round(cb);
      out[i + 3] = Math.round(tileA * 255);
    }
  }
  return out;
}

function encodeIco(pngs: { size: number; data: Buffer }[]): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries: Buffer[] = [];
  let offset = 6 + 16 * pngs.length;
  for (const p of pngs) {
    const e = Buffer.alloc(16);
    e[0] = p.size >= 256 ? 0 : p.size;
    e[1] = p.size >= 256 ? 0 : p.size;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(p.data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += p.data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

const dir = path.join(import.meta.dirname, '..', 'resources');
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, 'icon.png'), encodePng(512, render(512)));
writeFileSync(path.join(dir, 'tray.png'), encodePng(32, render(32)));
writeFileSync(path.join(dir, 'icon.ico'), encodeIco([16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, data: encodePng(size, render(size)) }))));
console.log(`Wrote icons to ${dir}`);
