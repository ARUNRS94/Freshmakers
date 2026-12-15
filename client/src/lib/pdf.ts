import { api } from './api';

export interface PdfColumn {
  header: string;
  align?: 'left' | 'right' | 'center';
  /** Keeps the cell on one line */
  nowrap?: boolean;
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

/** Builds a one-document A4 PDF and downloads it */
export async function downloadPdf(d: PdfDoc) {
  const [{ jsPDF }, { default: autoTable }, co, mark] = await Promise.all([import('jspdf'), import('jspdf-autotable'), companyProfile(), logoImage()]);
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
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

  if (d.notes) {
    doc.setFontSize(8.5);
    doc.setFont('helvetica', 'bold');
    doc.text('Notes', M, y + 2);
    doc.setFont('helvetica', 'normal');
    doc.text(doc.splitTextToSize(d.notes, W - 2 * M), M, y + 7);
  }

  if (d.signatures?.length) {
    const sy = H - 28;
    // a long list can reach the foot of the page; sign on a fresh page rather than over the text
    const end = y + (d.notes ? 7 + doc.splitTextToSize(d.notes, W - 2 * M).length * 4 : 0);
    if (end > sy - 12) doc.addPage();
    const sw = (W - 2 * M) / d.signatures.length;
    doc.setFontSize(8.5);
    d.signatures.forEach((s, i) => {
      const x = M + i * sw;
      doc.line(x + 4, sy, x + sw - 8, sy);
      doc.text(s, x + 4, sy + 5);
    });
  }

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFontSize(7.5);
    doc.setTextColor(130);
    doc.text(`${d.number} · page ${p} of ${pages} · generated ${new Date().toLocaleString('en-IN')}`, W / 2, H - 8, { align: 'center' });
  }
  doc.save(d.filename);
}

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
