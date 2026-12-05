// ═══════════════════════════════════════════════════════════════════════════
//  Settlement maths — pure functions, no database.
//
//  Billing revision: when intermediaries are removed, each run of contracts
//  they joined collapses into one billing leg (first seller → last buyer),
//  billed at the first seller's rate unless another rate is given.
//
//  Each original contract in a collapsed run is washed out at that rate:
//    difference = (contract rate − billing rate) × contract qty
//    positive → the buyer pays the seller; negative → the seller pays the buyer.
//  Every party then nets back to its own contract price.
//
//  Payment chain: a party pays its difference only after receiving its own
//  from the neighbouring contract, so each difference depends on that one.
// ═══════════════════════════════════════════════════════════════════════════

export const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const sum = (xs: number[]) => r2(xs.reduce((a, b) => a + b, 0));

export interface ContractLink {
  dealId: string;
  dealNo: string;
  sellerPartyId: string;
  buyerPartyId: string;
  rate: number;
  quantity: number;
}

export interface ProposedLeg {
  position: number;
  sellerPartyId: string;
  buyerPartyId: string;
  quantity: number;
  rate: number;
  /** Original contracts this leg replaces (indexes into the chain, inclusive). */
  fromIndex: number;
  toIndex: number;
}

export interface ProposedDifference {
  key: string;
  dealId: string;
  dealNo: string;
  debtorPartyId: string;
  creditorPartyId: string;
  amount: number;
  quantity: number;
  rateDiff: number;
  contractRate: number;
  billingRate: number;
  dependsOnKey: string | null;
}

/** Parties that can be removed: a buyer on one contract who is the seller on the next. */
export function intermediaries(links: ContractLink[]): string[] {
  const out: string[] = [];
  for (let k = 0; k < links.length - 1; k++) {
    if (links[k].buyerPartyId === links[k + 1].sellerPartyId) out.push(links[k].buyerPartyId);
  }
  return out;
}

/** The parties that are not intermediaries, so cannot be removed (first seller, final buyer). Returns the first offender. */
export function invalidRemoval(links: ContractLink[], removed: string[]): string | null {
  const allowed = new Set(intermediaries(links));
  return removed.find((p) => !allowed.has(p)) ?? null;
}

/**
 * Collapse the chain around the removed parties. A contract joins the previous
 * leg when its seller was removed. Rates default to the leg's first seller's rate.
 */
export function billingLegs(
  links: ContractLink[],
  removed: Set<string>,
  rates: (number | null | undefined)[] = [],
): ProposedLeg[] {
  const legs: ProposedLeg[] = [];
  links.forEach((link, k) => {
    const last = legs[legs.length - 1];
    if (last && removed.has(link.sellerPartyId)) {
      last.buyerPartyId = link.buyerPartyId;
      last.toIndex = k;
    } else {
      legs.push({
        position: legs.length,
        sellerPartyId: link.sellerPartyId,
        buyerPartyId: link.buyerPartyId,
        quantity: link.quantity,
        rate: link.rate,
        fromIndex: k,
        toIndex: k,
      });
    }
  });
  legs.forEach((leg, i) => {
    const given = rates[i];
    if (given != null && Number.isFinite(given)) leg.rate = given;
  });
  return legs;
}

/**
 * Wash out every contract inside a collapsed leg at that leg's billing rate.
 * Deals listed in `skipDealIds` (they already carry a difference) are left out.
 */
export function proposeDifferences(
  links: ContractLink[],
  legs: ProposedLeg[],
  skipDealIds: Set<string> = new Set(),
): ProposedDifference[] {
  const out: ProposedDifference[] = [];
  const byIndex = new Map<number, ProposedDifference>();
  for (const leg of legs) {
    if (leg.toIndex === leg.fromIndex) continue; // unchanged contract: nothing to wash out
    for (let k = leg.fromIndex; k <= leg.toIndex; k++) {
      const c = links[k];
      if (skipDealIds.has(c.dealId)) continue;
      const perMt = c.rate - leg.rate;
      const amount = r2(perMt * c.quantity);
      if (Math.abs(amount) < 0.005) continue;
      const p: ProposedDifference = {
        key: `diff:${c.dealId}`,
        dealId: c.dealId,
        dealNo: c.dealNo,
        debtorPartyId: amount > 0 ? c.buyerPartyId : c.sellerPartyId,
        creditorPartyId: amount > 0 ? c.sellerPartyId : c.buyerPartyId,
        amount: Math.abs(amount),
        quantity: c.quantity,
        rateDiff: Math.abs(r2(perMt * 10_000) / 10_000),
        contractRate: c.rate,
        billingRate: leg.rate,
        dependsOnKey: null,
      };
      out.push(p);
      byIndex.set(k, p);
    }
  }
  // Payment chain: pay after receiving from the neighbouring contract (downstream first).
  for (const [k, p] of byIndex) {
    const next = byIndex.get(k + 1);
    const prev = byIndex.get(k - 1);
    if (next && next.creditorPartyId === p.debtorPartyId) p.dependsOnKey = next.key;
    else if (prev && prev.creditorPartyId === p.debtorPartyId) p.dependsOnKey = prev.key;
  }
  return out;
}

// ── Outstanding / deposit state ────────────────────────────────────────────

export type AllocKind = 'PAYMENT' | 'DEPOSIT_APPLIED' | 'OFFSET' | 'ADJUSTED_IN_GOODS_PAYMENT';
export type EntryKind = 'DEPOSIT' | 'DEPOSIT_REFUND' | 'PRICE_DIFFERENCE' | 'MISC';
export type EntryStatus = 'PENDING' | 'PARTIAL' | 'SETTLED' | 'DISPUTED' | 'CANCELLED';

export interface AllocLite {
  kind: AllocKind;
  amount: number;
  voidedAt: Date | null;
}

export interface EntryLite {
  kind: EntryKind;
  amount: number;
  cancelledAt: Date | null;
  disputed: boolean;
  allocations: AllocLite[];
  /** Allocations on other entries that use this one (a deposit applied elsewhere). */
  counterAllocations?: AllocLite[];
  /** Refunds raised from this deposit. */
  derived?: { kind: EntryKind; amount: number; cancelledAt: Date | null }[];
}

const live = (a: AllocLite) => !a.voidedAt;

/** What has been paid / applied / offset against the entry. */
export function settledOf(e: EntryLite): number {
  return sum(e.allocations.filter((a) => live(a) && a.kind !== 'ADJUSTED_IN_GOODS_PAYMENT').map((a) => a.amount));
}

export function outstandingOf(e: EntryLite): number {
  if (e.cancelledAt) return 0;
  return Math.max(0, r2(e.amount - settledOf(e)));
}

/** A deposit's money: paid in, then used (applied / refunded / deducted from the goods payment). */
export function depositState(e: EntryLite) {
  const paid = settledOf(e);
  const applied = sum((e.counterAllocations ?? []).filter((a) => live(a) && a.kind === 'DEPOSIT_APPLIED').map((a) => a.amount));
  const adjusted = sum(e.allocations.filter((a) => live(a) && a.kind === 'ADJUSTED_IN_GOODS_PAYMENT').map((a) => a.amount));
  const refunded = sum((e.derived ?? []).filter((d) => d.kind === 'DEPOSIT_REFUND' && !d.cancelledAt).map((d) => d.amount));
  const held = r2(paid - applied - adjusted - refunded);
  return { paid, applied, adjusted, refunded, held };
}

export function statusOf(e: EntryLite): EntryStatus {
  if (e.cancelledAt) return 'CANCELLED';
  if (e.disputed) return 'DISPUTED';
  if (outstandingOf(e) <= 0) return 'SETTLED';
  return settledOf(e) > 0 ? 'PARTIAL' : 'PENDING';
}

// ── Party position ─────────────────────────────────────────────────────────

export interface PositionEntry extends EntryLite {
  debtorPartyId: string;
  creditorPartyId: string;
}

export interface PartyPosition {
  partyId: string;
  totalReceivable: number;
  totalPayable: number;
  depositsPaid: number;
  depositsReceived: number;
  depositsHeld: number; // others' deposits this party still holds
  depositsWithOthers: number; // this party's deposits still held by others
  refundsDue: number; // refunds this party still has to pay
  refundsReceivable: number;
  priceDifference: number; // net: + receivable, − payable
  paymentsMade: number;
  paymentsReceived: number;
  receivableOutstanding: number;
  payableOutstanding: number;
  netOutstanding: number; // + the party is owed, − the party owes
}

const blank = (partyId: string): PartyPosition => ({
  partyId,
  totalReceivable: 0, totalPayable: 0,
  depositsPaid: 0, depositsReceived: 0, depositsHeld: 0, depositsWithOthers: 0,
  refundsDue: 0, refundsReceivable: 0, priceDifference: 0,
  paymentsMade: 0, paymentsReceived: 0,
  receivableOutstanding: 0, payableOutstanding: 0, netOutstanding: 0,
});

/** Every party's position. Each entry is counted once, from both sides. */
export function partyPositions(entries: PositionEntry[]): Map<string, PartyPosition> {
  const map = new Map<string, PartyPosition>();
  const pos = (id: string) => {
    let p = map.get(id);
    if (!p) map.set(id, (p = blank(id)));
    return p;
  };
  for (const e of entries) {
    const d = pos(e.debtorPartyId);
    const c = pos(e.creditorPartyId);
    if (e.cancelledAt) continue;
    const out = outstandingOf(e);
    const cash = sum(e.allocations.filter((a) => live(a) && a.kind === 'PAYMENT').map((a) => a.amount));
    d.totalPayable += e.amount;
    c.totalReceivable += e.amount;
    d.payableOutstanding += out;
    c.receivableOutstanding += out;
    d.paymentsMade += cash;
    c.paymentsReceived += cash;
    if (e.kind === 'DEPOSIT') {
      const s = depositState(e);
      d.depositsPaid += s.paid;
      c.depositsReceived += s.paid;
      d.depositsWithOthers += s.held;
      c.depositsHeld += s.held;
    } else if (e.kind === 'DEPOSIT_REFUND') {
      d.refundsDue += out;
      c.refundsReceivable += out;
    } else if (e.kind === 'PRICE_DIFFERENCE') {
      d.priceDifference -= e.amount;
      c.priceDifference += e.amount;
    }
  }
  for (const p of map.values()) {
    for (const k of Object.keys(p) as (keyof PartyPosition)[]) {
      if (k !== 'partyId') (p[k] as number) = r2(p[k] as number);
    }
    p.netOutstanding = r2(p.receivableOutstanding - p.payableOutstanding);
  }
  return map;
}
