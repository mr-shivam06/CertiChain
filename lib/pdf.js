'use strict';
// Minimal PDF writer (no libraries). Standard Helvetica fonts only, so text is
// limited to Latin characters. Used for the certificate and the verification report.

// Character widths (per 1000 units) for printable ASCII, from 0x20 (space) to 0x7E (~).
const HELV = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const HELV_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

const FONTS = { F1: { name: 'Helvetica', w: HELV }, F2: { name: 'Helvetica-Bold', w: HELV_BOLD }, F3: { name: 'Helvetica-Oblique', w: HELV } };

const safe = s => String(s ?? '')
  .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-')
  .replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
const esc = s => safe(s).replace(/([\\()])/g, '\\$1');

function textWidth(str, font, size) {
  const w = FONTS[font].w;
  let total = 0;
  for (const ch of safe(str)) {
    const code = ch.charCodeAt(0);
    total += code >= 32 && code <= 126 ? w[code - 32] : 556;
  }
  return (total * size) / 1000;
}

class Page {
  constructor(width, height) { this.w = width; this.h = height; this.ops = []; }
  // y values are measured from the TOP of the page, like on screen
  rect(x, y, w, h, { fill, stroke, lineWidth = 1 } = {}) {
    const o = [];
    if (fill) o.push(`${fill.join(' ')} rg`);
    if (stroke) o.push(`${stroke.join(' ')} RG ${lineWidth} w`);
    o.push(`${x} ${this.h - y - h} ${w} ${h} re ${fill && stroke ? 'B' : fill ? 'f' : 'S'}`);
    this.ops.push(o.join('\n'));
  }
  line(x1, y1, x2, y2, color, lineWidth = 1) {
    this.ops.push(`${color.join(' ')} RG ${lineWidth} w ${x1} ${this.h - y1} m ${x2} ${this.h - y2} l S`);
  }
  text(str, x, y, { font = 'F1', size = 12, color = [0, 0, 0], align = 'left', maxWidth } = {}) {
    let s = size;
    if (maxWidth) while (s > 8 && textWidth(str, font, s) > maxWidth) s -= 0.5;
    const width = textWidth(str, font, s);
    const px = align === 'center' ? x - width / 2 : align === 'right' ? x - width : x;
    this.ops.push(`BT ${color.join(' ')} rg /${font} ${s} Tf ${px.toFixed(2)} ${(this.h - y).toFixed(2)} Td (${esc(str)}) Tj ET`);
  }
  // Draws a QR code from a qrcode-generator object (black squares).
  qr(qrObj, x, y, size) {
    const n = qrObj.getModuleCount(), m = size / n;
    this.rect(x - 4, y - 4, size + 8, size + 8, { fill: [1, 1, 1] });
    const out = ['0.09 0.19 0.12 rg'];
    for (let r = 0; r < n; r++) {
      let c = 0;
      while (c < n) {
        if (!qrObj.isDark(r, c)) { c++; continue; }
        let end = c;
        while (end < n && qrObj.isDark(r, end)) end++;
        out.push(`${(x + c * m).toFixed(2)} ${(this.h - (y + (r + 1) * m)).toFixed(2)} ${((end - c) * m).toFixed(2)} ${m.toFixed(2)} re f`);
        c = end;
      }
    }
    this.ops.push(out.join('\n'));
  }
  content() { return this.ops.join('\n'); }
}

function build(page) {
  const objs = [];
  const add = body => { objs.push(body); return objs.length; };
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.w} ${page.h}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R >> >> >>`);
  const stream = Buffer.from(page.content(), 'latin1');
  objs.push(Buffer.concat([Buffer.from(`<< /Length ${stream.length} >>\nstream\n`), stream, Buffer.from('\nendstream')]));
  for (const f of ['F1', 'F2', 'F3']) add(`<< /Type /Font /Subtype /Type1 /BaseFont /${FONTS[f].name} /Encoding /WinAnsiEncoding >>`);

  const parts = [Buffer.from('%PDF-1.4\n')];
  const offsets = [];
  let pos = parts[0].length;
  objs.forEach((o, i) => {
    offsets.push(pos);
    const buf = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.isBuffer(o) ? o : Buffer.from(o, 'latin1'), Buffer.from('\nendobj\n')]);
    parts.push(buf);
    pos += buf.length;
  });
  let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) xref += String(off).padStart(10, '0') + ' 00000 n \n';
  xref += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${pos}\n%%EOF\n`;
  parts.push(Buffer.from(xref));
  return Buffer.concat(parts);
}

const FOREST = [0.122, 0.239, 0.18], CORAL = [0.91, 0.451, 0.353], CREAM = [0.96, 0.925, 0.851];
const MUTED = [0.35, 0.43, 0.38], WHITE = [1, 1, 1];

// ---------- the degree certificate (A4 landscape) ----------
function certificatePdf(c, qrObj, verifyUrl) {
  const p = new Page(842, 595);
  p.rect(0, 0, 842, 595, { fill: CREAM });
  p.rect(22, 22, 798, 551, { stroke: FOREST, lineWidth: 3 });
  p.rect(32, 32, 778, 531, { stroke: CORAL, lineWidth: 1 });

  p.text('CERTICHAIN  -  BLOCKCHAIN-VERIFIED CERTIFICATE', 421, 72, { font: 'F2', size: 10, color: CORAL, align: 'center' });
  p.text(c.institution || 'University', 421, 110, { font: 'F2', size: 26, color: FOREST, align: 'center', maxWidth: 700 });
  p.text('Degree Certificate', 421, 162, { font: 'F2', size: 40, color: FOREST, align: 'center' });
  p.line(361, 182, 481, 182, CORAL, 2.5);

  p.text('This is to certify that', 421, 222, { font: 'F3', size: 14, color: MUTED, align: 'center' });
  p.text(c.student_name, 421, 272, { font: 'F2', size: 36, color: FOREST, align: 'center', maxWidth: 680 });
  p.text('has been awarded the degree of', 421, 312, { font: 'F3', size: 14, color: MUTED, align: 'center' });
  p.text(c.degree, 421, 352, { font: 'F2', size: 26, color: FOREST, align: 'center', maxWidth: 680 });
  p.text(`${c.branch}  |  Year ${c.year}`, 421, 382, { font: 'F1', size: 16, color: FOREST, align: 'center', maxWidth: 680 });

  p.line(60, 425, 782, 425, [0.85, 0.8, 0.69], 1);

  const y0 = 455;
  p.text('CERTIFICATE ID', 60, y0, { font: 'F2', size: 8, color: CORAL });
  p.text(c.certificate_id, 60, y0 + 16, { font: 'F2', size: 14, color: FOREST });
  p.text('ROLL NUMBER', 260, y0, { font: 'F2', size: 8, color: CORAL });
  p.text(c.roll_no, 260, y0 + 16, { font: 'F1', size: 13, color: FOREST });
  p.text('ISSUED ON', 400, y0, { font: 'F2', size: 8, color: CORAL });
  p.text(String(c.issued_at).slice(0, 10), 400, y0 + 16, { font: 'F1', size: 13, color: FOREST });
  p.text('BLOCK', 520, y0, { font: 'F2', size: 8, color: CORAL });
  p.text('#' + (c.chain_block ?? '-'), 520, y0 + 16, { font: 'F1', size: 13, color: FOREST });

  p.text('FINGERPRINT (SHA-256)', 60, y0 + 46, { font: 'F2', size: 8, color: CORAL });
  p.text(c.metadata_hash.slice(0, 32), 60, y0 + 60, { font: 'F1', size: 9, color: MUTED });
  p.text(c.metadata_hash.slice(32), 60, y0 + 72, { font: 'F1', size: 9, color: MUTED });

  p.qr(qrObj, 690, 440, 84);
  p.text('Scan to verify', 732, 548, { font: 'F2', size: 8, color: FOREST, align: 'center' });
  p.text(verifyUrl, 60, 545, { font: 'F1', size: 7.5, color: MUTED, maxWidth: 560 });
  return build(p);
}

// ---------- verification report (A4 portrait) ----------
function reportPdf({ result, reason, rows, checks, generatedAt, verifiedBy }) {
  const p = new Page(595, 842);
  const color = result === 'VALID' ? [0.176, 0.353, 0.263] : result === 'REVOKED' ? CORAL : result === 'INVALID' ? [0.54, 0.18, 0.11] : MUTED;
  p.rect(0, 0, 595, 90, { fill: FOREST });
  p.text('CertiChain', 40, 52, { font: 'F2', size: 26, color: CREAM });
  p.text('Verification report', 40, 74, { font: 'F1', size: 12, color: CREAM });

  p.rect(40, 120, 515, 70, { fill: color });
  p.text(result, 60, 160, { font: 'F2', size: 30, color: WHITE });
  p.text(reason, 60, 180, { font: 'F1', size: 10, color: WHITE, maxWidth: 480 });

  let y = 230;
  if (checks && checks.length) {
    p.text('CHECKS PERFORMED', 40, y, { font: 'F2', size: 9, color: CORAL });
    y += 20;
    for (const c of checks) {
      p.text(c.pass ? '[PASS]' : '[FAIL]', 40, y, { font: 'F2', size: 10, color: c.pass ? [0.176, 0.353, 0.263] : [0.54, 0.18, 0.11] });
      p.text(c.label, 90, y, { font: 'F1', size: 10, color: FOREST, maxWidth: 460 });
      y += 18;
    }
    y += 14;
  }
  p.text('CERTIFICATE DETAILS', 40, y, { font: 'F2', size: 9, color: CORAL });
  y += 22;
  for (const [k, v] of rows) {
    p.text(k, 40, y, { font: 'F2', size: 10, color: MUTED });
    p.text(v, 190, y, { font: 'F1', size: 10, color: FOREST, maxWidth: 360 });
    y += 20;
  }
  p.line(40, 780, 555, 780, [0.85, 0.8, 0.69], 1);
  p.text(`Generated ${generatedAt}${verifiedBy ? ' for ' + verifiedBy : ''}`, 40, 800, { font: 'F1', size: 8.5, color: MUTED, maxWidth: 515 });
  p.text('This report reflects the state of the CertiChain ledger at the time it was generated.', 40, 814, { font: 'F3', size: 8.5, color: MUTED });
  return build(p);
}

module.exports = { certificatePdf, reportPdf, textWidth };
