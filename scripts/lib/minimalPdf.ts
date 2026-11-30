import { createHash, randomBytes } from 'node:crypto';

/**
 * Writes small, standards-conforming PDF 1.4 files with real text (Helvetica, WinAnsi).
 * Used to generate the sample vault PDF and test fixtures (encrypted and image-only variants).
 */

export interface PdfPageSpec {
  /** Paragraphs; each is word-wrapped. Empty array draws a page with only a shape (no text). */
  paragraphs: string[];
}

export interface PdfOptions {
  title: string;
  author?: string;
  /** Adds a Standard security handler (RC4-40, R2) with this user password. */
  userPassword?: string;
}

const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');

function escapePdfString(s: string): string {
  return s.replace(/[^\x20-\x7e]/g, '?').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function wrap(text: string, width: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    if (line && line.length + 1 + w.length > width) {
      lines.push(line);
      line = w;
    } else {
      line = line ? `${line} ${w}` : w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + (s[i] ?? 0) + (key[i % key.length] ?? 0)) & 0xff;
    [s[i], s[j]] = [s[j] ?? 0, s[i] ?? 0];
  }
  const out = Buffer.alloc(data.length);
  let i = 0;
  j = 0;
  for (let n = 0; n < data.length; n++) {
    i = (i + 1) & 0xff;
    j = (j + (s[i] ?? 0)) & 0xff;
    [s[i], s[j]] = [s[j] ?? 0, s[i] ?? 0];
    out[n] = (data[n] ?? 0) ^ (s[((s[i] ?? 0) + (s[j] ?? 0)) & 0xff] ?? 0);
  }
  return out;
}

function padPassword(pw: string): Buffer {
  return Buffer.concat([Buffer.from(pw, 'latin1'), PAD]).subarray(0, 32);
}

function md5(...parts: Buffer[]): Buffer {
  const h = createHash('md5');
  for (const p of parts) h.update(p);
  return h.digest();
}

export function buildPdf(pages: PdfPageSpec[], opts: PdfOptions): Buffer {
  const objects: string[] = [];
  const add = (body: string): number => {
    objects.push(body);
    return objects.length;
  };
  const catalogId = add('');
  const pagesId = add('');
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const pageIds: number[] = [];
  for (const page of pages) {
    let content: string;
    if (page.paragraphs.length === 0) {
      content = '0.2 0.4 0.8 rg 72 400 468 200 re f';
    } else {
      const ops: string[] = ['BT', '/F1 11 Tf', '15 TL', '72 740 Td'];
      page.paragraphs.forEach((p, idx) => {
        if (idx > 0) ops.push('T*');
        for (const line of wrap(p, 88)) ops.push(`(${escapePdfString(line)}) Tj T*`);
      });
      ops.push('ET');
      content = ops.join('\n');
    }
    const streamId = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
    pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${streamId} 0 R >>`));
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  const infoId = add(`<< /Title (${escapePdfString(opts.title)}) /Author (${escapePdfString(opts.author ?? 'Cortex')}) /Producer (Cortex minimalPdf) >>`);

  const fileId = randomBytes(16);
  let encryptId: number | null = null;
  if (opts.userPassword !== undefined) {
    const P = -44;
    const ownerKey = md5(padPassword(`${opts.userPassword}-owner`)).subarray(0, 5);
    const O = rc4(ownerKey, padPassword(opts.userPassword));
    const pBytes = Buffer.alloc(4);
    pBytes.writeInt32LE(P);
    const key = md5(padPassword(opts.userPassword), O, pBytes, fileId).subarray(0, 5);
    const U = rc4(key, PAD);
    encryptId = add(`<< /Filter /Standard /V 1 /R 2 /O <${O.toString('hex')}> /U <${U.toString('hex')}> /P ${P} >>`);
  }

  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  const idHex = fileId.toString('hex');
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R${encryptId ? ` /Encrypt ${encryptId} 0 R` : ''} /ID [<${idHex}> <${idHex}>] >>\n`;
  out += `startxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
