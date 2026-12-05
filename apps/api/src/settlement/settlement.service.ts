import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AuditService } from '../audit/audit.service';
import { buildPageMeta } from '../common/dto/pagination.dto';
import { RequestUser } from '../common/types/request-user';
import { NumberingService } from '../numbering/numbering.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  billingLegs, ContractLink, depositState, EntryLite, invalidRemoval, outstandingOf, partyPositions,
  proposeDifferences, r2, settledOf, statusOf,
} from './settlement-calc';
import {
  AddChainDealDto, AllocationDto, ChainQueryDto, CommitRevisionDto, CreateChainDto, CreateEntryDto,
  EntryQueryDto, OffsetDto, ReasonDto, RefundDto, RevisionPreviewDto, UpdateChainDto, UpdateEntryDto,
} from './settlement.dto';

export interface Ctx {
  ipAddress?: string | null;
  userAgent?: string | null;
}

type Tx = Prisma.TransactionClient;

const PARTY = { select: { id: true, name: true } } as const;
const ENTRY_INCLUDE = {
  debtorParty: PARTY,
  creditorParty: PARTY,
  deal: { select: { id: true, dealNo: true } },
  chain: { select: { id: true, chainNo: true } },
  dependsOn: { select: { id: true, entryNo: true, status: true } },
  sourceEntry: { select: { id: true, entryNo: true } },
  allocations: { orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] },
  counterAllocations: { include: { entry: { select: { id: true, entryNo: true } } } },
  derived: { select: { id: true, entryNo: true, kind: true, amount: true, cancelledAt: true } },
} satisfies Prisma.SettlementEntryInclude;

const DEAL_IN_CHAIN = {
  buyerParty: PARTY, sellerParty: PARTY, product: { select: { id: true, code: true, name: true } },
} as const;
const CHAIN_INCLUDE = {
  product: { select: { id: true, code: true, name: true } },
  links: { orderBy: { position: 'asc' }, include: { deal: { include: DEAL_IN_CHAIN } } },
  revisions: {
    orderBy: { revisionNo: 'asc' },
    include: { legs: { orderBy: { position: 'asc' }, include: { sellerParty: PARTY, buyerParty: PARTY } } },
  },
  entries: { orderBy: [{ createdAt: 'asc' }, { entryNo: 'asc' }], include: ENTRY_INCLUDE },
} satisfies Prisma.TradeChainInclude;

type EntryRow = Prisma.SettlementEntryGetPayload<{ include: typeof ENTRY_INCLUDE }>;
type ChainRow = Prisma.TradeChainGetPayload<{ include: typeof CHAIN_INCLUDE }>;

const n = (d: Prisma.Decimal | number | null | undefined) => (d == null ? 0 : Number(d));

/** Plain numbers for the settlement maths. */
function lite(e: EntryRow): EntryLite & { debtorPartyId: string; creditorPartyId: string } {
  return {
    kind: e.kind,
    amount: n(e.amount),
    cancelledAt: e.cancelledAt,
    disputed: e.disputed,
    debtorPartyId: e.debtorPartyId,
    creditorPartyId: e.creditorPartyId,
    allocations: e.allocations.map((a) => ({ kind: a.kind, amount: n(a.amount), voidedAt: a.voidedAt })),
    counterAllocations: e.counterAllocations.map((a) => ({ kind: a.kind, amount: n(a.amount), voidedAt: a.voidedAt })),
    derived: e.derived.map((d) => ({ kind: d.kind, amount: n(d.amount), cancelledAt: d.cancelledAt })),
  };
}

/** The entry with what is settled / outstanding (and a deposit's paid / held) worked out. */
function decorate(e: EntryRow) {
  const l = lite(e);
  return {
    ...e,
    settled: settledOf(l),
    outstanding: outstandingOf(l),
    deposit: e.kind === 'DEPOSIT' ? depositState(l) : null,
    // Payment chain: payable once the entry it depends on has been received.
    awaiting: !!e.dependsOn && e.dependsOn.status !== 'SETTLED' && !e.cancelledAt,
  };
}

const contractLinks = (chain: Pick<ChainRow, 'links'>): ContractLink[] =>
  chain.links.map((l) => ({
    dealId: l.dealId,
    dealNo: l.deal.dealNo,
    sellerPartyId: l.deal.sellerPartyId!,
    buyerPartyId: l.deal.buyerPartyId!,
    rate: n(l.deal.rate),
    quantity: n(l.deal.quantity),
  }));

const canApprove = (u: RequestUser) => u.isSuperAdmin || u.permissions.includes('settlement:approve');
const requireApprove = (u: RequestUser, what: string) => {
  if (!canApprove(u)) throw new ForbiddenException(`${what} needs settlement approval rights (settlement:approve).`);
};
const fmt = (v: number) => `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

// ═══════════════════════════════════════════════════════════════════════════
//  Settlement — trade chains, billing revisions, deposits and the ledger of
//  who owes whom. Original deals are only read here, never written.
// ═══════════════════════════════════════════════════════════════════════════
@Injectable()
export class SettlementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
  ) {}

  private record(user: RequestUser, action: AuditAction, entityType: string, entityId: string, summary: string, ctx: Ctx, diff?: Record<string, unknown>) {
    return this.audit.record({ companyId: user.companyId, actorId: user.id, action, entityType, entityId, summary, diff, ...ctx });
  }

  // ── Chains ────────────────────────────────────────────────────────────────

  async listChains(user: RequestUser, q: ChainQueryDto) {
    const where: Prisma.TradeChainWhereInput = { companyId: user.companyId, deletedAt: null };
    if (q.status) where.status = q.status as Prisma.EnumChainStatusFilter['equals'];
    const and: Prisma.TradeChainWhereInput[] = [];
    if (q.partyId) {
      and.push({ links: { some: { deal: { OR: [{ buyerPartyId: q.partyId }, { sellerPartyId: q.partyId }] } } } });
    }
    if (q.search) {
      const contains = { contains: q.search, mode: 'insensitive' as const };
      and.push({
        OR: [
          { chainNo: contains },
          { notes: contains },
          { links: { some: { deal: { dealNo: contains } } } },
          { links: { some: { deal: { buyerParty: { name: contains } } } } },
          { links: { some: { deal: { sellerParty: { name: contains } } } } },
        ],
      });
    }
    if (and.length) where.AND = and;
    const [rows, total] = await Promise.all([
      this.prisma.tradeChain.findMany({ where, include: CHAIN_INCLUDE, orderBy: { createdAt: 'desc' }, skip: q.skip, take: q.limit }),
      this.prisma.tradeChain.count({ where }),
    ]);
    const items = rows.map((c) => {
      const entries = c.entries.map(decorate);
      const latest = c.revisions[c.revisions.length - 1];
      return {
        id: c.id,
        chainNo: c.chainNo,
        status: c.status,
        notes: c.notes,
        product: c.product,
        createdAt: c.createdAt,
        deals: c.links.map((l) => ({ id: l.deal.id, dealNo: l.deal.dealNo })),
        originalChain: this.partyPath(c.links.map((l) => ({ seller: l.deal.sellerParty, buyer: l.deal.buyerParty }))),
        billingChain: latest
          ? this.partyPath(latest.legs.map((l) => ({ seller: l.sellerParty, buyer: l.buyerParty })))
          : null,
        revisions: c.revisions.length,
        openEntries: entries.filter((e) => e.outstanding > 0).length,
        outstanding: r2(entries.reduce((a, e) => a + e.outstanding, 0)),
      };
    });
    return { items, meta: buildPageMeta(total, q.page, q.limit) };
  }

  /** "X → Y → Z" as a list of parties from consecutive legs. */
  private partyPath(legs: { seller: { id: string; name: string } | null; buyer: { id: string; name: string } | null }[]) {
    const path: { id: string; name: string }[] = [];
    legs.forEach((l, i) => {
      if (i === 0 && l.seller) path.push(l.seller);
      if (l.buyer) path.push(l.buyer);
    });
    return path;
  }

  private async loadChain(user: RequestUser, id: string, client: Tx | PrismaService = this.prisma): Promise<ChainRow> {
    const chain = await client.tradeChain.findFirst({ where: { id, companyId: user.companyId, deletedAt: null }, include: CHAIN_INCLUDE });
    if (!chain) throw new NotFoundException('Chain not found');
    return chain;
  }

  async getChain(user: RequestUser, id: string) {
    const chain = await this.loadChain(user, id);
    const entries = chain.entries.map(decorate);
    const positions = partyPositions(chain.entries.map(lite));
    const names = new Map<string, string>();
    for (const l of chain.links) {
      if (l.deal.sellerParty) names.set(l.deal.sellerParty.id, l.deal.sellerParty.name);
      if (l.deal.buyerParty) names.set(l.deal.buyerParty.id, l.deal.buyerParty.name);
    }
    for (const e of chain.entries) {
      names.set(e.debtorParty.id, e.debtorParty.name);
      names.set(e.creditorParty.id, e.creditorParty.name);
    }
    return {
      ...chain,
      entries,
      originalChain: this.partyPath(chain.links.map((l) => ({ seller: l.deal.sellerParty, buyer: l.deal.buyerParty }))),
      intermediaries: this.intermediaryParties(chain),
      parties: [...positions.values()].map((p) => ({ ...p, partyName: names.get(p.partyId) ?? '' })),
    };
  }

  private intermediaryParties(chain: Pick<ChainRow, 'links'>) {
    const out: { id: string; name: string }[] = [];
    for (let k = 0; k < chain.links.length - 1; k++) {
      const b = chain.links[k].deal.buyerParty;
      if (b && b.id === chain.links[k + 1].deal.sellerPartyId) out.push(b);
    }
    return out;
  }

  /** Each deal's buyer must be the next deal's seller, all on one material. */
  private assertContinuity(deals: { dealNo: string; buyerPartyId: string | null; sellerPartyId: string | null; productId: string | null }[]) {
    for (let k = 0; k < deals.length - 1; k++) {
      if (deals[k].buyerPartyId !== deals[k + 1].sellerPartyId) {
        throw new BadRequestException(
          `${deals[k + 1].dealNo} must be sold by ${deals[k].dealNo}'s buyer to follow it in the chain.`,
        );
      }
    }
    if (new Set(deals.map((d) => d.productId)).size > 1) {
      throw new BadRequestException('All deals in a chain must be on the same material.');
    }
  }

  private qtyWarnings(deals: { dealNo: string; quantity: Prisma.Decimal }[]) {
    const qs = new Set(deals.map((d) => n(d.quantity)));
    return qs.size > 1
      ? [`Quantities differ along the chain (${deals.map((d) => `${d.dealNo}: ${n(d.quantity)} MT`).join(', ')}).`]
      : [];
  }

  /** A DEPOSIT entry (buyer → seller) for a deal that carries a deposit and has none yet. */
  private async ensureDepositEntry(
    user: RequestUser,
    tx: Tx,
    chainId: string,
    deal: { id: string; dealNo: string; deposit: Prisma.Decimal | null; dueDate: Date | null; buyerPartyId: string | null; sellerPartyId: string | null },
  ) {
    if (!deal.deposit || n(deal.deposit) <= 0 || !deal.buyerPartyId || !deal.sellerPartyId) return null;
    const existing = await tx.settlementEntry.findFirst({ where: { dealId: deal.id, kind: 'DEPOSIT', cancelledAt: null } });
    if (existing) {
      if (!existing.chainId) await tx.settlementEntry.update({ where: { id: existing.id }, data: { chainId } });
      return existing;
    }
    return tx.settlementEntry.create({
      data: {
        companyId: user.companyId,
        entryNo: await this.numbering.next(user.companyId, 'SETTLEMENT', tx),
        chainId,
        dealId: deal.id,
        kind: 'DEPOSIT',
        debtorPartyId: deal.buyerPartyId,
        creditorPartyId: deal.sellerPartyId,
        amount: n(deal.deposit),
        dueDate: deal.dueDate,
        description: `Deposit on ${deal.dealNo}`,
        createdById: user.id,
        updatedById: user.id,
      },
    });
  }

  async createChain(user: RequestUser, dto: CreateChainDto, ctx: Ctx) {
    const found = await this.prisma.deal.findMany({
      where: { id: { in: dto.dealIds }, companyId: user.companyId, deletedAt: null },
      include: { chainLink: { include: { chain: { select: { chainNo: true } } } } },
    });
    if (found.length !== dto.dealIds.length) throw new BadRequestException('One or more deals were not found.');
    const deals = dto.dealIds.map((id) => found.find((d) => d.id === id)!);
    const taken = deals.find((d) => d.chainLink);
    if (taken) throw new BadRequestException(`${taken.dealNo} is already in chain ${taken.chainLink!.chain.chainNo}.`);
    this.assertContinuity(deals);

    const chain = await this.prisma.$transaction(async (tx) => {
      const created = await tx.tradeChain.create({
        data: {
          companyId: user.companyId,
          chainNo: await this.numbering.next(user.companyId, 'CHAIN', tx),
          productId: deals[0].productId,
          notes: dto.notes?.trim() || null,
          createdById: user.id,
          updatedById: user.id,
        },
      });
      for (const [position, d] of deals.entries()) {
        await tx.chainLink.create({ data: { chainId: created.id, dealId: d.id, position } });
        await this.ensureDepositEntry(user, tx, created.id, d);
      }
      return created;
    });
    await this.record(user, 'CREATE', 'TradeChain', chain.id, `Created chain ${chain.chainNo} from ${deals.map((d) => d.dealNo).join(' → ')}`, ctx);
    return { ...(await this.getChain(user, chain.id)), warnings: this.qtyWarnings(deals) };
  }

  async updateChain(user: RequestUser, id: string, dto: UpdateChainDto, ctx: Ctx) {
    const before = await this.loadChain(user, id);
    await this.prisma.tradeChain.update({ where: { id }, data: { notes: dto.notes?.trim() || null, updatedById: user.id } });
    await this.record(user, 'UPDATE', 'TradeChain', id, `Updated notes on chain ${before.chainNo}`, ctx);
    return this.getChain(user, id);
  }

  /** Extend a chain (before any billing change) with a deal at either end. */
  async addDeal(user: RequestUser, id: string, dto: AddChainDealDto, ctx: Ctx) {
    const chain = await this.loadChain(user, id);
    if (chain.revisions.length) throw new BadRequestException(`Chain ${chain.chainNo} already has a billing change; its contracts can't change.`);
    const deal = await this.prisma.deal.findFirst({
      where: { id: dto.dealId, companyId: user.companyId, deletedAt: null },
      include: { chainLink: { include: { chain: { select: { chainNo: true } } } } },
    });
    if (!deal) throw new BadRequestException('Deal not found.');
    if (deal.chainLink) throw new BadRequestException(`${deal.dealNo} is already in chain ${deal.chainLink.chain.chainNo}.`);
    const ordered = chain.links.map((l) => l.deal);
    this.assertContinuity(dto.at === 'start' ? [deal, ...ordered] : [...ordered, deal]);
    const positions = chain.links.map((l) => l.position);
    const position = dto.at === 'start' ? Math.min(...positions) - 1 : Math.max(...positions) + 1;
    await this.prisma.$transaction(async (tx) => {
      await tx.chainLink.create({ data: { chainId: id, dealId: deal.id, position } });
      await this.ensureDepositEntry(user, tx, id, deal);
      await tx.tradeChain.update({ where: { id }, data: { updatedById: user.id } });
    });
    await this.record(user, 'UPDATE', 'TradeChain', id, `Added ${deal.dealNo} to the ${dto.at} of chain ${chain.chainNo}`, ctx);
    const out = await this.getChain(user, id);
    return { ...out, warnings: this.qtyWarnings(out.links.map((l) => l.deal)) };
  }

  /** Undo a chain made by mistake: only before any billing change or recorded payment. */
  async deleteChain(user: RequestUser, id: string, ctx: Ctx) {
    const chain = await this.loadChain(user, id);
    if (chain.revisions.length) throw new BadRequestException(`Chain ${chain.chainNo} has a billing change and can't be deleted.`);
    if (chain.entries.some((e) => e.allocations.some((a) => !a.voidedAt) || e.counterAllocations.some((a) => !a.voidedAt))) {
      throw new BadRequestException(`Chain ${chain.chainNo} has payments recorded; void them first.`);
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.settlementEntry.updateMany({
        where: { chainId: id, cancelledAt: null },
        data: { cancelledAt: now, cancelledById: user.id, cancelReason: `Chain ${chain.chainNo} deleted`, status: 'CANCELLED' },
      });
      await tx.chainLink.deleteMany({ where: { chainId: id } });
      await tx.tradeChain.update({ where: { id }, data: { deletedAt: now, updatedById: user.id } });
    });
    await this.record(user, 'DELETE', 'TradeChain', id, `Deleted chain ${chain.chainNo}`, ctx);
    return { deleted: true };
  }

  // ── Billing revision ──────────────────────────────────────────────────────

  private checkRemoval(chain: ChainRow, removePartyIds: string[]) {
    const links = contractLinks(chain);
    const bad = invalidRemoval(links, removePartyIds);
    if (bad) {
      throw new BadRequestException('Only a middle party (a buyer who sold on to the next party) can be removed from the billing.');
    }
    return links;
  }

  /** Suggest the revised billing and the entries it needs. Writes nothing. */
  async previewRevision(user: RequestUser, id: string, dto: RevisionPreviewDto) {
    const chain = await this.loadChain(user, id);
    const links = this.checkRemoval(chain, dto.removePartyIds);
    const removed = new Set(dto.removePartyIds);
    const legs = billingLegs(links, removed, dto.billingRates ?? []);
    const live = chain.entries.filter((e) => !e.cancelledAt);

    // A contract that already carries a difference is not washed out again.
    const existingDiff = live.filter((e) => e.kind === 'PRICE_DIFFERENCE' && e.dealId);
    const skip = new Set(existingDiff.map((e) => e.dealId!));
    const differences = proposeDifferences(links, legs, skip);

    const collapsedDeals = new Set<string>();
    for (const leg of legs) {
      if (leg.toIndex > leg.fromIndex) for (let k = leg.fromIndex; k <= leg.toIndex; k++) collapsedDeals.add(links[k].dealId);
    }

    // Deposits on the changed contracts: apply what is held against the difference
    // the payer now owes the holder on the same contract; refund the rest.
    const deposits = live
      .filter((e) => e.kind === 'DEPOSIT' && e.dealId && collapsedDeals.has(e.dealId))
      .map((e) => {
        const d = decorate(e);
        const target = differences.find(
          (p) => p.dealId === e.dealId && p.debtorPartyId === e.debtorPartyId && p.creditorPartyId === e.creditorPartyId,
        );
        const held = Math.max(0, d.deposit!.held);
        const applyAmount = target ? Math.min(held, target.amount) : 0;
        return {
          entry: d,
          held,
          unpaid: d.outstanding,
          proposal: {
            depositEntryId: e.id,
            applyAmount: r2(applyAmount),
            applyToKey: applyAmount > 0 ? target!.key : null,
            refundAmount: r2(held - applyAmount),
            goodsAdjustAmount: 0,
            cancelUnpaid: false,
          },
        };
      });

    // Anything else still open that involves a removed party stays payable unless the user decides otherwise.
    const handledDeposits = new Set(deposits.map((d) => d.entry.id));
    const openEntries = live
      .filter((e) => !handledDeposits.has(e.id))
      .filter((e) => removed.has(e.debtorPartyId) || removed.has(e.creditorPartyId))
      .map(decorate)
      .filter((e) => e.outstanding > 0 || (e.kind === 'DEPOSIT' && e.deposit!.held > 0))
      .map((e) => ({ entry: e, proposal: { entryId: e.id, action: 'KEEP' as const } }));

    const partyName = new Map<string, string>();
    for (const l of chain.links) {
      partyName.set(l.deal.sellerPartyId!, l.deal.sellerParty?.name ?? '');
      partyName.set(l.deal.buyerPartyId!, l.deal.buyerParty?.name ?? '');
    }
    const named = (id: string) => ({ id, name: partyName.get(id) ?? '' });

    return {
      chainId: chain.id,
      chainNo: chain.chainNo,
      removePartyIds: dto.removePartyIds,
      legs: legs.map((l) => ({
        ...l,
        sellerParty: named(l.sellerPartyId),
        buyerParty: named(l.buyerPartyId),
        contracts: links.slice(l.fromIndex, l.toIndex + 1).map((c) => c.dealNo),
      })),
      differences: differences.map((p) => ({ ...p, debtorParty: named(p.debtorPartyId), creditorParty: named(p.creditorPartyId) })),
      skippedDifferences: existingDiff.map((e) => ({ entryId: e.id, entryNo: e.entryNo, dealNo: e.deal?.dealNo })),
      deposits,
      openEntries,
    };
  }

  /** Save the billing change exactly as the user confirmed it, in one transaction. */
  async commitRevision(user: RequestUser, id: string, dto: CommitRevisionDto, ctx: Ctx) {
    const chain = await this.loadChain(user, id);
    const links = this.checkRemoval(chain, dto.removePartyIds);
    const entries = dto.entries ?? [];
    const depositsIn = dto.deposits ?? [];
    const openIn = dto.openEntries ?? [];

    if (depositsIn.some((d) => d.cancelUnpaid) || openIn.some((o) => o.action === 'CANCEL')) {
      requireApprove(user, 'Cancelling an entry');
    }
    // Every party referenced must belong to this company.
    const partyIds = new Set<string>([
      ...dto.legs.flatMap((l) => [l.sellerPartyId, l.buyerPartyId]),
      ...entries.flatMap((e) => [e.debtorPartyId, e.creditorPartyId]),
    ]);
    const partyCount = await this.prisma.party.count({ where: { companyId: user.companyId, deletedAt: null, id: { in: [...partyIds] } } });
    if (partyCount !== partyIds.size) throw new BadRequestException('A party in the billing or the entries was not found.');
    for (const l of dto.legs) if (l.sellerPartyId === l.buyerPartyId) throw new BadRequestException('A billing leg needs two different parties.');

    const chainDeals = new Set(links.map((l) => l.dealId));
    const keys = new Map(entries.map((e) => [e.key, e]));
    if (keys.size !== entries.length) throw new BadRequestException('Entry keys must be unique.');
    for (const e of entries) {
      if (e.debtorPartyId === e.creditorPartyId) throw new BadRequestException('An entry needs two different parties.');
      if (e.dealId && !chainDeals.has(e.dealId)) throw new BadRequestException('An entry refers to a deal outside this chain.');
      if (e.dependsOnKey && (!keys.has(e.dependsOnKey) || e.dependsOnKey === e.key)) throw new BadRequestException('An entry depends on an unknown entry.');
    }

    const byId = new Map(chain.entries.map((e) => [e.id, e]));
    const appliedTo = new Map<string, number>();
    for (const d of depositsIn) {
      const e = byId.get(d.depositEntryId);
      if (!e || e.kind !== 'DEPOSIT' || e.cancelledAt) throw new BadRequestException('A deposit in the request is not an open deposit of this chain.');
      const s = depositState(lite(e));
      const use = r2((d.applyAmount ?? 0) + (d.refundAmount ?? 0) + (d.goodsAdjustAmount ?? 0));
      if (use > s.held + 0.001) throw new BadRequestException(`${e.entryNo}: only ${fmt(s.held)} of this deposit is held.`);
      if (d.applyAmount) {
        const target = d.applyToKey ? keys.get(d.applyToKey) : undefined;
        if (!target) throw new BadRequestException(`${e.entryNo}: choose the entry the deposit is applied against.`);
        if (target.debtorPartyId !== e.debtorPartyId || target.creditorPartyId !== e.creditorPartyId) {
          throw new BadRequestException(`${e.entryNo}: a deposit can only be applied against an amount the same payer owes the same holder.`);
        }
        appliedTo.set(target.key, r2((appliedTo.get(target.key) ?? 0) + d.applyAmount));
        if (appliedTo.get(target.key)! > target.amount + 0.001) throw new BadRequestException('More deposit is applied than the entry is for.');
      }
      if (d.cancelUnpaid && s.paid > 0) throw new BadRequestException(`${e.entryNo}: part of this deposit was paid; it can't be cancelled.`);
    }
    for (const o of openIn) {
      const e = byId.get(o.entryId);
      if (!e || e.cancelledAt) throw new BadRequestException('An open entry in the request is not part of this chain.');
      if (o.action === 'CANCEL' && !o.reason?.trim()) throw new BadRequestException(`${e.entryNo}: give a reason for cancelling.`);
      if (o.action === 'CANCEL' && e.allocations.some((a) => !a.voidedAt)) {
        throw new BadRequestException(`${e.entryNo} has payments recorded; void them before cancelling.`);
      }
    }

    const effectiveDate = new Date(dto.effectiveDate);
    const removedNames = chain.links
      .flatMap((l) => [l.deal.buyerParty, l.deal.sellerParty])
      .filter((p, i, all) => p && dto.removePartyIds.includes(p.id) && all.findIndex((q) => q?.id === p.id) === i)
      .map((p) => p!.name);

    const revision = await this.prisma.$transaction(async (tx) => {
      const revisionNo = (await tx.chainRevision.count({ where: { chainId: id } })) + 1;
      const rev = await tx.chainRevision.create({
        data: {
          chainId: id,
          revisionNo,
          effectiveDate,
          reason: dto.reason,
          reasonNote: dto.reasonNote?.trim() || null,
          removedPartyIds: dto.removePartyIds,
          createdById: user.id,
          legs: {
            create: dto.legs.map((l, position) => ({
              position, sellerPartyId: l.sellerPartyId, buyerPartyId: l.buyerPartyId, quantity: l.quantity, rate: l.rate,
            })),
          },
        },
      });

      const idByKey = new Map<string, string>();
      for (const e of entries) {
        const row = await tx.settlementEntry.create({
          data: {
            companyId: user.companyId,
            entryNo: await this.numbering.next(user.companyId, 'SETTLEMENT', tx),
            chainId: id,
            dealId: e.dealId ?? null,
            revisionId: rev.id,
            kind: e.kind,
            debtorPartyId: e.debtorPartyId,
            creditorPartyId: e.creditorPartyId,
            amount: e.amount,
            quantity: e.quantity ?? null,
            rateDiff: e.rateDiff ?? null,
            description: e.description?.trim() || null,
            dueDate: e.dueDate ? new Date(e.dueDate) : null,
            createdById: user.id,
            updatedById: user.id,
          },
        });
        idByKey.set(e.key, row.id);
      }
      for (const e of entries) {
        if (e.dependsOnKey) {
          await tx.settlementEntry.update({ where: { id: idByKey.get(e.key)! }, data: { dependsOnEntryId: idByKey.get(e.dependsOnKey)! } });
        }
      }

      const touched = new Set<string>(idByKey.values());
      for (const d of depositsIn) {
        const dep = byId.get(d.depositEntryId)!;
        if (d.applyAmount && d.applyAmount > 0) {
          await tx.settlementAllocation.create({
            data: {
              entryId: idByKey.get(d.applyToKey!)!, kind: 'DEPOSIT_APPLIED', amount: d.applyAmount, date: effectiveDate,
              counterEntryId: dep.id, notes: d.reason?.trim() || `Deposit ${dep.entryNo} applied`, createdById: user.id,
            },
          });
        }
        if (d.refundAmount && d.refundAmount > 0) {
          const refund = await tx.settlementEntry.create({
            data: {
              companyId: user.companyId,
              entryNo: await this.numbering.next(user.companyId, 'SETTLEMENT', tx),
              chainId: id, dealId: dep.dealId, revisionId: rev.id, kind: 'DEPOSIT_REFUND',
              debtorPartyId: dep.creditorPartyId, creditorPartyId: dep.debtorPartyId,
              amount: d.refundAmount, sourceEntryId: dep.id, dueDate: effectiveDate,
              description: d.reason?.trim() || `Refund of deposit ${dep.entryNo}`,
              createdById: user.id, updatedById: user.id,
            },
          });
          touched.add(refund.id);
        }
        if (d.goodsAdjustAmount && d.goodsAdjustAmount > 0) {
          await tx.settlementAllocation.create({
            data: {
              entryId: dep.id, kind: 'ADJUSTED_IN_GOODS_PAYMENT', amount: d.goodsAdjustAmount, date: effectiveDate,
              notes: d.reason?.trim() || 'Deducted from the goods payment', createdById: user.id,
            },
          });
        }
        if (d.cancelUnpaid) {
          await tx.settlementEntry.update({
            where: { id: dep.id },
            data: { cancelledAt: new Date(), cancelledById: user.id, cancelReason: d.reason?.trim() || `Unpaid deposit cancelled at revision ${revisionNo}` },
          });
        }
        touched.add(dep.id);
      }
      for (const o of openIn) {
        const e = byId.get(o.entryId)!;
        if (o.action === 'CANCEL') {
          await tx.settlementEntry.update({
            where: { id: e.id }, data: { cancelledAt: new Date(), cancelledById: user.id, cancelReason: o.reason!.trim() },
          });
        } else if (o.action === 'DISPUTED') {
          await tx.settlementEntry.update({ where: { id: e.id }, data: { disputed: true, notes: o.reason?.trim() || e.notes } });
        } else if (o.action === 'SETTLED') {
          const out = outstandingOf(lite(e));
          if (out > 0) {
            await tx.settlementAllocation.create({
              data: {
                entryId: e.id, kind: 'PAYMENT', amount: out, date: effectiveDate,
                reference: 'Already settled', notes: o.reason?.trim() || `Marked settled at revision ${revisionNo}`, createdById: user.id,
              },
            });
          }
        }
        touched.add(e.id);
      }
      for (const entryId of touched) await this.refreshStatus(tx, entryId);
      await this.refreshChain(tx, id, true);
      return rev;
    });

    const legText = dto.legs.map((l) => `@ ${fmt(l.rate)}`).join(', ');
    await this.record(
      user, 'CREATE', 'ChainRevision', revision.id,
      `Chain ${chain.chainNo} revision ${revision.revisionNo}: ${removedNames.length ? `removed ${removedNames.join(', ')} from billing` : 'billing changed'} (${legText}); ${entries.length} new entr${entries.length === 1 ? 'y' : 'ies'}`,
      ctx,
      { reason: dto.reason, reasonNote: dto.reasonNote, legs: dto.legs, entries, deposits: depositsIn, openEntries: openIn } as unknown as Record<string, unknown>,
    );
    return this.getChain(user, id);
  }

  // ── Status bookkeeping ───────────────────────────────────────────────────

  private async refreshStatus(tx: Tx, entryId: string) {
    const e = await tx.settlementEntry.findUniqueOrThrow({ where: { id: entryId }, include: ENTRY_INCLUDE });
    const status = statusOf(lite(e));
    if (status !== e.status) await tx.settlementEntry.update({ where: { id: entryId }, data: { status } });
  }

  /** OPEN until a billing change; then SETTLED once nothing is outstanding. */
  private async refreshChain(tx: Tx, chainId: string | null, revised = false) {
    if (!chainId) return;
    const chain = await tx.tradeChain.findUnique({
      where: { id: chainId },
      include: { _count: { select: { revisions: true } }, entries: { include: ENTRY_INCLUDE } },
    });
    if (!chain) return;
    if (!revised && chain._count.revisions === 0) return;
    const open = chain.entries.some((e) => {
      const l = lite(e);
      return outstandingOf(l) > 0 || (e.kind === 'DEPOSIT' && !e.cancelledAt && depositState(l).held > 0.001);
    });
    const status = open ? 'REVISED' : 'SETTLED';
    if (status !== chain.status) await tx.tradeChain.update({ where: { id: chainId }, data: { status } });
  }

  // ── Entries ──────────────────────────────────────────────────────────────

  async listEntries(user: RequestUser, q: EntryQueryDto) {
    const where: Prisma.SettlementEntryWhereInput = { companyId: user.companyId };
    if (q.kind) where.kind = q.kind as Prisma.EnumSettlementKindFilter['equals'];
    if (q.status) where.status = q.status as Prisma.EnumSettlementStatusFilter['equals'];
    if (q.chainId) where.chainId = q.chainId;
    const and: Prisma.SettlementEntryWhereInput[] = [];
    if (q.partyId) and.push({ OR: [{ debtorPartyId: q.partyId }, { creditorPartyId: q.partyId }] });
    if (q.search) {
      const contains = { contains: q.search, mode: 'insensitive' as const };
      and.push({
        OR: [
          { entryNo: contains }, { description: contains }, { documentRef: contains },
          { debtorParty: { name: contains } }, { creditorParty: { name: contains } },
          { deal: { dealNo: contains } }, { chain: { chainNo: contains } },
        ],
      });
    }
    if (and.length) where.AND = and;
    const [rows, total] = await Promise.all([
      this.prisma.settlementEntry.findMany({ where, include: ENTRY_INCLUDE, orderBy: { createdAt: 'desc' }, skip: q.skip, take: q.limit }),
      this.prisma.settlementEntry.count({ where }),
    ]);
    return { items: rows.map(decorate), meta: buildPageMeta(total, q.page, q.limit) };
  }

  private async loadEntry(user: RequestUser, id: string, client: Tx | PrismaService = this.prisma) {
    const e = await client.settlementEntry.findFirst({ where: { id, companyId: user.companyId }, include: ENTRY_INCLUDE });
    if (!e) throw new NotFoundException('Settlement entry not found');
    return e;
  }

  async getEntry(user: RequestUser, id: string) {
    return decorate(await this.loadEntry(user, id));
  }

  private async assertDependency(user: RequestUser, entryId: string | null, dependsOnEntryId?: string | null) {
    if (!dependsOnEntryId) return;
    if (dependsOnEntryId === entryId) throw new BadRequestException('An entry cannot depend on itself.');
    const dep = await this.prisma.settlementEntry.findFirst({ where: { id: dependsOnEntryId, companyId: user.companyId } });
    if (!dep) throw new BadRequestException('The entry it depends on was not found.');
  }

  async createEntry(user: RequestUser, dto: CreateEntryDto, ctx: Ctx) {
    if (dto.debtorPartyId === dto.creditorPartyId) throw new BadRequestException('Payer and receiver must be different parties.');
    const parties = await this.prisma.party.count({
      where: { companyId: user.companyId, deletedAt: null, id: { in: [dto.debtorPartyId, dto.creditorPartyId] } },
    });
    if (parties !== 2) throw new BadRequestException('Payer or receiver not found.');
    let chainId = dto.chainId ?? null;
    if (chainId) await this.loadChain(user, chainId);
    if (dto.dealId) {
      const deal = await this.prisma.deal.findFirst({ where: { id: dto.dealId, companyId: user.companyId }, include: { chainLink: true } });
      if (!deal) throw new BadRequestException('Deal not found.');
      if (chainId && deal.chainLink?.chainId !== chainId) throw new BadRequestException('That deal is not in this chain.');
      chainId = chainId ?? deal.chainLink?.chainId ?? null;
    }
    await this.assertDependency(user, null, dto.dependsOnEntryId);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.settlementEntry.create({
        data: {
          companyId: user.companyId,
          entryNo: await this.numbering.next(user.companyId, 'SETTLEMENT', tx),
          chainId,
          dealId: dto.dealId ?? null,
          kind: dto.kind,
          debtorPartyId: dto.debtorPartyId,
          creditorPartyId: dto.creditorPartyId,
          amount: dto.amount,
          description: dto.description?.trim() || null,
          dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
          dependsOnEntryId: dto.dependsOnEntryId ?? null,
          documentRef: dto.documentRef?.trim() || null,
          notes: dto.notes?.trim() || null,
          createdById: user.id,
          updatedById: user.id,
        },
      });
      await this.refreshChain(tx, chainId);
      return created;
    });
    await this.record(user, 'CREATE', 'SettlementEntry', row.id, `Added ${row.entryNo}: ${dto.kind} ${fmt(dto.amount)}`, ctx);
    return this.getEntry(user, row.id);
  }

  async updateEntry(user: RequestUser, id: string, dto: UpdateEntryDto, ctx: Ctx) {
    const before = await this.loadEntry(user, id);
    if (before.cancelledAt) throw new BadRequestException(`${before.entryNo} is cancelled.`);
    if (dto.amount !== undefined && dto.amount !== n(before.amount)) {
      const used = before.allocations.some((a) => !a.voidedAt) || before.counterAllocations.some((a) => !a.voidedAt) ||
        before.derived.some((d) => !d.cancelledAt);
      if (used) throw new BadRequestException(`${before.entryNo} already has amounts recorded against it; its amount can't change.`);
      if (before.kind === 'DEPOSIT' && before.dealId) {
        throw new BadRequestException('A deposit\'s amount comes from its deal; change the deposit on the deal.');
      }
    }
    if (dto.dependsOnEntryId !== undefined) await this.assertDependency(user, id, dto.dependsOnEntryId);
    const after = await this.prisma.$transaction(async (tx) => {
      const row = await tx.settlementEntry.update({
        where: { id },
        data: {
          amount: dto.amount,
          description: dto.description === undefined ? undefined : dto.description?.trim() || null,
          dueDate: dto.dueDate === undefined ? undefined : dto.dueDate ? new Date(dto.dueDate) : null,
          dependsOnEntryId: dto.dependsOnEntryId === undefined ? undefined : dto.dependsOnEntryId || null,
          disputed: dto.disputed,
          documentRef: dto.documentRef === undefined ? undefined : dto.documentRef?.trim() || null,
          notes: dto.notes === undefined ? undefined : dto.notes?.trim() || null,
          updatedById: user.id,
        },
      });
      await this.refreshStatus(tx, id);
      await this.refreshChain(tx, row.chainId);
      return row;
    });
    const { allocations, counterAllocations, derived, debtorParty, creditorParty, deal, chain, dependsOn, sourceEntry, ...plain } = before;
    await this.record(user, 'UPDATE', 'SettlementEntry', id, `Updated ${before.entryNo}`, ctx, AuditService.diff(plain, after));
    return this.getEntry(user, id);
  }

  async cancelEntry(user: RequestUser, id: string, dto: ReasonDto, ctx: Ctx) {
    requireApprove(user, 'Cancelling an entry');
    const e = await this.loadEntry(user, id);
    if (e.cancelledAt) throw new BadRequestException(`${e.entryNo} is already cancelled.`);
    if (!dto.reason.trim()) throw new BadRequestException('Give a reason for cancelling.');
    if (e.allocations.some((a) => !a.voidedAt) || e.counterAllocations.some((a) => !a.voidedAt) || e.derived.some((d) => !d.cancelledAt)) {
      throw new BadRequestException(`${e.entryNo} has amounts recorded against it; void them first.`);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.settlementEntry.update({
        where: { id }, data: { cancelledAt: new Date(), cancelledById: user.id, cancelReason: dto.reason.trim(), status: 'CANCELLED' },
      });
      await this.refreshChain(tx, e.chainId);
    });
    await this.record(user, 'APPROVE', 'SettlementEntry', id, `Cancelled ${e.entryNo} (${fmt(n(e.amount))}): ${dto.reason.trim()}`, ctx);
    return this.getEntry(user, id);
  }

  /** The holder returns (part of) a paid deposit to the payer. */
  async refundDeposit(user: RequestUser, id: string, dto: RefundDto, ctx: Ctx) {
    const dep = await this.loadEntry(user, id);
    if (dep.kind !== 'DEPOSIT' || dep.cancelledAt) throw new BadRequestException('Only an open deposit can be refunded.');
    const s = depositState(lite(dep));
    if (dto.amount > s.held + 0.001) throw new BadRequestException(`Only ${fmt(s.held)} of ${dep.entryNo} is held.`);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.settlementEntry.create({
        data: {
          companyId: user.companyId,
          entryNo: await this.numbering.next(user.companyId, 'SETTLEMENT', tx),
          chainId: dep.chainId, dealId: dep.dealId, kind: 'DEPOSIT_REFUND',
          debtorPartyId: dep.creditorPartyId, creditorPartyId: dep.debtorPartyId,
          amount: dto.amount, sourceEntryId: dep.id,
          dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
          description: dto.description?.trim() || `Refund of deposit ${dep.entryNo}`,
          createdById: user.id, updatedById: user.id,
        },
      });
      await this.refreshChain(tx, dep.chainId);
      return created;
    });
    await this.record(user, 'CREATE', 'SettlementEntry', row.id, `Refund ${row.entryNo} of deposit ${dep.entryNo}: ${fmt(dto.amount)}`, ctx);
    return this.getEntry(user, row.id);
  }

  // ── Payments, applications, offsets ──────────────────────────────────────

  async addAllocation(user: RequestUser, id: string, dto: AllocationDto, ctx: Ctx) {
    const e = await this.loadEntry(user, id);
    if (e.cancelledAt) throw new BadRequestException(`${e.entryNo} is cancelled.`);
    const l = lite(e);
    let counter: EntryRow | null = null;
    if (dto.kind === 'ADJUSTED_IN_GOODS_PAYMENT') {
      if (e.kind !== 'DEPOSIT') throw new BadRequestException('Only a deposit is deducted from the goods payment.');
      const held = depositState(l).held;
      if (dto.amount > held + 0.001) throw new BadRequestException(`Only ${fmt(held)} of ${e.entryNo} is held.`);
    } else {
      const out = outstandingOf(l);
      if (dto.amount > out + 0.001) throw new BadRequestException(`Only ${fmt(out)} is outstanding on ${e.entryNo}.`);
    }
    if (dto.kind === 'DEPOSIT_APPLIED') {
      if (!dto.counterEntryId) throw new BadRequestException('Choose the deposit to apply.');
      counter = await this.loadEntry(user, dto.counterEntryId);
      if (counter.kind !== 'DEPOSIT' || counter.cancelledAt) throw new BadRequestException('Only an open deposit can be applied.');
      if (counter.id === e.id) throw new BadRequestException('A deposit cannot be applied against itself.');
      if (counter.debtorPartyId !== e.debtorPartyId || counter.creditorPartyId !== e.creditorPartyId) {
        throw new BadRequestException('A deposit can only be applied against an amount the same payer owes the same holder.');
      }
      const held = depositState(lite(counter)).held;
      if (dto.amount > held + 0.001) throw new BadRequestException(`Only ${fmt(held)} of ${counter.entryNo} is held.`);
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.settlementAllocation.create({
        data: {
          entryId: id, kind: dto.kind, amount: dto.amount,
          date: dto.date ? new Date(dto.date) : new Date(),
          reference: dto.reference?.trim() || null, mode: dto.mode?.trim() || null,
          counterEntryId: counter?.id ?? null, notes: dto.notes?.trim() || null, createdById: user.id,
        },
      });
      await this.refreshStatus(tx, id);
      if (counter) await this.refreshStatus(tx, counter.id);
      await this.refreshChain(tx, e.chainId);
      return created;
    });
    const what = { PAYMENT: 'Payment', DEPOSIT_APPLIED: `Deposit ${counter?.entryNo} applied`, ADJUSTED_IN_GOODS_PAYMENT: 'Deducted from goods payment' }[dto.kind];
    await this.record(user, 'CREATE', 'SettlementAllocation', row.id, `${what} of ${fmt(dto.amount)} on ${e.entryNo}${dto.reference ? ` (ref ${dto.reference})` : ''}`, ctx);
    return this.getEntry(user, id);
  }

  /** Set two opposite amounts between the same two parties against each other. */
  async offset(user: RequestUser, dto: OffsetDto, ctx: Ctx) {
    requireApprove(user, 'Confirming an offset');
    const a = await this.loadEntry(user, dto.entryAId);
    const b = await this.loadEntry(user, dto.entryBId);
    if (a.id === b.id) throw new BadRequestException('Pick two different entries.');
    if (a.cancelledAt || b.cancelledAt) throw new BadRequestException('Cancelled entries cannot be offset.');
    if (a.debtorPartyId !== b.creditorPartyId || a.creditorPartyId !== b.debtorPartyId) {
      throw new BadRequestException('Only amounts in opposite directions between the same two parties can be offset.');
    }
    const outA = outstandingOf(lite(a));
    const outB = outstandingOf(lite(b));
    const amount = r2(dto.amount ?? Math.min(outA, outB));
    if (amount <= 0 || amount > outA + 0.001 || amount > outB + 0.001) {
      throw new BadRequestException(`The offset can be at most ${fmt(Math.min(outA, outB))}.`);
    }
    const groupId = randomUUID();
    const date = dto.date ? new Date(dto.date) : new Date();
    await this.prisma.$transaction(async (tx) => {
      for (const [entry, other] of [[a, b], [b, a]] as const) {
        await tx.settlementAllocation.create({
          data: {
            entryId: entry.id, kind: 'OFFSET', amount, date, counterEntryId: other.id, groupId,
            notes: dto.notes?.trim() || `Offset against ${other.entryNo}`, createdById: user.id,
          },
        });
        await this.refreshStatus(tx, entry.id);
      }
      await this.refreshChain(tx, a.chainId);
      if (b.chainId !== a.chainId) await this.refreshChain(tx, b.chainId);
    });
    await this.record(user, 'APPROVE', 'SettlementAllocation', groupId, `Offset ${fmt(amount)} between ${a.entryNo} and ${b.entryNo}`, ctx);
    return { entries: [await this.getEntry(user, a.id), await this.getEntry(user, b.id)] };
  }

  async voidAllocation(user: RequestUser, id: string, dto: ReasonDto, ctx: Ctx) {
    requireApprove(user, 'Voiding a payment');
    if (!dto.reason.trim()) throw new BadRequestException('Give a reason for voiding.');
    const alloc = await this.prisma.settlementAllocation.findFirst({
      where: { id, entry: { companyId: user.companyId } },
      include: { entry: { select: { id: true, entryNo: true, chainId: true } } },
    });
    if (!alloc) throw new NotFoundException('Payment not found');
    if (alloc.voidedAt) throw new BadRequestException('Already voided.');
    const group = alloc.groupId
      ? await this.prisma.settlementAllocation.findMany({ where: { groupId: alloc.groupId, voidedAt: null } })
      : [alloc];

    // A deposit can't lose a payment it has already been applied / refunded / deducted from.
    if (alloc.kind === 'PAYMENT' || alloc.kind === 'OFFSET') {
      for (const g of group) {
        const e = await this.loadEntry(user, g.entryId);
        if (e.kind !== 'DEPOSIT') continue;
        const s = depositState(lite(e));
        if (s.held - n(g.amount) < -0.001) {
          throw new BadRequestException(`${e.entryNo} has already been used (applied / refunded); undo that first.`);
        }
      }
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      for (const g of group) {
        await tx.settlementAllocation.update({ where: { id: g.id }, data: { voidedAt: now, voidedById: user.id, voidReason: dto.reason.trim() } });
        await this.refreshStatus(tx, g.entryId);
        if (g.counterEntryId) await this.refreshStatus(tx, g.counterEntryId);
      }
      await this.refreshChain(tx, alloc.entry.chainId);
    });
    await this.record(user, 'APPROVE', 'SettlementAllocation', id, `Voided ${alloc.kind.toLowerCase()} of ${fmt(n(alloc.amount))} on ${alloc.entry.entryNo}: ${dto.reason.trim()}`, ctx);
    return this.getEntry(user, alloc.entryId);
  }

  // ── Party balances ───────────────────────────────────────────────────────

  async partyBalances(user: RequestUser) {
    const entries = await this.prisma.settlementEntry.findMany({ where: { companyId: user.companyId }, include: ENTRY_INCLUDE });
    const positions = partyPositions(entries.map(lite));
    const names = new Map<string, string>();
    for (const e of entries) {
      names.set(e.debtorParty.id, e.debtorParty.name);
      names.set(e.creditorParty.id, e.creditorParty.name);
    }
    const openCount = new Map<string, number>();
    for (const e of entries.map(decorate)) {
      if (e.outstanding <= 0) continue;
      for (const p of [e.debtorPartyId, e.creditorPartyId]) openCount.set(p, (openCount.get(p) ?? 0) + 1);
    }
    return [...positions.values()]
      .map((p) => ({ ...p, partyName: names.get(p.partyId) ?? '', openEntries: openCount.get(p.partyId) ?? 0 }))
      .sort((a, b) => a.partyName.localeCompare(b.partyName));
  }

  async partyStatement(user: RequestUser, partyId: string) {
    const party = await this.prisma.party.findFirst({ where: { id: partyId, companyId: user.companyId }, select: { id: true, name: true, city: true, gstin: true } });
    if (!party) throw new NotFoundException('Party not found');
    const entries = await this.prisma.settlementEntry.findMany({
      where: { companyId: user.companyId, OR: [{ debtorPartyId: partyId }, { creditorPartyId: partyId }] },
      include: ENTRY_INCLUDE,
      orderBy: { createdAt: 'asc' },
    });
    const position = partyPositions(entries.map(lite)).get(partyId) ?? partyPositions([]).get(partyId);
    return { party, position: position ?? null, entries: entries.map(decorate) };
  }

  // ── Hooks for the deals module: a chained contract stays consistent ─────────

  /**
   * Called before a deal is updated. A deal in a chain keeps its parties and
   * material; after a billing change its rate and qty are fixed too. Its deposit
   * may only change while nothing has been recorded against the deposit entry.
   */
  async assertDealEdit(
    before: { id: string; dealNo: string; buyerPartyId: string | null; sellerPartyId: string | null; productId: string | null; rate: Prisma.Decimal; quantity: Prisma.Decimal; deposit: Prisma.Decimal | null },
    next: { buyerPartyId: string | null; sellerPartyId: string | null; productId: string | null; rate: number; quantity: number; deposit: number | null | undefined },
  ) {
    const link = await this.prisma.chainLink.findUnique({
      where: { dealId: before.id },
      include: { chain: { select: { chainNo: true, _count: { select: { revisions: true } } } } },
    });
    if (!link) return;
    const { chainNo } = link.chain;
    if (next.buyerPartyId !== before.buyerPartyId || next.sellerPartyId !== before.sellerPartyId || next.productId !== before.productId) {
      throw new BadRequestException(`${before.dealNo} is in chain ${chainNo}; its buyer, seller and material can't change.`);
    }
    if (link.chain._count.revisions > 0 && (next.rate !== n(before.rate) || next.quantity !== n(before.quantity))) {
      throw new BadRequestException(`${before.dealNo} is in chain ${chainNo}, whose billing has been changed; its rate and quantity are fixed.`);
    }
    if (next.deposit !== undefined && (next.deposit ?? 0) !== n(before.deposit)) {
      const dep = await this.prisma.settlementEntry.findFirst({ where: { dealId: before.id, kind: 'DEPOSIT', cancelledAt: null }, include: ENTRY_INCLUDE });
      if (dep && (dep.allocations.some((a) => !a.voidedAt) || dep.counterAllocations.some((a) => !a.voidedAt) || dep.derived.some((d) => !d.cancelledAt))) {
        throw new BadRequestException(`The deposit on ${before.dealNo} already has payments recorded in settlement (${dep.entryNo}); adjust it there.`);
      }
    }
  }

  /** Called after a deal is updated: keep its DEPOSIT entry in step with the deal's deposit. */
  async syncDealDeposit(user: RequestUser, dealId: string) {
    const deal = await this.prisma.deal.findUnique({ where: { id: dealId }, include: { chainLink: true } });
    if (!deal?.chainLink) return;
    const dep = await this.prisma.settlementEntry.findFirst({ where: { dealId, kind: 'DEPOSIT', cancelledAt: null } });
    const amount = n(deal.deposit);
    await this.prisma.$transaction(async (tx) => {
      if (!dep) {
        if (amount > 0) await this.ensureDepositEntry(user, tx, deal.chainLink!.chainId, deal);
      } else if (amount <= 0) {
        await tx.settlementEntry.update({
          where: { id: dep.id },
          data: { cancelledAt: new Date(), cancelledById: user.id, cancelReason: `Deposit removed from ${deal.dealNo}`, status: 'CANCELLED' },
        });
      } else if (amount !== n(dep.amount) || dep.dueDate?.getTime() !== deal.dueDate?.getTime()) {
        await tx.settlementEntry.update({ where: { id: dep.id }, data: { amount, dueDate: deal.dueDate, updatedById: user.id } });
      }
      await this.refreshChain(tx, deal.chainLink!.chainId);
    });
  }

  async assertDealDeletable(deal: { id: string; dealNo: string }) {
    const link = await this.prisma.chainLink.findUnique({ where: { dealId: deal.id }, include: { chain: { select: { chainNo: true } } } });
    if (link) throw new BadRequestException(`${deal.dealNo} is in chain ${link.chain.chainNo}; it can't be deleted.`);
  }
}
