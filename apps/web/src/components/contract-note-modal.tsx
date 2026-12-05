'use client';

import { useMutation } from '@tanstack/react-query';
import { Download, FileText, Loader2, Mail, Send, X } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EmailList } from '@/components/email-list';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth-store';
import { formatNumber } from '@/lib/format';

export type ContractNoteVariant = 'direct' | 'degum';

// A broker's Contract Note in the layout of the client's sample confirmation
// note (JDM/2627062002), under Ojas branding. Everything the deal (and, for
// degum, its shipment record) holds is pre-filled; all of it stays editable.
interface NoteData {
  firmName: string; firmAddress: string; firmEmail: string; firmPhone: string; firmMobile: string;
  noteNo: string; manualNoteNo: string; date: string;
  sellerName: string; sellerAddress: string;
  buyerName: string; buyerAddress: string;
  commodity: string; specification: string;
  // Degum specification, one sub-row each.
  specFfa: string; specMoisture: string; specSediment: string;
  port: string; payment: string; shipment: string; lifting: string;
  quantity: string; tolerance: string; quantityWords: string;
  price: string; priceWords: string;
  // Degum shipment details — printed only when filled.
  tank: string; terminal: string;
  duty: string; paymentDue: string;
  otherTerms: string; // deal-specific clauses, one per line; the standard terms are on page 2
  brokerage: string;
}

const BRAND = '#2a4074'; // the app's primary navy (hsl 222 47% 31%)
const BRAND_TINT = '#f1f4fa';
const GOLD = '#e2a900'; // the logo's oil-drop gold
// A4, with a 6mm margin all round in the preview, the print and the PDF.
const PAGE_MARGIN_MM = 6;
const PAGE_W = '210mm';
const CONTENT_W = `${210 - 2 * PAGE_MARGIN_MM}mm`;
// Printable height of a sheet, 1mm short so rounding never spills onto a blank page.
const CONTENT_H = `${297 - 2 * PAGE_MARGIN_MM - 1}mm`;
const INK = '#1a1f2b';
const MUTED = '#5b6475';
// Ojas + Rajendra Kumar Arun Kumar letterhead (apps/web/public). The print
// iframe's srcdoc inherits the app's base URL, so the relative path resolves there too.
const LOGO_URL = '/brand/contract-note-logo.png';
// Letterhead firm + contact line — fixed for the notes, independent of Settings › Company.
const FIRM_NAME = 'Rajendra Kumar Arun Kumar Brokerage House (OJAS)';
const LETTERHEAD = {
  address: 'Dal Bazar, Lashkar, Gwalior - 474009',
  email: 'work.ojasoilstradelink@gmail.com',
  phone: '07514076634',
  mobile: '9827024412, 9425781805',
};

// Page 2 of every note: the General Terms & Conditions.
const GENERAL_TC_INTRO = 'This contract is subject to the applicable General Terms and Conditions for Oils & Fats and the by-laws of the Indian Vegetable Oil Processors Association (IVPA), Mumbai, where applicable and legally enforceable, and the provisions of the Indian Contract Act, 1872, as amended from time to time.';
const GENERAL_TC: [string, string][] = [
  ['Broker’s Capacity', `${FIRM_NAME} (“Broker”) acts solely as an intermediary/agent between Buyer and Seller and is not a principal, guarantor or del credere agent. The Broker does not take title, possession or custody of the goods, or assume any risk relating to quality, quantity, payment, delivery, storage or transportation.`],
  ['Buyer and Seller’s Responsibility', 'Buyer and Seller shall be solely responsible for performance of their respective obligations, including quality, quantity, packing, loading, delivery, payment, title, statutory documents, taxes and regulatory compliance. The Broker shall not be liable for either party’s breach, default, delay, loss or failure to perform, except to the extent liability cannot lawfully be excluded.'],
  ['Bargain Confirmation', 'Every bargain confirmed through the Broker and accepted by Buyer and Seller through written communication, including email, WhatsApp or a contract note, shall bind the parties according to the confirmed terms. Any modification must be mutually agreed in writing.'],
  ['Quality and Quantity', 'Unless otherwise agreed in writing, the certificate/report of the mutually accepted surveyor at loading shall be the agreed basis for determining quality and quantity at loading. The Broker has no physical custody or control of the goods and is not responsible for sampling, testing, shortage, contamination or subsequent deterioration.'],
  ['Government Duties and Levies', 'Any increase, decrease, imposition, withdrawal or alteration in customs/import/export duty, cess, surcharge, GST, tax, levy, restriction, quota, licensing requirement or other governmental measure arising after bargain confirmation shall be borne by the party legally liable for it, unless Buyer and Seller expressly agree otherwise in writing. The Broker shall have no liability for such changes.'],
  ['Brokerage and Cancellation', 'Brokerage shall be payable at the rate agreed in the bargain confirmation. If a confirmed bargain is cancelled or repudiated, half of the agreed brokerage shall be payable; if the parties settle or compromise the transaction following such cancellation or default, double brokerage shall be payable, subject to applicable law and the agreed brokerage terms.'],
  ['Indemnity', 'Buyer and Seller shall indemnify and hold harmless the Broker against claims, losses, liabilities, costs and expenses arising from their respective breach, default, negligence, misrepresentation or violation of law, except to the extent caused by the Broker’s own fraud, wilful misconduct or liability that cannot lawfully be excluded.'],
  ['Disputes and Jurisdiction', 'The Broker shall not act as adjudicator of disputes between Buyer and Seller; its bargain records and communications may be relied upon as evidence. The Broker may act as a witness where legally required. This contract shall be governed by Indian law, and courts at Gwalior, Madhya Pradesh, shall have jurisdiction to the extent legally permissible.'],
  ['Force Majeure', 'Neither Buyer nor Seller shall be responsible for a failure or delay to the extent caused by events beyond its reasonable control, subject to applicable law and the agreed contract terms. This shall not automatically extinguish brokerage already earned.'],
];

const DEFAULT_DEGUM_LIFTING =
  '10 days from PHO date or from the date of receipt of tank terminal details, whichever is later.';

// Standard degum specification — pre-filled, editable per note.
const DEFAULT_DEGUM_SPEC = { ffa: '3% max', moisture: '0.5% max', sediment: '0.1% max' };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function esc(s: string): string {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
}

function toDate(v?: string | null): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 20.06.2026 */
function dmy(v?: string | null): string {
  const d = toDate(v);
  if (!d) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
}

/** 27th June 2026 */
function longDate(v?: string | null): string {
  const d = toDate(v);
  if (!d) return '';
  const n = d.getDate();
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** Indian-style number-to-words for a whole number. */
function inWords(value: number): string {
  const n = Math.floor(Math.abs(Number(value) || 0));
  if (n === 0) return 'Zero';
  const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
    'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (x: number): string => (x < 20 ? a[x] : (b[Math.floor(x / 10)] + (x % 10 ? ' ' + a[x % 10] : '')));
  const three = (x: number): string => {
    const h = Math.floor(x / 100), r = x % 100;
    return (h ? a[h] + ' Hundred' + (r ? ' and ' : '') : '') + (r ? two(r) : '');
  };
  let rem = n;
  const parts: string[] = [];
  const crore = Math.floor(rem / 10000000); rem %= 10000000;
  const lakh = Math.floor(rem / 100000); rem %= 100000;
  const thousand = Math.floor(rem / 1000); rem %= 1000;
  if (crore) parts.push(inWords(crore) + ' Crore');
  if (lakh) parts.push(two(lakh) + ' Lakh');
  if (thousand) parts.push(two(thousand) + ' Thousand');
  if (rem) parts.push(three(rem));
  return parts.join(' ').trim();
}

const rs = (v: any, digits = 0) => `Rs. ${formatNumber(Number(v ?? 0), digits)}/-`;

function partyAddress(p: any): string {
  if (!p) return '';
  return [p.address, p.city, p.gstin && `GSTIN: ${p.gstin}`].filter(Boolean).join('\n');
}

function withMs(name: string): string {
  const n = (name ?? '').trim();
  return !n || /^m\/s\b/i.test(n) ? n : `M/s ${n}`;
}

function noteStyle(): string {
  return `
  /* On screen .on is a whole A4 sheet; its 6mm padding is the print/PDF page margin. */
  .on { box-sizing: border-box; width: ${PAGE_W}; min-height: 297mm; margin: 0 auto; padding: ${PAGE_MARGIN_MM}mm; background: #fff; color: ${INK};
        font-family: Arial, Helvetica, sans-serif; font-size: 12.5px; line-height: 1.4;
        display: flex; flex-direction: column; }
  .on * { box-sizing: border-box; }
  /* Signature, closing rule and page number sit at the foot of the sheet. */
  .on-end { margin-top: auto; padding-top: 8px; }
  /* The logo's lettering is white, so it sits on a navy band, edged in the logo's gold. */
  .on-logo { background: ${BRAND}; border-bottom: 3px solid ${GOLD}; border-radius: 4px 4px 0 0;
             padding: 8px 16px; text-align: center; line-height: 0; }
  .on-logo img { display: inline-block; height: 78px; width: auto; }
  .on-firm { background: ${BRAND_TINT}; border-radius: 0 0 4px 4px; padding: 5px 10px; text-align: center;
             font-size: 10.5px; color: ${MUTED}; letter-spacing: 0.2px; }
  .on-firm .sep { color: ${GOLD}; padding: 0 6px; }
  .on-titlebar { display: flex; align-items: flex-end; margin: 10px 0 6px; padding-bottom: 5px; border-bottom: 1.5px solid ${BRAND}; }
  .on-titlebar .meta { width: 34%; }
  .on-titlebar .meta.r { text-align: right; }
  .on-titlebar .lbl { display: block; font-size: 9.5px; font-weight: 700; letter-spacing: 1px; text-transform: uppercase; color: ${MUTED}; }
  .on-titlebar .val { font-size: 13.5px; font-weight: 700; color: ${INK}; }
  .on-titlebar .lbl.manual { margin-top: 3px; }
  .on-titlebar .title { flex: 1; text-align: center; color: ${BRAND}; font-size: 19px; font-weight: 700;
                        letter-spacing: 4px; text-transform: uppercase; }
  .on-intro { font-size: 11.5px; font-style: italic; color: ${MUTED}; margin: 0 0 6px; }
  table.on-kv { width: 100%; border-collapse: collapse; border: 1px solid ${BRAND}; }
  table.on-kv td { border: 1px solid ${BRAND}; padding: 4px 9px; vertical-align: top; font-size: 12.5px; }
  table.on-kv td.k { width: 165px; background: ${BRAND_TINT}; color: ${BRAND};
                     font-size: 10px; font-weight: 700; letter-spacing: 0.8px; text-transform: uppercase; padding-top: 6px; }
  table.on-kv td.v { font-weight: 600; }
  .on-kv .party { font-weight: 400; color: ${MUTED}; }
  .on-kv .party.name { font-weight: 700; color: ${INK}; font-size: 13px; }
  .on-kv .nominee { font-weight: 400; font-style: italic; font-size: 10.5px; color: ${MUTED}; margin-top: 2px; }
  .on-kv .words { font-weight: 400; color: ${MUTED}; }
  table.on-terms { width: 100%; border-collapse: collapse; }
  table.on-terms td { border: none; padding: 0 2px 4px; vertical-align: top; font-size: 12px; font-weight: 400; line-height: 1.45;
                      background: none; color: ${INK}; text-align: justify; }
  table.on-terms tr:last-child td { padding-bottom: 0; }
  table.on-terms td.num { width: 20px; text-align: left; font-weight: 700; color: ${BRAND}; }
  table.on-spec { border-collapse: collapse; }
  table.on-spec td { border: none; padding: 0 0 1px; font-size: 12.5px; font-weight: 600; background: none; }
  table.on-spec td.sk { width: 170px; padding-right: 10px; font-weight: 400; color: ${MUTED}; }
  .on-foot { margin-top: 8px; font-size: 11.5px; font-style: italic; color: ${MUTED}; text-align: left; }
  /* Page 2: the standing terms. Starts on a new sheet in the print and the PDF. */
  .on-p2 { break-before: page; page-break-before: always; }
  .on-top { border-top: 3px solid ${BRAND}; }
  .on-top div { border-top: 1.5px solid ${GOLD}; margin-top: 2px; }
  .on-titlebar .title.sm { font-size: 16px; letter-spacing: 2.5px; }
  .on-tc-h { margin: 12px 0 6px; padding-bottom: 3px; border-bottom: 1px solid ${BRAND};
             color: ${BRAND}; font-size: 12.5px; font-weight: 700; letter-spacing: 1.5px; text-transform: uppercase; }
  .on-tc-lead { margin: 0 0 6px; font-size: 12px; line-height: 1.45; text-align: justify; }
  .on-p2 table.on-terms td { padding-bottom: 6px; }
  table.on-terms td b { font-weight: 700; color: ${BRAND}; }
  .on-pageno { margin-top: 10px; font-size: 9.5px; letter-spacing: 1px; text-transform: uppercase; color: ${MUTED}; text-align: right; }
  .on-sign { display: flex; justify-content: flex-end; margin-top: 8px; }
  .on-sign .box { text-align: center; min-width: 220px; }
  .on-sign .for { color: ${BRAND}; font-size: 12.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; }
  .on-sign .space { height: 40px; }
  .on-sign .line { border-top: 1px solid ${INK}; padding-top: 3px; font-size: 10px; letter-spacing: 1px; text-transform: uppercase; color: ${MUTED}; }
  .on-bottom { margin-top: 10px; border-top: 3px solid ${BRAND}; }
  .on-bottom div { border-top: 1.5px solid ${GOLD}; margin-top: 2px; }
  @page { size: A4; margin: ${PAGE_MARGIN_MM}mm; }
  @media print {
    body { margin: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .on { width: auto; min-height: ${CONTENT_H}; padding: 0; }
  }
  `;
}

function partyBlock(name: string, address: string): string {
  const addr = String(address ?? '')
    .split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => `<div class="party">${esc(l)}</div>`).join('');
  return `<div class="party name">${esc(name || '—')}</div>${addr}<div class="nominee">&amp;/or their nominee</div>`;
}

function termsTable(rows: string[]): string {
  return `<table class="on-terms">${rows.map((t, i) => `<tr><td class="num">${i + 1}</td><td>${t}</td></tr>`).join('')}</table>`;
}

function titleBar(d: NoteData, title: string, cls = ''): string {
  return `
    <div class="on-titlebar">
      <div class="meta">
        <span class="lbl">Contract Note No.</span><span class="val">${esc(d.noteNo || '—')}</span>
        ${d.manualNoteNo.trim() ? `<span class="lbl manual">Contract No.</span><span class="val">${esc(d.manualNoteNo.trim())}</span>` : ''}
      </div>
      <div class="title ${cls}">${title}</div>
      <div class="meta r"><span class="lbl">Dated</span><span class="val">${esc(d.date || '—')}</span></div>
    </div>`;
}

function notePage1(d: NoteData, variant: ContractNoteVariant): string {
  const kv = (k: string, v: string) => `<tr><td class="k">${esc(k)}</td><td class="v">${v}</td></tr>`;
  // Optional rows (degum shipment details) are left out of the print when blank.
  const opt = (k: string, v: string) => (v.trim() ? kv(k, esc(v)) : '');

  const qtyLine = [
    [d.quantity && `${esc(d.quantity)} MTs`, esc(d.tolerance)].filter(Boolean).join(' '),
    d.quantityWords ? `<span class="words">(${esc(d.quantityWords)})</span>` : '',
  ].filter(Boolean).join(' ');
  const priceLine = [
    esc(d.price),
    d.priceWords ? `<span class="words">(${esc(d.priceWords)})</span>` : '',
  ].filter(Boolean).join(' ');

  const terms = d.otherTerms.split('\n').map((t) => t.trim()).filter(Boolean);
  const termsHtml = terms.length ? termsTable(terms.map(esc)) : 'As per the Terms &amp; Conditions on page 2.';

  const spec = variant === 'degum'
    ? `<table class="on-spec">${[
        ['FFA', d.specFfa],
        ['Moisture &amp; Impurities', d.specMoisture],
        ['Sediment', d.specSediment],
      ].map(([k, v]) => `<tr><td class="sk">${k}</td><td>${esc(v.trim() || '—')}</td></tr>`).join('')}</table>`
    : esc(d.specification || '—');

  const firmLine = [
    d.firmAddress && `Address: ${d.firmAddress}`,
    d.firmEmail && `Email: ${d.firmEmail}`,
    d.firmPhone && `Phone: ${d.firmPhone}`,
    d.firmMobile && `Mobile: ${d.firmMobile}`,
  ].filter(Boolean).map(esc).join('<span class="sep">•</span>');

  const tankTerminal = [d.tank, d.terminal].map((s) => s.trim()).filter(Boolean).join(' / ');
  const firm = d.firmName || 'Ojas Trading';

  return `
  <div class="on">
    <div class="on-logo"><img src="${LOGO_URL}" alt="${esc(firm)}"></div>
    ${firmLine ? `<div class="on-firm">${firmLine}</div>` : ''}
    ${titleBar(d, 'Contract Note')}
    <div class="on-intro">Under your instruction and order, we confirm having concluded on account of the parties
      mentioned below the following transaction on the following terms &amp; conditions:</div>
    <table class="on-kv">
      ${kv('Sellers', partyBlock(d.sellerName, d.sellerAddress))}
      ${kv('Buyers', partyBlock(d.buyerName, d.buyerAddress))}
      ${kv('Commodity', esc(d.commodity || '—'))}
      ${kv('Specification', spec)}
      ${kv('Port', esc(d.port || '—'))}
      ${kv('Payment', esc(d.payment || '—'))}
      ${kv('Shipment', esc(d.shipment || '—'))}
      ${variant === 'degum' ? opt('Tank / Terminal', tankTerminal) : ''}
      ${kv('Lifting', esc(d.lifting || '—'))}
      ${kv('Quantity', qtyLine || '—')}
      ${kv(variant === 'degum' ? 'Price (Rs.)' : 'Rate (Rs.)', priceLine || '—')}
      ${variant === 'degum' ? [
        opt('Duty', d.duty),
        opt('Payment Due', d.paymentDue),
      ].join('') : ''}
      ${kv('Other Terms', termsHtml)}
      ${opt('Brokerage', d.brokerage)}
    </table>
    <div class="on-foot">This contract is subject to the Terms &amp; Conditions on page 2, which form part of it.</div>
    <div class="on-end">
      <div class="on-sign">
        <div class="box">
          <div class="for">For ${esc(firm)}</div>
          <div class="space"></div>
          <div class="line">Authorised Signatory</div>
        </div>
      </div>
      <div class="on-bottom"><div></div></div>
      <div class="on-pageno">Page 1 of 2</div>
    </div>
  </div>`;
}

function notePage2(d: NoteData): string {
  return `
  <div class="on on-p2">
    <div class="on-top"><div></div></div>
    ${titleBar(d, 'Terms &amp; Conditions', 'sm')}
    <div class="on-tc-h">General Terms &amp; Conditions</div>
    <p class="on-tc-lead">${esc(GENERAL_TC_INTRO)}</p>
    ${termsTable(GENERAL_TC.map(([k, v]) => `<b>${esc(k)}:</b> ${esc(v)}`))}
    <div class="on-end">
      <div class="on-bottom"><div></div></div>
      <div class="on-pageno">Page 2 of 2</div>
    </div>
  </div>`;
}

/** Both pages, for the print and the PDF. */
function noteBody(d: NoteData, variant: ContractNoteVariant): string {
  return notePage1(d, variant) + notePage2(d);
}

function printNote(d: NoteData, variant: ContractNoteVariant) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(d.noteNo || 'contract-note')}</title><style>${noteStyle()}</style></head><body>${noteBody(d, variant)}</body></html>`;
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  iframe.srcdoc = html;
  iframe.onload = () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      setTimeout(() => iframe.remove(), 1500);
    }
  };
  document.body.appendChild(iframe);
}

/** The note as an A4 PDF — same template as the preview and the print. */
async function notePdf(d: NoteData, variant: ContractNoteVariant): Promise<Blob> {
  const html2pdf = (await import('html2pdf.js')).default; // browser-only; keep it out of SSR
  const html = `<div><style>${noteStyle()} .on { width: ${CONTENT_W}; min-height: ${CONTENT_H}; padding: 0; }</style>${noteBody(d, variant)}</div>`;
  // Tailwind's preflight `img { display: block }` skews html2canvas's font-baseline
  // probe (an <img> in the live document), drawing all text too low so it clips into
  // the table borders. Undo it just for the capture.
  const fix = document.createElement('style');
  fix.textContent = 'img { display: inline !important; }';
  document.head.appendChild(fix);
  try {
    return await html2pdf()
      .set({
        margin: PAGE_MARGIN_MM,
        image: { type: 'jpeg', quality: 0.95 },
        html2canvas: { scale: 2, backgroundColor: '#ffffff' },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
        // Page 2 (.on-p2) starts a new sheet via html2pdf's default 'css' pagebreak mode.
      })
      .from(html)
      .outputPdf('blob');
  } finally {
    fix.remove();
  }
}

/** Textareas grow with their content instead of scrolling inside the form. */
function autoGrow(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = 'auto';
  // border-box: the height has to include the borders on top of the content.
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
}

/**
 * The note as a real A4 sheet (210mm wide), scaled down to fit its column.
 * Side by side (lg+) it also fits the height, so the whole page is always in
 * view and the preview never needs its own scrollbar; stacked on small screens
 * it fits the width and scrolls with the form.
 */
function NotePreview({ html }: { html: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ scale: 1, w: 0, h: 0 });

  useLayoutEffect(() => {
    const box = boxRef.current;
    const page = pageRef.current;
    if (!box || !page) return;
    const measure = () => {
      const w = page.offsetWidth; // untransformed size
      const h = page.offsetHeight;
      if (!w || !h) return;
      const sideBySide = window.matchMedia('(min-width: 1024px)').matches;
      const scale = Math.min(1, box.clientWidth / w, sideBySide ? box.clientHeight / h : Infinity);
      setFit({ scale, w, h });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    ro.observe(page);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={boxRef} className="flex h-full w-full justify-center">
      <div className="shrink-0" style={{ width: fit.w * fit.scale, height: fit.h * fit.scale }}>
        <div
          ref={pageRef}
          className="bg-white shadow-sm ring-1 ring-border"
          style={{ width: PAGE_W, transform: `scale(${fit.scale})`, transformOrigin: 'top left' }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </div>
  );
}

function buildNote(deal: any, variant: ContractNoteVariant): NoteData {
  const d = deal ?? {};
  const g = d.degumDetail ?? {};
  const degum = variant === 'degum';

  const qty = d.quantity != null ? Number(d.quantity) : null;
  const rate = d.rate != null ? Number(d.rate) : null;
  const deposit = d.deposit != null ? Number(d.deposit) : 0;
  const due = longDate(d.dueDate);

  // Payment: the deal's condition; its due date goes on the deposit clause when
  // there is a deposit (as in the sample), else on the payment line itself.
  const payment = [d.paymentCondition, !deposit && due && `due by ${due}`].filter(Boolean).join(', ');

  // Only deal-specific clauses here; the standing terms print on page 2.
  const terms: string[] = [];
  if (deposit > 0) terms.push(`Deposit of ${rs(deposit)} will be applicable${due ? ` and is due by ${due}` : ''}.`);

  const brokerage = [
    Number(d.buyerBrokerage) > 0 && `Buyer ${rs(d.buyerBrokerage)} PMT`,
    Number(d.sellerBrokerage) > 0 && `Seller ${rs(d.sellerBrokerage)} PMT`,
  ].filter(Boolean).join(' · ');

  const paymentDue = g.paymentDueDate
    ? `${dmy(g.paymentDueDate)}${g.paymentDueDays ? ` (${g.paymentDueDays} days from clearance)` : ''}`
    : g.paymentDueDays ? `${g.paymentDueDays} days from clearance` : '';

  return {
    firmName: FIRM_NAME,
    firmAddress: LETTERHEAD.address,
    firmEmail: LETTERHEAD.email,
    firmPhone: LETTERHEAD.phone,
    firmMobile: LETTERHEAD.mobile,
    noteNo: d.dealNo ?? '',
    manualNoteNo: d.manualNoteNo ?? '',
    date: dmy(d.date),
    sellerName: withMs(d.sellerParty?.name ?? ''),
    sellerAddress: partyAddress(d.sellerParty),
    buyerName: withMs(d.buyerParty?.name ?? ''),
    buyerAddress: partyAddress(d.buyerParty),
    commodity: d.product?.name ?? d.product?.code ?? '',
    specification: '',
    specFfa: degum ? DEFAULT_DEGUM_SPEC.ffa : '',
    specMoisture: degum ? DEFAULT_DEGUM_SPEC.moisture : '',
    specSediment: degum ? DEFAULT_DEGUM_SPEC.sediment : '',
    port: d.port ?? '',
    payment,
    shipment: d.shipmentMonth ? `${d.shipmentMonth} Shipment` : '',
    lifting: d.liftingDate ? `On or before ${longDate(d.liftingDate)}` : degum ? DEFAULT_DEGUM_LIFTING : '',
    quantity: qty != null ? formatNumber(qty, 3) : '',
    tolerance: degum ? '±2% at seller’s option' : '',
    quantityWords: qty != null && Number.isInteger(qty) ? `${inWords(qty)} MTs` : '',
    price: rate != null ? `Rs. ${formatNumber(rate, 2)} per MT${degum ? ' + Duty / IGST' : ''}` : '',
    priceWords: rate != null && Number.isInteger(rate) ? `Rupees ${inWords(rate)} only` : '',
    tank: g.tank ?? '',
    terminal: g.terminal ?? '',
    duty: g.duty != null ? `Rs. ${formatNumber(Number(g.duty), 2)} per MT` : '',
    paymentDue,
    otherTerms: terms.join('\n'),
    brokerage: brokerage ? `${brokerage} (plus applicable GST)` : '',
  };
}

export function ContractNoteModal({
  open,
  onClose,
  deal,
  variant = 'direct',
}: {
  open: boolean;
  onClose: () => void;
  deal: any | null;
  variant?: ContractNoteVariant;
}) {
  const initial = useMemo(() => buildNote(deal, variant), [deal, variant]);
  const [data, setData] = useState<NoteData>(initial);
  useEffect(() => setData(initial), [initial]);
  const [page, setPage] = useState(0); // previewed page
  // Brokerage is optional: the row prints only when ticked (off by default).
  const [includeBrokerage, setIncludeBrokerage] = useState(false);
  useEffect(() => {
    setPage(0);
    setIncludeBrokerage(false);
  }, [deal]);
  // What the preview, print, PDF and email use.
  const note = useMemo(() => (includeBrokerage ? data : { ...data, brokerage: '' }), [data, includeBrokerage]);

  // Email: buyer + seller pre-filled from master data, all editable.
  const canEmail = useAuth((s) => s.can('deal:email'));
  const sellerEmail = String(deal?.sellerParty?.email ?? '').trim().toLowerCase();
  const buyerEmail = String(deal?.buyerParty?.email ?? '').trim().toLowerCase();
  const [emailOpen, setEmailOpen] = useState(false);
  const [to, setTo] = useState<string[]>([]);
  const [cc, setCc] = useState<string[]>([]);
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  // Off for a plain update mail (e.g. vessel / chain arrival) without re-sending the note.
  const [attachPdf, setAttachPdf] = useState(true);
  // Optional follow-up: reminders queued in this thread until they reply (reviewed before sending).
  const canRemind = useAuth((s) => s.can('mail:send'));
  const [remind, setRemind] = useState(false);
  const [remindDays, setRemindDays] = useState('2');

  const send = useMutation({
    mutationFn: async () => {
      const fd = new FormData();
      if (attachPdf) fd.append('file', await notePdf(note, variant), `Contract-Note-${deal.dealNo}.pdf`);
      fd.append('attachPdf', String(attachPdf));
      fd.append('to', to.join(','));
      if (cc.length) fd.append('cc', cc.join(','));
      if (subject.trim()) fd.append('subject', subject.trim());
      if (message.trim()) fd.append('message', message.trim());
      // Explicit multipart so axios doesn't JSON-encode the FormData (the instance defaults to JSON).
      const res = await api.post(`/deals/${deal.id}/contract-note/email`, fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      const out = (res.data?.data ?? res.data) as { to: string[]; cc: string[]; attached: boolean; emailLogId?: string };
      let followUp: { ok: boolean; message?: string } | null = null;
      if (remind && out.emailLogId) {
        // The email is already out: a failed follow-up is reported, not thrown.
        followUp = await api.post('/reminders/follow-up', { emailLogId: out.emailLogId, intervalDays: Number(remindDays) || 2 })
          .then(() => ({ ok: true }))
          .catch((e) => ({ ok: false, message: e?.response?.data?.message ?? 'Follow-up reminder could not be set.' }));
      }
      return { ...out, followUp };
    },
  });

  useEffect(() => {
    setEmailOpen(false);
    setTo([...new Set([sellerEmail, buyerEmail].filter(Boolean))]);
    setCc([]);
    setSubject(deal ? `Contract Note ${deal.dealNo}${deal.product?.name ? ` – ${deal.product.name}` : ''}` : '');
    setMessage('');
    setAttachPdf(true);
    setRemind(false);
    setRemindDays('2');
    send.reset();
  }, [deal, sellerEmail, buyerEmail]); // eslint-disable-line react-hooks/exhaustive-deps

  // The email section sits at the end of the form; bring it into view when opened.
  const emailRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (emailOpen) emailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [emailOpen]);

  if (!open || !deal) return null;
  const degum = variant === 'degum';
  const sendError = (send.error as any)?.response?.data?.message ?? (send.error as any)?.message;

  // NB: plain functions (not nested components) so inputs keep focus while typing.
  const field = (label: string, k: keyof NoteData, placeholder?: string) => (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Input value={data[k]} placeholder={placeholder} onChange={(e) => setData((s) => ({ ...s, [k]: e.target.value }))} />
    </div>
  );
  const area = (label: string, k: keyof NoteData, rows = 3, placeholder?: string) => (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Textarea
        ref={(el) => autoGrow(el)}
        rows={rows}
        className="resize-none overflow-hidden"
        value={data[k]}
        placeholder={placeholder}
        onChange={(e) => setData((s) => ({ ...s, [k]: e.target.value }))}
      />
    </div>
  );
  const section = (title: string, children: ReactNode, dashed = false) => (
    <div className={`rounded-md border ${dashed ? 'border-dashed' : ''} border-border p-3`}>
      <p className="mb-2 text-xs font-semibold uppercase text-muted-foreground">{title}</p>
      {children}
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} aria-hidden />
      <div className="relative z-10 flex h-[92vh] w-full max-w-7xl flex-col overflow-hidden rounded-lg border border-border bg-background shadow-xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <FileText className="size-4" /> {degum ? 'Degum ' : ''}Contract Note · {deal.dealNo}
          </h2>
          <Button variant="ghost" size="icon" onClick={onClose}><X className="size-4" /></Button>
        </div>

        {/* One scroll area: the form on the left (stacked above the preview on small
            screens); on lg+ only the form scrolls and the preview fits its column. */}
        <div className="min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:overflow-hidden">
          {/* Editable fields + email */}
          <div className="space-y-4 p-5 lg:min-h-0 lg:overflow-y-auto lg:border-r lg:border-border">
            <p className="text-xs text-muted-foreground">
              Pre-filled from the deal{degum ? ' and its shipment details' : ''}. Add the specification and adjust
              anything below, then download.
            </p>

            <div className="grid grid-cols-2 gap-3">
              {field('Contract Note No.', 'noteNo')}
              {field('Contract No.', 'manualNoteNo', 'Optional — printed below the Contract Note No.')}
              {field('Date', 'date', 'dd.mm.yyyy')}
            </div>

            {section('Sellers', <>
              {field('Name', 'sellerName')}
              <div className="mt-3">{area('Address', 'sellerAddress', 2, 'One line per row')}</div>
            </>)}

            {section('Buyers', <>
              {field('Name', 'buyerName')}
              <div className="mt-3">{area('Address', 'buyerAddress', 2, 'One line per row')}</div>
            </>)}

            {field('Commodity', 'commodity')}

            {degum ? section('Specification', (
              <div className="grid grid-cols-1 gap-3">
                {field('FFA', 'specFfa', `e.g. ${DEFAULT_DEGUM_SPEC.ffa}`)}
                {field('Moisture & Impurities', 'specMoisture', `e.g. ${DEFAULT_DEGUM_SPEC.moisture}`)}
                {field('Sediment', 'specSediment', `e.g. ${DEFAULT_DEGUM_SPEC.sediment}`)}
              </div>
            )) : field('Specification', 'specification', 'e.g. FFA below 1%, acceptable with a single rebate 1-2%')}

            <div className="grid grid-cols-2 gap-3">
              {field('Port', 'port', 'e.g. Ex Tank Kandla')}
              {field('Payment', 'payment', 'e.g. Advance Payment')}
              {field('Shipment', 'shipment', 'e.g. August 2026 Shipment')}
            </div>

            <div className="space-y-2">
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={includeBrokerage}
                  onChange={(e) => setIncludeBrokerage(e.target.checked)}
                />
                Add brokerage to the note
              </label>
              {includeBrokerage && (
                <Input
                  value={data.brokerage}
                  placeholder="e.g. Buyer Rs. 50/- PMT · Seller Rs. 50/- PMT (plus applicable GST)"
                  onChange={(e) => setData((s) => ({ ...s, brokerage: e.target.value }))}
                />
              )}
            </div>

            {area('Lifting', 'lifting', 2)}

            {section('Quantity & Price', <>
              <div className="grid grid-cols-2 gap-3">
                {field('Quantity (MT)', 'quantity')}
                {field('Tolerance', 'tolerance', 'e.g. ±2% at seller’s option')}
              </div>
              <div className="mt-3 grid grid-cols-1 gap-3">
                {field('Quantity in words', 'quantityWords')}
                {field(degum ? 'Price' : 'Rate', 'price')}
                {field('Price in words', 'priceWords')}
              </div>
            </>)}

            {degum && section('Shipment details (printed when filled)', (
              <div className="grid grid-cols-2 gap-3">
                {field('Tank', 'tank')}
                {field('Terminal', 'terminal')}
                {field('Duty', 'duty')}
                {field('Payment Due', 'paymentDue')}
              </div>
            ), true)}

            {area('Other Terms — deal-specific, one clause per line', 'otherTerms', 2,
              'The standard Terms & Conditions print on page 2')}

            {emailOpen && (
              <div ref={emailRef} className="scroll-mt-5 space-y-3 rounded-md border border-primary/40 bg-muted/30 p-3">
                <p className="flex items-center gap-2 text-xs font-semibold uppercase text-muted-foreground">
                  <Mail className="size-4" /> {attachPdf ? 'Email the contract note (PDF attached)' : 'Email an update (no PDF)'}
                </p>
                {(!sellerEmail || !buyerEmail) && (
                  <p className="text-xs text-amber-700 dark:text-amber-400">
                    {!sellerEmail && !buyerEmail ? 'Seller and Buyer have' : !sellerEmail ? 'Seller has' : 'Buyer has'} no
                    email in master data. Add the address below, or save it under{' '}
                    <Link href="/master/parties" className="underline">Master › Parties</Link>.
                  </p>
                )}
                <EmailList label="To" value={to} onChange={setTo} />
                <EmailList label="CC" value={cc} onChange={setCc} />
                <div className="space-y-1">
                  <Label className="text-xs">Subject</Label>
                  <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Message (optional, replaces the standard greeting)</Label>
                  <Textarea
                    ref={(el) => autoGrow(el)}
                    rows={3}
                    className="resize-none overflow-hidden"
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                  />
                </div>
                <label className="flex cursor-pointer items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 accent-primary"
                    checked={attachPdf}
                    onChange={(e) => setAttachPdf(e.target.checked)}
                  />
                  <span>
                    Attach contract note (PDF)
                    <span className="block text-xs text-muted-foreground">
                      Untick to send just the details in the email body — e.g. a vessel or chain arrival update.
                    </span>
                  </span>
                </label>
                {canRemind && (
                  <label className="flex cursor-pointer items-start gap-2 text-sm">
                    <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={remind} onChange={(e) => setRemind(e.target.checked)} />
                    <span>
                      Remind if no reply after{' '}
                      <input
                        type="number" min={1} max={60} value={remindDays}
                        onChange={(e) => setRemindDays(e.target.value)}
                        className="w-12 rounded border border-input bg-background px-1 text-center text-sm"
                      />{' '}days
                      <span className="block text-xs text-muted-foreground">
                        A reply-in-thread reminder waits under Reminders for you to review and send.
                      </span>
                    </span>
                  </label>
                )}
                {send.isSuccess && (
                  <p className="text-sm text-green-700 dark:text-green-400">
                    Sent {send.data.attached ? 'with' : 'without'} the PDF to {[...send.data.to, ...send.data.cc].join(', ')}.
                    {send.data.followUp?.ok && ` Follow-up reminder set for ${remindDays} day(s) from now.`}
                  </p>
                )}
                {send.data?.followUp && !send.data.followUp.ok && (
                  <p className="text-sm text-amber-700">{String(send.data.followUp.message)}</p>
                )}
                {send.isError && <p className="text-sm text-destructive">{sendError ?? 'Email could not be sent.'}</p>}
              </div>
            )}
          </div>

          {/* Live preview — one whole page at a time, scaled to fit */}
          <div className="flex flex-col gap-3 border-t border-border bg-muted/40 p-5 lg:min-h-0 lg:border-t-0">
            <div className="flex justify-center">
              <div className="inline-flex rounded-md border border-border bg-background p-0.5 text-xs">
                {(['Page 1 · Note', 'Page 2 · Terms'] as const).map((label, i) => (
                  <button
                    key={label}
                    type="button"
                    className={`rounded px-3 py-1 ${page === i ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                    onClick={() => setPage(i)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="min-h-0 flex-1">
              <NotePreview html={`<style>${noteStyle()}</style>${page === 0 ? notePage1(note, variant) : notePage2(note)}`} />
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-border px-5 py-3">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          {canEmail && !emailOpen && (
            <Button variant="outline" onClick={() => setEmailOpen(true)}>
              <Mail className="size-4" /> Send by email
            </Button>
          )}
          {canEmail && emailOpen && (
            <Button variant="outline" disabled={!to.length || send.isPending} onClick={() => send.mutate()}>
              {send.isPending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
              {send.isPending ? 'Sending…' : send.isSuccess ? 'Send again' : 'Send'}
            </Button>
          )}
          <Button onClick={() => printNote(note, variant)}>
            <Download className="size-4" /> Download / Print
          </Button>
        </div>
      </div>
    </div>
  );
}
