// Settlements — shared types, labels and the printable chain statement.
import { formatDate } from './format';

export interface PartyRef { id: string; name: string }

export interface Allocation {
  id: string;
  kind: 'PAYMENT' | 'DEPOSIT_APPLIED' | 'OFFSET' | 'ADJUSTED_IN_GOODS_PAYMENT';
  amount: string;
  date: string;
  reference: string | null;
  mode: string | null;
  counterEntryId: string | null;
  notes: string | null;
  voidedAt: string | null;
  voidReason: string | null;
}

export interface Entry {
  id: string;
  entryNo: string;
  kind: 'DEPOSIT' | 'DEPOSIT_REFUND' | 'PRICE_DIFFERENCE' | 'MISC';
  status: 'PENDING' | 'PARTIAL' | 'SETTLED' | 'DISPUTED' | 'CANCELLED';
  amount: string;
  quantity: string | null;
  rateDiff: string | null;
  description: string | null;
  dueDate: string | null;
  disputed: boolean;
  cancelReason: string | null;
  cancelledAt: string | null;
  documentRef: string | null;
  notes: string | null;
  createdAt: string;
  dealId: string | null;
  chainId: string | null;
  debtorPartyId: string;
  creditorPartyId: string;
  debtorParty: PartyRef;
  creditorParty: PartyRef;
  deal: { id: string; dealNo: string } | null;
  chain: { id: string; chainNo: string } | null;
  dependsOn: { id: string; entryNo: string; status: string } | null;
  sourceEntry: { id: string; entryNo: string } | null;
  allocations: Allocation[];
  counterAllocations: (Allocation & { entry: { id: string; entryNo: string } })[];
  settled: number;
  outstanding: number;
  awaiting: boolean;
  deposit: { paid: number; applied: number; adjusted: number; refunded: number; held: number } | null;
}

export interface PartyPosition {
  partyId: string;
  partyName: string;
  totalReceivable: number;
  totalPayable: number;
  depositsPaid: number;
  depositsReceived: number;
  depositsHeld: number;
  depositsWithOthers: number;
  refundsDue: number;
  refundsReceivable: number;
  priceDifference: number;
  paymentsMade: number;
  paymentsReceived: number;
  receivableOutstanding: number;
  payableOutstanding: number;
  netOutstanding: number;
  openEntries?: number;
}

export interface ChainDeal {
  id: string;
  dealNo: string;
  date: string;
  rate: string;
  quantity: string;
  deposit: string | null;
  dueDate: string | null;
  buyerPartyId: string;
  sellerPartyId: string;
  buyerParty: PartyRef;
  sellerParty: PartyRef;
  product: { id: string; code: string; name: string } | null;
}

export interface Revision {
  id: string;
  revisionNo: number;
  effectiveDate: string;
  reason: string;
  reasonNote: string | null;
  removedPartyIds: string[];
  createdAt: string;
  legs: { id: string; position: number; quantity: string; rate: string; sellerParty: PartyRef; buyerParty: PartyRef }[];
}

export interface Chain {
  id: string;
  chainNo: string;
  status: 'OPEN' | 'REVISED' | 'SETTLED';
  notes: string | null;
  createdAt: string;
  product: { id: string; code: string; name: string } | null;
  links: { id: string; position: number; deal: ChainDeal }[];
  revisions: Revision[];
  entries: Entry[];
  originalChain: PartyRef[];
  intermediaries: PartyRef[];
  parties: PartyPosition[];
  warnings?: string[];
}

export const KIND_LABEL: Record<Entry['kind'], string> = {
  DEPOSIT: 'Deposit',
  DEPOSIT_REFUND: 'Deposit refund',
  PRICE_DIFFERENCE: 'Price difference',
  MISC: 'Miscellaneous',
};

export const STATUS_COLOR: Record<string, string> = {
  PENDING: '#b45309',
  PARTIAL: '#2563eb',
  SETTLED: '#15803d',
  DISPUTED: '#b91c1c',
  CANCELLED: '#6b7280',
  OPEN: '#2563eb',
  REVISED: '#b45309',
};
export const STATUS_LABEL: Record<string, string> = {
  PENDING: 'Pending', PARTIAL: 'Part paid', SETTLED: 'Settled', DISPUTED: 'Disputed', CANCELLED: 'Cancelled',
  OPEN: 'Open', REVISED: 'Billing changed',
};

/** A deposit that is fully paid is "Paid" (its money may still be held), not "Settled". */
export const entryStatusLabel = (e: Pick<Entry, 'kind' | 'status'>) =>
  e.kind === 'DEPOSIT' && e.status === 'SETTLED' ? 'Paid' : e.kind === 'DEPOSIT' && e.status === 'PARTIAL' ? 'Part paid' : STATUS_LABEL[e.status];

export const REASON_LABEL: Record<string, string> = {
  DIRECT_BILLING: 'Direct billing between first seller and final buyer',
  BILLING_CHANGED: 'Billing arrangement changed',
  CONTRACT_AMENDED: 'Contract amended',
  CANCELLED: 'Contract cancelled',
  OTHER: 'Other',
};

export const ALLOCATION_LABEL: Record<Allocation['kind'], string> = {
  PAYMENT: 'Payment',
  DEPOSIT_APPLIED: 'Deposit applied',
  OFFSET: 'Offset',
  ADJUSTED_IN_GOODS_PAYMENT: 'Deducted from goods payment',
};

export const num = (v: unknown) => (v == null || v === '' ? 0 : Number(v));

/** ₹ with paisa when there are any — settlement amounts must match to the paisa. */
export function rupees(v: unknown) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(num(v));
}

export const pathText = (path: PartyRef[] | null | undefined) => (path ?? []).map((p) => p.name).join(' → ');

export function apiError(err: unknown, fallback = 'Something went wrong.') {
  const msg = (err as any)?.response?.data?.message;
  return Array.isArray(msg) ? msg.join(' ') : msg ?? fallback;
}

// ── Printable statement ─────────────────────────────────────────────────────

const FIRM_NAME = 'Rajendra Kumar Arun Kumar Brokerage House (OJAS)';
const BRAND = '#2a4074';

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function statementHtml(chain: Chain): string {
  const live = chain.entries.filter((e) => e.status !== 'CANCELLED');
  const contracts = chain.links.map((l) => `<tr>
      <td>${esc(l.deal.dealNo)}</td><td>${esc(formatDate(l.deal.date))}</td>
      <td>${esc(l.deal.sellerParty?.name)}</td><td>${esc(l.deal.buyerParty?.name)}</td>
      <td class="n">${esc(l.deal.quantity)} MT</td><td class="n">${esc(rupees(l.deal.rate))}</td>
      <td class="n">${l.deal.deposit ? esc(rupees(l.deal.deposit)) : '—'}</td></tr>`).join('');
  const revisions = chain.revisions.map((r) => `<p><b>Revision ${r.revisionNo}</b> — effective ${esc(formatDate(r.effectiveDate))}:
      ${esc(REASON_LABEL[r.reason] ?? r.reason)}${r.reasonNote ? ` (${esc(r.reasonNote)})` : ''}<br>
      Billing: ${r.legs.map((l) => `${esc(l.sellerParty.name)} → ${esc(l.buyerParty.name)}, ${esc(l.quantity)} MT @ ${esc(rupees(l.rate))}`).join('; ')}</p>`).join('');
  const entries = live.map((e) => `<tr>
      <td>${esc(e.entryNo)}</td><td>${esc(KIND_LABEL[e.kind])}${e.deal ? ` · ${esc(e.deal.dealNo)}` : ''}${e.description ? `<br><span class="m">${esc(e.description)}</span>` : ''}</td>
      <td>${esc(e.debtorParty.name)}</td><td>${esc(e.creditorParty.name)}</td>
      <td class="n">${esc(rupees(e.amount))}</td><td class="n">${esc(rupees(e.settled))}</td>
      <td class="n"><b>${esc(rupees(e.outstanding))}</b></td>
      <td>${esc(entryStatusLabel(e))}${e.awaiting ? `<br><span class="m">after ${esc(e.dependsOn?.entryNo)}</span>` : ''}${e.kind === 'DEPOSIT' && e.deposit ? `<br><span class="m">held ${esc(rupees(e.deposit.held))}</span>` : ''}</td></tr>`).join('');
  const parties = chain.parties.map((p) => `<tr>
      <td>${esc(p.partyName)}</td>
      <td class="n">${esc(rupees(p.depositsPaid))}</td><td class="n">${esc(rupees(p.depositsReceived))}</td>
      <td class="n">${esc(rupees(p.priceDifference))}</td>
      <td class="n">${esc(rupees(p.paymentsMade))}</td><td class="n">${esc(rupees(p.paymentsReceived))}</td>
      <td class="n">${esc(rupees(p.receivableOutstanding))}</td><td class="n">${esc(rupees(p.payableOutstanding))}</td>
      <td class="n"><b>${esc(rupees(p.netOutstanding))}</b></td></tr>`).join('');
  const billing = chain.revisions.length
    ? chain.revisions[chain.revisions.length - 1].legs.map((l) => `${esc(l.sellerParty.name)} → ${esc(l.buyerParty.name)}`).join(', ')
    : 'Unchanged';
  return `<!doctype html><html><head><meta charset="utf-8"><title>Settlement ${esc(chain.chainNo)}</title><style>
    @page { size: A4; margin: 10mm; }
    body { font: 11px/1.45 Arial, sans-serif; color: #1a1f2b; }
    h1 { font-size: 16px; margin: 0; color: ${BRAND}; } h2 { font-size: 12px; margin: 14px 0 6px; color: ${BRAND}; text-transform: uppercase; letter-spacing: .04em; }
    .head { border-bottom: 2px solid ${BRAND}; padding-bottom: 6px; margin-bottom: 8px; display: flex; justify-content: space-between; align-items: flex-end; }
    table { width: 100%; border-collapse: collapse; } th, td { border: 1px solid #cfd5e1; padding: 3px 5px; vertical-align: top; text-align: left; }
    th { background: #f1f4fa; font-size: 10px; } .n { text-align: right; white-space: nowrap; } .m { color: #5b6475; font-size: 10px; }
    p { margin: 4px 0; } .foot { margin-top: 18px; color: #5b6475; font-size: 10px; }
  </style></head><body>
    <div class="head"><div><h1>Settlement Statement — ${esc(chain.chainNo)}</h1>
      <div>${esc(FIRM_NAME)}</div></div><div class="m">Printed ${esc(formatDate(new Date()))}</div></div>
    <p><b>Material:</b> ${esc(chain.product ? `${chain.product.code} — ${chain.product.name}` : '—')}
      &nbsp; <b>Original chain:</b> ${esc(pathText(chain.originalChain))} &nbsp; <b>Billing now:</b> ${billing}</p>
    <h2>A. Original contracts</h2>
    <table><thead><tr><th>Deal</th><th>Date</th><th>Seller</th><th>Buyer</th><th class="n">Qty</th><th class="n">Rate</th><th class="n">Deposit</th></tr></thead><tbody>${contracts}</tbody></table>
    ${revisions ? `<h2>Billing changes</h2>${revisions}` : ''}
    <h2>B &amp; C. Deposits and obligations</h2>
    <table><thead><tr><th>No.</th><th>What</th><th>Payer</th><th>Receiver</th><th class="n">Amount</th><th class="n">Settled</th><th class="n">Outstanding</th><th>Status</th></tr></thead>
      <tbody>${entries || '<tr><td colspan="8">No entries.</td></tr>'}</tbody></table>
    <h2>Party-wise position</h2>
    <table><thead><tr><th>Party</th><th class="n">Deposits paid</th><th class="n">Deposits received</th><th class="n">Price diff.</th><th class="n">Paid</th><th class="n">Received</th><th class="n">To receive</th><th class="n">To pay</th><th class="n">Net</th></tr></thead><tbody>${parties}</tbody></table>
    <p class="foot">Net: positive = the party is owed money, negative = the party owes money. Original contracts are kept unchanged;
      every amount above is a separate recorded obligation.</p>
  </body></html>`;
}

export function printStatement(chain: Chain) {
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  iframe.srcdoc = statementHtml(chain);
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
