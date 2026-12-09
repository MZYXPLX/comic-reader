// Writes test-comics/sample.pdf: prose pages with comic pages in between, drawn as vectors
// with real typeset lettering. Used to check detection without any copyrighted comics.
//   node scripts/make-test-pdf.mjs
import { mkdirSync, writeFileSync } from 'node:fs';

const W = 612, H = 936; // 8.5 x 13 in, comic-ish proportions
let seed = 7;
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

const K = 0.5523;
const f = (n) => n.toFixed(2);
const esc = (s) => s.replace(/[\\()]/g, (c) => '\\' + c);

function ellipse(cx, cy, rx, ry) {
  // PDF y axis points up; callers pass top-down coordinates, converted here.
  const y = H - cy;
  return `${f(cx + rx)} ${f(y)} m ` +
    `${f(cx + rx)} ${f(y + ry * K)} ${f(cx + rx * K)} ${f(y + ry)} ${f(cx)} ${f(y + ry)} c ` +
    `${f(cx - rx * K)} ${f(y + ry)} ${f(cx - rx)} ${f(y + ry * K)} ${f(cx - rx)} ${f(y)} c ` +
    `${f(cx - rx)} ${f(y - ry * K)} ${f(cx - rx * K)} ${f(y - ry)} ${f(cx)} ${f(y - ry)} c ` +
    `${f(cx + rx * K)} ${f(y - ry)} ${f(cx + rx)} ${f(y - ry * K)} ${f(cx + rx)} ${f(y)} c `;
}
const rect = (x, y, w, h) => `${f(x)} ${f(H - y - h)} ${f(w)} ${f(h)} re `;
const rgb = ([r, g, b]) => `${f(r)} ${f(g)} ${f(b)}`;

function text(lines, cx, cy, size, font = 'F2') {
  const lead = size * 1.18;
  let s = 'BT 0 0 0 rg ';
  lines.forEach((ln, i) => {
    const width = ln.length * size * 0.6; // rough Helvetica-Bold caps width
    const x = cx - width / 2;
    const y = H - (cy - ((lines.length - 1) * lead) / 2 + i * lead) - size * 0.35;
    s += `/${font} ${size} Tf 1 0 0 1 ${f(x)} ${f(y)} Tm (${esc(ln)}) Tj `;
  });
  return s + 'ET ';
}

function bubble(cx, cy, rx, ry, lines, tail) {
  let s = 'q 1 1 1 rg 0 0 0 RG 1.6 w ';
  if (tail) {
    const [tx, ty] = tail;
    s += `${f(cx - rx * 0.25)} ${f(H - cy)} m ${f(tx)} ${f(H - ty)} l ${f(cx + rx * 0.2)} ${f(H - cy)} l h B `;
  }
  s += ellipse(cx, cy, rx, ry) + 'B Q ';
  return s + text(lines, cx, cy, 9.5);
}

function caption(x, y, w, h, lines) {
  return `q 1 0.95 0.72 rg 0 0 0 RG 1.2 w ${rect(x, y, w, h)}B Q ` + text(lines, x + w / 2, y + h / 2, 8.5);
}

const palettes = [
  [0.62, 0.78, 0.9], [0.86, 0.74, 0.58], [0.7, 0.82, 0.66], [0.82, 0.68, 0.72], [0.58, 0.62, 0.75], [0.9, 0.84, 0.6],
];

function panelArt(x, y, w, h) {
  const base = palettes[Math.floor(rand() * palettes.length)];
  let s = `q ${rect(x, y, w, h)}W n ${rgb(base)} rg ${rect(x, y, w, h)}f `;
  // ground band
  s += `${rgb(base.map((v) => v * 0.7))} rg ${rect(x, y + h * (0.62 + rand() * 0.15), w, h)}f `;
  // figures: heads and bodies
  for (let i = 0; i < 2 + Math.floor(rand() * 2); i++) {
    const fx = x + w * (0.2 + rand() * 0.6), fy = y + h * (0.45 + rand() * 0.25), r = Math.min(w, h) * (0.07 + rand() * 0.05);
    const tone = 0.25 + rand() * 0.4;
    s += `${f(tone)} ${f(tone * 0.8)} ${f(tone * 0.7)} rg 0.08 0.08 0.08 RG 1.4 w ${ellipse(fx, fy + r * 2.2, r * 1.3, r * 1.8)}B `;
    s += `0.93 0.78 0.64 rg ${ellipse(fx, fy, r, r * 1.1)}B `;
  }
  // background strokes
  s += '0.15 0.15 0.15 RG 1 w ';
  for (let i = 0; i < 6; i++) {
    const x0 = x + rand() * w, y0 = y + rand() * h * 0.6;
    s += `${f(x0)} ${f(H - y0)} m ${f(x0 + (rand() - 0.5) * w * 0.5)} ${f(H - y0 - rand() * h * 0.2)} l S `;
  }
  s += 'Q ';
  s += `q 0 0 0 RG 2.2 w ${rect(x, y, w, h)}S Q `;
  return s;
}

const prose = [
  'This document mixes ordinary text pages with comic pages, the way a magazine,',
  'an anthology or a scanned collection might. The reader app should mark these',
  'prose pages as having no comic, and find the panels and speech bubbles on the',
  'comic pages that follow. Nothing on this page should be read as a panel.',
  '',
  'Detection works on the rendered page image: it estimates the gutter colour from',
  'the page edge, splits the page along empty gutters, and then looks for enclosed',
  'light shapes that contain rows of letter-sized marks. Those become bubbles.',
  '',
  'Real comics are harder than this file. Art runs off the page, bubbles break',
  'panel borders, captions sit on coloured boxes, and manga reads right to left.',
];

function prosePage(title) {
  let s = text([title], W / 2, 90, 20, 'F2');
  s += 'BT 0.1 0.1 0.1 rg /F1 11 Tf ';
  for (let r = 0; r < 3; r++) {
    prose.forEach((ln, i) => { s += `1 0 0 1 64 ${f(H - 150 - r * 230 - i * 16)} Tm (${esc(ln)}) Tj `; });
  }
  return s + 'ET ' + text([String(pages.length + 1)], W / 2, H - 40, 9, 'F1');
}

const pages = [];
pages.push(prosePage('A Note Before the Comic'));

// Page: 2x3 grid.
{
  let s = '';
  const m = 36, g = 14, pw = (W - 2 * m - g) / 2, ph = (H - 2 * m - 2 * g) / 3;
  const scripts = [
    [['WHERE DID THE', 'MAP GO?'], ['I LEFT IT ON', 'THE TABLE.']],
    [['THE TABLE BY', 'THE WINDOW?'], null],
    [['NO. THE OTHER', 'TABLE.'], ['THERE IS NO', 'OTHER TABLE.']],
    [['THEN WE HAVE', 'A PROBLEM.']],
    [['LOOK! TRACKS', 'IN THE SNOW.'], ['FRESH ONES.']],
    [['FOLLOW THEM.', 'QUIETLY.']],
  ];
  let k = 0;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 2; c++) {
    const x = m + c * (pw + g), y = m + r * (ph + g);
    s += panelArt(x, y, pw, ph);
    const lines = scripts[k++];
    if (lines[0]) s += bubble(x + pw * 0.32, y + ph * 0.2, pw * 0.27, ph * 0.13, lines[0], [x + pw * 0.38, y + ph * 0.42]);
    if (lines[1]) s += bubble(x + pw * 0.7, y + ph * 0.32, pw * 0.25, ph * 0.12, lines[1], [x + pw * 0.62, y + ph * 0.52]);
  }
  pages.push(s);
}

// Page: irregular layout, caption box, a bubble crossing the gutter.
{
  let s = '';
  const m = 36, g = 14;
  const top = { x: m, y: m, w: W - 2 * m, h: 300 };
  const left = { x: m, y: m + 300 + g, w: 220, h: H - 2 * m - 300 - g };
  const r1 = { x: m + 220 + g, y: m + 300 + g, w: W - 2 * m - 220 - g, h: (H - 2 * m - 300 - 2 * g) / 2 };
  const r2 = { x: r1.x, y: r1.y + r1.h + g, w: r1.w, h: r1.h };
  for (const p of [top, left, r1, r2]) s += panelArt(p.x, p.y, p.w, p.h);
  s += caption(top.x + 12, top.y + 12, 190, 34, ['MEANWHILE, ON THE', 'NORTH RIDGE...']);
  s += bubble(top.x + top.w * 0.62, top.y + 70, 120, 34, ['THIS IS WHERE', 'THE TRACKS END.'], [top.x + top.w * 0.55, top.y + 150]);
  s += bubble(top.x + top.w * 0.3, top.y + top.h - 4, 95, 30, ['SO WHERE DID', 'HE GO?'], null); // crosses the gutter
  s += bubble(left.x + left.w / 2, left.y + 70, 90, 40, ['UP.', 'HE WENT UP.'], [left.x + left.w * 0.4, left.y + 160]);
  s += bubble(r1.x + r1.w * 0.6, r1.y + 50, 110, 30, ['THAT CLIFF IS', 'A HUNDRED FEET!'], [r1.x + r1.w * 0.5, r1.y + 120]);
  s += bubble(r2.x + r2.w * 0.35, r2.y + 48, 100, 30, ['THEN WE CLIMB', 'A HUNDRED FEET.'], [r2.x + r2.w * 0.4, r2.y + 120]);
  s += bubble(r2.x + r2.w * 0.72, r2.y + 115, 60, 22, ['GREAT.'], [r2.x + r2.w * 0.66, r2.y + 170]);
  pages.push(s);
}

pages.push(prosePage('Afterword'));

// ---- write the PDF
const objs = [];
const add = (body) => { objs.push(body); return objs.length; };
const catalogId = add(null), pagesId = add(null);
const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
const kids = [];
for (const content of pages) {
  const sid = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
  kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${sid} 0 R >>`));
}
objs[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

let out = '%PDF-1.4\n';
const offsets = [];
objs.forEach((body, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
const xref = Buffer.byteLength(out, 'latin1');
out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

mkdirSync('test-comics', { recursive: true });
writeFileSync('test-comics/sample.pdf', out, 'latin1');
console.log(`wrote test-comics/sample.pdf (${pages.length} pages)`);
