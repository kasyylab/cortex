import { buildPdf } from '../scripts/lib/minimalPdf';
import { PdfParser } from '../src/adapters/parsers/pdf';
const p = new PdfParser();
const ok = buildPdf([{ paragraphs: ['Hello world page one. This is a test of text extraction.', 'Second paragraph here.'] }, { paragraphs: ['Page two content (with parens) and backslash \\ ok.'] }], { title: 'Smoke Test' });
const r = await p.parse({ path: 'x.pdf', fileName: 'x.pdf', ext: '.pdf', bytes: ok });
console.log(JSON.stringify(r.pages), r.title);
for (const [name, bytes] of [['enc', buildPdf([{ paragraphs: ['secret'] }], { title: 'E', userPassword: 'pw' })], ['img', buildPdf([{ paragraphs: [] }], { title: 'I' })], ['garbage', Buffer.from('%PDF-1.4\nthis is not a pdf at all')], ['trunc', ok.subarray(0, 200)]] as const) {
  try { await p.parse({ path: 'x.pdf', fileName: 'x.pdf', ext: '.pdf', bytes }); console.log(name, 'parsed?!'); } catch (e: any) { console.log(name, e.code, e.message.slice(0, 120)); }
}
