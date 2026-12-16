import { api } from './api';

export interface PdfColumn {
  header: string;
  align?: 'left' | 'right' | 'center';
  /** Keeps the cell on one line */
  nowrap?: boolean;
  /** Fixed width in mm (compact documents) */
  width?: number;
}

export interface PdfDoc {
  title: string;
  number: string;
  date: string;
  status?: string;
  parties: { label: string; lines: (string | null | undefined | false)[] }[];
  meta?: [string, string | null | undefined][];
  columns: PdfColumn[];
  rows: (string | number)[][];
  totals?: [string, string][];
  notes?: string | null;
  signatures?: string[];
  filename: string;
  /** Small type and tight rows, for lists that can run long. A row whose first cell is blank continues the row above. */
  compact?: boolean;
  /** Compact documents: rows under a heading that is repeated on every page they run to; used in place of `rows` */
  sections?: { title: string; note?: string; rows: (string | number)[][] }[];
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

  // who and when, on as few lines as possible
  const facts = [...d.parties.map((p) => [p.label, p.lines.filter(Boolean).join(', ')]), ...(d.meta ?? [])].filter(([, v]) => v) as [string, string][];
  autoTable(doc, {
    startY: 20, theme: 'plain', margin: { left: M, right: M }, styles: { fontSize: 8, cellPadding: { top: 0.7, bottom: 0.7, left: 0, right: 3 } },
    body: [facts.map(([k, v]) => `${k}: ${v}`)],
    didParseCell: (h) => { if (h.column.index === 0) h.cell.styles.fontStyle = 'bold'; },
  });

  const sections: NonNullable<PdfDoc['sections']> = d.sections ?? [{ title: '', rows: d.rows }];
  sections.forEach((sec, at) => {
    const rows = sec.rows;
    const startsGroup = (i: number) => i >= rows.length || rows[i][0] !== '';
    let page = 0;
    let firstOnPage = -1;
    autoTable(doc, {
      startY: endOfTable() + (at ? 2.5 : 1), margin: { left: M, right: M, top: 8, bottom: 14 }, theme: 'plain',
      head: [
        ...(sec.title ? [[{ content: `${sec.title}${sec.note ? `   (${sec.note})` : ''}`, colSpan: d.columns.length,
          styles: { fillColor: [240, 230, 226] as [number, number, number], textColor: BRAND, fontSize: 8.5, halign: 'left' as const } }]] : []),
        d.columns.map((c) => c.header),
      ],
      body: rows.map((r) => r.map((v) => String(v ?? ''))),
      headStyles: { fillColor: BRAND, textColor: 255, fontSize: 7.5 },
      styles: { fontSize: 7.5, cellPadding: { top: 0.75, bottom: 0.75, left: 1.2, right: 1.2 }, lineColor: 205 },
      rowPageBreak: 'avoid',
      columnStyles: Object.fromEntries(d.columns.map((c, i) => [i, { halign: c.align ?? 'left', ...(c.width ? { cellWidth: c.width } : {}) }])),
      didParseCell: (h) => {
        if (h.section === 'head') { if (h.cell.colSpan === 1) h.cell.styles.halign = d.columns[h.column.index]?.align ?? 'left'; }
        // a line only between entries, not between the items of one entry
        else h.cell.styles.lineWidth = { bottom: startsGroup(h.row.index + 1) ? 0.15 : 0 };
      },
      didDrawCell: (h) => {
        if (h.section !== 'body') return;
        if (h.pageNumber !== page) { page = h.pageNumber; firstOnPage = h.row.index; }
        // an entry split over two pages says again what it belongs to
        const c = h.column.index;
        if (h.row.index !== firstOnPage || startsGroup(firstOnPage) || d.columns[c].align === 'right' || rows[firstOnPage][c] !== '') return;
        let i = firstOnPage;
        while (!startsGroup(i)) i--;
        doc.text(doc.splitTextToSize(String(rows[i][c] ?? ''), h.cell.width - 2.4)[0] ?? '', h.cell.x + 1.2, h.cell.y + 3.3);
      },
    });
  });

  if (d.totals?.length) {
    const last = d.totals[d.totals.length - 1];
    autoTable(doc, {
      startY: endOfTable() + 1.5, theme: 'plain', margin: { left: M, right: M, bottom: 14 }, pageBreak: 'avoid',
      styles: { fontSize: 8, cellPadding: { top: 0.6, bottom: 0.6, left: 1.2, right: 1.2 }, halign: 'right' },
      // two to a line, then the grand total
      body: [...chunk(d.totals.slice(0, -1).flat(), 4).map((r) => (r.length < 4 ? ['', '', ...r] : r)), ['', '', ...last]],
      columnStyles: { 1: { fontStyle: 'bold', cellWidth: 24 }, 3: { fontStyle: 'bold', cellWidth: 24 } },
      didParseCell: (h) => { if (h.row.index === h.table.body.length - 1) h.cell.styles.fontStyle = 'bold'; },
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
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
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
