import { api } from './api';

export interface PdfColumn {
  header: string;
  align?: 'left' | 'right' | 'center';
  /** Keeps the cell on one line */
  nowrap?: boolean;
  /** Fixed width in mm (compact documents) */
  width?: number;
  /** Quantities such as "5 L 500 ml": litres line up under litres and ml under ml (compact documents) */
  litres?: boolean;
}

/** A list holds one line per product; line 2 of one cell sits beside line 2 of the next (compact documents) */
export type PdfCell = string | number | string[];

export interface PdfDoc {
  title: string;
  number: string;
  date: string;
  status?: string;
  parties: { label: string; lines: (string | null | undefined | false)[] }[];
  meta?: [string, string | null | undefined][];
  columns: PdfColumn[];
  rows: PdfCell[][];
  /** Name and value; compact documents may give a value for each `litres` column */
  totals?: string[][];
  notes?: string | null;
  signatures?: string[];
  filename: string;
  /** Small type and tight rows, for lists that can run long */
  compact?: boolean;
  /** Compact documents: rows under a heading that is repeated on every page they run to; used in place of `rows` */
  sections?: { title: string; note?: string; rows: PdfCell[][] }[];
  /** Compact documents: a totals row inside the table, after its last row */
  foot?: string[];
  landscape?: boolean;
  /** Compact documents: heading over `totals`, which sit under the product and quantity columns */
  totalsTitle?: string;
}

// standard PDF fonts have no rupee sign, so amounts are written "Rs."
const two = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const upTo3 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });
export const amt = (v: unknown) => `Rs. ${two.format(Number(v ?? 0))}`;
export const qtyText = (v: unknown, uom?: string) => `${upTo3.format(Number(v ?? 0))}${uom ? ` ${uom}` : ''}`;

export interface Company { name?: string; address?: string; gstin?: string; phone?: string; email?: string }

let company: Promise<Company> | null = null;
function companyProfile() {
  company ??= api<any>('/settings').then((s) => s.company ?? {}).catch(() => ({}));
  return company;
}
/** Call after the company details are edited */
export function clearCompanyCache() {
  company = null;
}

const BRAND: [number, number, number] = [77, 33, 24]; // Fresh Maker brown

let logo: Promise<string | null> | null = null;
/** The logo as a data URL for the PDF header (none if it cannot be loaded) */
function logoImage() {
  logo ??= fetch('/logo-192.png')
    .then((r) => (r.ok ? r.blob() : Promise.reject()))
    .then((blob) => new Promise<string>((resolve) => { const fr = new FileReader(); fr.onload = () => resolve(String(fr.result)); fr.readAsDataURL(blob); }))
    .catch(() => null);
  return logo;
}

type Doc = import('jspdf').jsPDF;

/** The top, table and totals of a compact document; returns how far down the page it reached */
function compactBody(doc: Doc, autoTable: typeof import('jspdf-autotable').default, d: PdfDoc, co: Company, mark: string | null) {
  const W = doc.internal.pageSize.getWidth();
  const M = 8;
  const endOfTable = () => (doc as any).lastAutoTable.finalY as number;
  if (mark) doc.addImage(mark, 'PNG', M, 6, 11, 11);
  const tx = mark ? M + 13 : M;
  doc.setFont('helvetica', 'bold').setFontSize(12).setTextColor(...BRAND);
  doc.text(co.name || 'Fresh Maker', tx, 11);
  doc.text(d.title, W - M, 11, { align: 'right' });
  doc.setFont('helvetica', 'normal').setFontSize(7.5).setTextColor(0);
  const about = [co.address, co.gstin && `GSTIN: ${co.gstin}`, co.phone && `Ph: ${co.phone}`].filter(Boolean).join('   ').replace(/\s*\n\s*/g, ', ');
  if (about) doc.text(doc.splitTextToSize(about, 115).slice(0, 2), tx, 14.5);
  doc.text(`${d.number}   |   ${d.date}`, W - M, 15, { align: 'right' });
  doc.setDrawColor(200).line(M, 19, W - M, 19);

  // who and when, side by side and on as few lines as possible
  const facts = [...d.parties.map((p) => [p.label, p.lines.filter(Boolean).join(', ')]), ...(d.meta ?? [])].filter(([, v]) => v) as [string, string][];
  let x = M, y = 23;
  doc.setFontSize(8);
  for (const [k, v] of facts) {
    const label = `${k}: `;
    doc.setFont('helvetica', 'normal');
    const lw = doc.getTextWidth(label);
    doc.setFont('helvetica', 'bold');
    const lines: string[] = doc.splitTextToSize(v, W - 2 * M - lw);
    const vw = Math.max(...lines.map((t) => doc.getTextWidth(t)));
    if (x > M && x + lw + vw > W - M) { x = M; y += 4; }
    doc.setFont('helvetica', 'normal').setTextColor(110).text(label, x, y);
    doc.setFont('helvetica', 'bold').setTextColor(0).text(lines, x + lw, y);
    if (lines.length > 1) { x = M; y += 4 * lines.length; } else x += lw + vw + 8;
  }
  if (x === M) y -= 4;

  const SIZE = 7.5, PAD = 0.75, SIDE = 1.2;
  const LINE = (SIZE / doc.internal.scaleFactor) * 1.15;
  const n = d.columns.length;
  const asLines = (v: PdfCell) => (Array.isArray(v) ? v : String(v ?? '').split('\n'));
  const sections: NonNullable<PdfDoc['sections']> = d.sections ?? [{ title: '', rows: d.rows }];
  // room for the ml only when something on the list has any
  const anyMl = [...sections.flatMap((sec) => sec.rows.flatMap((r) => r.filter((_, i) => d.columns[i].litres).flatMap(asLines))), ...(d.totals ?? []).flatMap((t) => t.slice(1))].some((t) => / ml$/.test(t));
  doc.setFont('helvetica', 'bold').setFontSize(SIZE);
  const mlRoom = anyMl ? doc.getTextWidth(' 888 ml') : 0;

  /** A product name too long for its column takes two lines, so the quantities beside it skip one too */
  const fit = (row: PdfCell[]): string[][] => {
    doc.setFont('helvetica', 'normal').setFontSize(SIZE);
    const cells = row.map(asLines);
    const listed = row.map((v, i) => (Array.isArray(v) ? i : -1)).filter((i) => i >= 0);
    const wrapped = cells.map((c, i) => c.map((t) => (listed.includes(i) && d.columns[i].width ? (doc.splitTextToSize(t, d.columns[i].width - 2 * SIDE - 0.1) as string[]) : [t])));
    const count = Math.max(0, ...listed.map((i) => cells[i].length));
    const tall = Array.from({ length: count }, (_, k) => Math.max(...listed.map((i) => wrapped[i][k]?.length ?? 1)));
    return cells.map((c, i) => (listed.includes(i) ? tall.flatMap((h, k) => Array.from({ length: h }, (_, j) => wrapped[i][k]?.[j] ?? '')) : c));
  };
  const drawLitres = (cell: { x: number; y: number; width: number }, lines: string[], bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(SIZE).setTextColor(0);
    const right = cell.x + cell.width - SIDE;
    lines.forEach((t, k) => {
      const [, l, ml] = /^(.*? L)?\s*(\d+ ml)?$/.exec(t) ?? [null, t, undefined];
      const base = cell.y + PAD + (SIZE / doc.internal.scaleFactor) * 0.85 + k * LINE;
      if (l) doc.text(l, right - mlRoom, base, { align: 'right' });
      if (ml) doc.text(ml, right, base, { align: 'right' });
    });
  };
  // every width is fixed, so the totals table has the same column edges as the list
  const open = d.columns.filter((c) => !c.width).length;
  const spare = (W - 2 * M - d.columns.reduce((t, c) => t + (c.width ?? 0), 0)) / (open || 1);
  const table = {
    margin: { left: M, right: M, top: 8, bottom: 14 }, theme: 'plain' as const, rowPageBreak: 'avoid' as const,
    styles: { fontSize: SIZE, cellPadding: { top: PAD, bottom: PAD, left: SIDE, right: SIDE }, lineColor: 205, textColor: 0 },
    columnStyles: Object.fromEntries(d.columns.map((c, i) => [i, { halign: c.align ?? ('left' as const), cellWidth: c.width ?? spare }])),
  };
  const band = { fillColor: [240, 230, 226] as [number, number, number], textColor: BRAND, fontSize: 8.5, fontStyle: 'bold' as const, halign: 'left' as const };

  sections.forEach((sec, at) => {
    const rows = sec.rows.map(fit);
    autoTable(doc, {
      ...table, startY: at ? endOfTable() + 2.5 : y + 2,
      head: [
        ...(sec.title ? [[{ content: `${sec.title}${sec.note ? `   (${sec.note})` : ''}`, colSpan: n, styles: band }]] : []),
        d.columns.map((c) => ({ content: c.header, styles: { halign: c.align ?? ('left' as const) } })),
      ],
      body: rows.map((r) => r.map((c, i) => (d.columns[i].litres ? c.map(() => ' ') : c).join('\n'))),
      foot: d.foot ? [d.foot.map((content, i) => ({ content, styles: { halign: d.columns[i].align ?? ('left' as const) } }))] : undefined, showFoot: 'lastPage' as const,
      footStyles: { fillColor: band.fillColor, textColor: BRAND, fontSize: SIZE, fontStyle: 'bold' as const },
      headStyles: { fillColor: BRAND, textColor: 255, fontSize: SIZE },
      bodyStyles: { lineWidth: { bottom: 0.15 } },
      didDrawCell: (h) => { if (h.section === 'body' && d.columns[h.column.index].litres) drawLitres(h.cell, rows[h.row.index][h.column.index]); },
    });
  });

  // totals use the same columns as the list: the name under the product, the quantities under the last columns
  const totals = d.totals ?? [];
  if (totals.length) {
    const lead = n - 3;
    const values = totals[0].length - 1;
    autoTable(doc, {
      ...table, startY: endOfTable() + 2.5, pageBreak: 'avoid',
      head: d.totalsTitle && totals.length > 1 ? [[{ content: '', colSpan: lead }, { content: d.totalsTitle, colSpan: 3, styles: band }]] : [],
      body: totals.map(([name]) => [...Array(lead).fill(''), { content: name, colSpan: 3 - values }, ...Array(values).fill(' ')]),
      didParseCell: (h) => {
        if (h.section !== 'body' || h.column.index < lead) return;
        const last = h.row.index === totals.length - 1;
        h.cell.styles.halign = 'left';
        h.cell.styles.lineWidth = last ? { top: 0.3 } : { bottom: 0.15 };
        if (last) { h.cell.styles.fontStyle = 'bold'; h.cell.styles.lineColor = BRAND; }
      },
      didDrawCell: (h) => { if (h.section === 'body' && h.column.index >= n - values) drawLitres(h.cell, [totals[h.row.index][h.column.index - n + values + 1]], h.row.index === totals.length - 1); },
    });
  }
  return endOfTable() + 2;
}

/** The usual layout: logo, parties, table and totals; returns how far down the page it reached */
function fullBody(doc: Doc, autoTable: typeof import('jspdf-autotable').default, d: PdfDoc, co: Company, mark: string | null) {
  const W = doc.internal.pageSize.getWidth();
  const M = 14;

  // logo, then the company name and details beside it
  const tx = mark ? M + 22 : M;
  if (mark) doc.addImage(mark, 'PNG', M, 9, 19, 19);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(...BRAND);
  doc.text(co.name || 'Fresh Maker', tx, 18);
  doc.setTextColor(0);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const coLines = [co.address, [co.gstin && `GSTIN: ${co.gstin}`, co.phone && `Ph: ${co.phone}`, co.email].filter(Boolean).join('   ')].filter(Boolean) as string[];
  if (coLines.length) doc.text(doc.splitTextToSize(coLines.join('\n'), 100), tx, 23);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(...BRAND);
  doc.text(d.title, W - M, 18, { align: 'right' });
  doc.setTextColor(0);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text(d.number, W - M, 24, { align: 'right' });
  doc.text(`Date: ${d.date}`, W - M, 29, { align: 'right' });
  if (d.status) doc.text(`Status: ${d.status.replace(/_/g, ' ')}`, W - M, 34, { align: 'right' });
  doc.setDrawColor(200);
  doc.line(M, 38, W - M, 38);

  let y = 45;
  const colW = (W - 2 * M) / Math.max(1, d.parties.length);
  let bottom = y;
  d.parties.forEach((p, i) => {
    const x = M + i * colW;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(110);
    doc.text(p.label.toUpperCase(), x, y);
    doc.setTextColor(0);
    doc.setFontSize(9.5);
    const lines = p.lines.filter(Boolean) as string[];
    let ly = y + 5;
    lines.forEach((t, k) => {
      doc.setFont('helvetica', k === 0 ? 'bold' : 'normal');
      const wrapped = doc.splitTextToSize(t, colW - 6);
      doc.text(wrapped, x, ly);
      ly += wrapped.length * 4.4;
    });
    bottom = Math.max(bottom, ly);
  });
  y = bottom + 2;

  const meta = (d.meta ?? []).filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== '—');
  if (meta.length) {
    autoTable(doc, {
      startY: y, theme: 'plain', margin: { left: M, right: M }, styles: { fontSize: 8.5, cellPadding: 1 },
      body: chunk(meta.map(([k, v]) => [k, String(v)]).flat(), 6),
      columnStyles: { 0: { fontStyle: 'bold', textColor: 110 }, 2: { fontStyle: 'bold', textColor: 110 }, 4: { fontStyle: 'bold', textColor: 110 } },
    });
    y = (doc as any).lastAutoTable.finalY + 3;
  }

  autoTable(doc, {
    startY: y, margin: { left: M, right: M }, theme: 'grid',
    head: [d.columns.map((c) => c.header)],
    body: d.rows.map((r) => r.map((v) => String(v ?? ''))),
    headStyles: { fillColor: BRAND, textColor: 255, fontSize: 8.5 },
    styles: { fontSize: 8.5, cellPadding: 1.8 },
    columnStyles: Object.fromEntries(d.columns.map((c, i) => [i, { halign: c.align ?? 'left', ...(c.nowrap ? { cellWidth: 'wrap' as const } : {}) }])),
    // headings line up with their numbers
    didParseCell: (h: any) => { if (h.section === 'head') h.cell.styles.halign = d.columns[h.column.index]?.align ?? 'left'; },
  });
  y = (doc as any).lastAutoTable.finalY + 2;

  if (d.totals?.length) {
    autoTable(doc, {
      startY: y, theme: 'plain', margin: { left: W / 2, right: M }, styles: { fontSize: 9.5, cellPadding: 1.2 },
      body: d.totals,
      columnStyles: { 0: { halign: 'right' }, 1: { halign: 'right', fontStyle: 'bold' } },
      didParseCell: (h: any) => { if (h.row.index === d.totals!.length - 1) h.cell.styles.fontStyle = 'bold'; },
    });
    y = (doc as any).lastAutoTable.finalY + 4;
  }
  return y;
}

/** Builds a one-document A4 PDF and downloads it */
export async function downloadPdf(d: PdfDoc) {
  const [{ jsPDF }, { default: autoTable }, co, mark] = await Promise.all([import('jspdf'), import('jspdf-autotable'), companyProfile(), logoImage()]);
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: d.landscape ? 'landscape' : 'portrait' });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = d.compact ? 8 : 14;
  const y = d.compact ? compactBody(doc, autoTable, d, co, mark) : fullBody(doc, autoTable, d, co, mark);

  if (d.notes) {
    doc.setFontSize(8.5);
    doc.setFont('helvetica', 'bold');
    doc.text('Notes', M, y + 2);
    doc.setFont('helvetica', 'normal');
    doc.text(doc.splitTextToSize(d.notes, W - 2 * M), M, y + 7);
  }

  if (d.signatures?.length) {
    const sy = H - (d.compact ? 16 : 28);
    // a long list can reach the foot of the page; sign on a fresh page rather than over the text
    const end = y + (d.notes ? 7 + doc.splitTextToSize(d.notes, W - 2 * M).length * 4 : 0);
    if (end > sy - (d.compact ? 8 : 12)) doc.addPage();
    const sw = (W - 2 * M) / d.signatures.length;
    doc.setFontSize(d.compact ? 7.5 : 8.5);
    d.signatures.forEach((s, i) => {
      const x = M + i * sw;
      doc.line(x + 4, sy, x + sw - 8, sy);
      doc.text(s, x + 4, sy + (d.compact ? 3.5 : 5));
    });
  }

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFontSize(7.5);
    doc.setTextColor(130);
    doc.text(`${d.number} · page ${p} of ${pages} · generated ${new Date().toLocaleString('en-IN')}`, W / 2, H - (d.compact ? 6 : 8), { align: 'center' });
  }
  doc.save(d.filename);
}

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
