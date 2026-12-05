import {
  BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit,
} from '@nestjs/common';
import { MailReminder, Prisma, ReminderStopReason } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { RequestUser } from '../common/types/request-user';
import { paymentForDeal } from '../degum/payment';
import { ImapService, ReceivedHeaders } from '../inbox/imap.service';
import { dealTokens, mailHtml, mailText } from '../inbox/inbox.service';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { withDefaults } from '../settings/settings.service';
import {
  CreateDealReminderDto, CreateFollowUpDto, DeadlineKind, ReminderQueryDto, SendReminderDto,
  SnoozeReminderDto, StopReminderDto, UpdateReminderDto,
} from './reminders.dto';

export interface Ctx {
  ipAddress?: string | null;
  userAgent?: string | null;
}

// ═══════════════════════════════════════════════════════════════════════════
//  Email reminders. Nothing here sends mail on its own: the sweep only queues
//  reminders (deadline reminders as their date nears) and stops them when the
//  party replies or the deal changes. A user reviews each due reminder and
//  sends it, as a reply in the original thread.
// ═══════════════════════════════════════════════════════════════════════════

const DAY = 24 * 60 * 60 * 1000;
/** Deadline reminders are auto-queued up to this many days after the date has passed. */
const AUTO_GRACE_DAYS = 3;
/** Replies are looked for at most this far back. */
const REPLY_LOOKBACK_DAYS = 60;

const TEMPLATE_KEY: Record<string, string> = {
  FOLLOW_UP: 'followUp',
  DEAL_PAYMENT: 'paymentDue',
  LIFTING: 'liftingDue',
  DEGUM_PAYMENT: 'degumPaymentDue',
};

const KIND_LABEL: Record<string, string> = {
  FOLLOW_UP: 'follow-up',
  DEAL_PAYMENT: 'payment due',
  LIFTING: 'lifting due',
  DEGUM_PAYMENT: 'degum final payment',
};

const DEAL_INCLUDE = {
  buyerParty: { select: { id: true, name: true, email: true, isSelf: true } },
  sellerParty: { select: { id: true, name: true, email: true, isSelf: true } },
  product: { select: { name: true, code: true } },
  degumDetail: { select: { paymentDueDate: true, duty: true } },
} satisfies Prisma.DealInclude;

type DealRow = Prisma.DealGetPayload<{ include: typeof DEAL_INCLUDE }>;

const LIST_INCLUDE = {
  deal: {
    select: {
      id: true, dealNo: true, quantity: true, rate: true, dueDate: true, liftingDate: true,
      buyerParty: { select: { id: true, name: true, email: true } },
      sellerParty: { select: { id: true, name: true, email: true } },
      product: { select: { name: true } },
    },
  },
  emails: {
    orderBy: { sentAt: 'desc' },
    select: { id: true, sentAt: true, to: true, cc: true, subject: true, body: true, sentById: true },
  },
} satisfies Prisma.MailReminderInclude;

/** "Re: Fwd: Contract Note DL001" → "Contract Note DL001". */
export const baseSubject = (s: string) => s.replace(/^\s*((re|fw|fwd|aw)\s*(\[\d+\])?\s*:\s*)+/i, '').trim();
const normSubject = (s: string) => baseSubject(s).replace(/\s+/g, ' ').toLowerCase();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** A party's email field may hold several addresses. */
const partyEmails = (v?: string | null) =>
  [...new Set(String(v ?? '').split(/[,;\s]+/).map((e) => e.trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)))];

const fill = (tpl: string, vars: Record<string, string>) =>
  tpl.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] != null && vars[k] !== '' ? vars[k] : m));

const fmtDate = (d: Date | null | undefined) =>
  d ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '';
const fmtAmount = (n: number | null | undefined) =>
  n == null ? '' : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const addDays = (d: Date, days: number) => new Date(d.getTime() + days * DAY);
const later = (a: Date, b: Date) => (a > b ? a : b);

export interface Deadline { kind: DeadlineKind; date: Date; amount: number | null }

/** The dates on a deal that can carry a reminder. */
export function deadlinesOf(deal: DealRow): Deadline[] {
  const out: Deadline[] = [];
  if (deal.dueDate) out.push({ kind: 'DEAL_PAYMENT', date: deal.dueDate, amount: Number(deal.rate) * Number(deal.quantity) });
  if (deal.liftingDate) out.push({ kind: 'LIFTING', date: deal.liftingDate, amount: null });
  if (deal.degumDetail?.paymentDueDate) {
    out.push({ kind: 'DEGUM_PAYMENT', date: deal.degumDetail.paymentDueDate, amount: paymentForDeal(deal)?.netPayable ?? null });
  }
  return out;
}

interface Thread {
  messageId: string;
  references: string[];
  subject: string;
  startedAt: Date;
  to: string[];
  cc: string[];
}

export interface SweepStats { at: Date; created: number; updated: number; stopped: number; replied: number; repliesChecked: boolean; error?: string }

@Injectable()
export class RemindersService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RemindersService.name);
  private timer: NodeJS.Timeout | null = null;
  private sweeping: Promise<SweepStats> | null = null;
  private lastSweep: SweepStats | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly imap: ImapService,
    private readonly audit: AuditService,
  ) {}

  // ── The sweep: every REMINDER_SWEEP_MINUTES (default 15; 0 = off) ─────────────
  onModuleInit() {
    const minutes = Number(process.env.REMINDER_SWEEP_MINUTES ?? 15);
    if (!(minutes > 0)) return;
    const run = () => this.sweep().catch((e) => this.logger.error(`Reminder sweep failed: ${e?.message ?? e}`));
    setTimeout(run, 30_000).unref();
    this.timer = setInterval(run, minutes * 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Queues deadline reminders, follows deal changes and stops reminders that got a reply. */
  sweep(companyId?: string): Promise<SweepStats> {
    if (!this.sweeping) {
      this.sweeping = this.runSweep(companyId).finally(() => { this.sweeping = null; });
    }
    return this.sweeping;
  }

  private async runSweep(companyId?: string): Promise<SweepStats> {
    const stats: SweepStats = { at: new Date(), created: 0, updated: 0, stopped: 0, replied: 0, repliesChecked: false };
    const companies = companyId
      ? [companyId]
      : (await this.prisma.company.findMany({ select: { id: true } })).map((c) => c.id);
    for (const c of companies) {
      await this.autoCreate(c, stats);
      await this.followDeals(c, stats);
    }
    try {
      await this.checkReplies(companies, stats);
    } catch (e: any) {
      stats.error = `Replies could not be checked: ${e?.message ?? e}`;
      this.logger.warn(stats.error);
    }
    this.lastSweep = stats;
    return stats;
  }

  private async config(companyId: string) {
    const rows = await this.prisma.setting.findMany({ where: { companyId, key: { in: ['reminders', 'templates'] } } });
    const get = (k: string) => withDefaults(k, rows.find((r) => r.key === k)?.value);
    const rem = get('reminders');
    return {
      autoCreate: rem.autoCreate !== false,
      leadDays: Math.max(0, Number(rem.leadDays ?? 1)),
      intervalDays: Math.max(1, Number(rem.intervalDays ?? 2)),
      maxCount: Math.max(1, Number(rem.maxCount ?? 3)),
      templates: get('templates') as Record<string, { subject?: string; body?: string }>,
    };
  }

  /** Deadlines that are near (or just passed) get a reminder queued, once per deal and kind. */
  private async autoCreate(companyId: string, stats: SweepStats) {
    const cfg = await this.config(companyId);
    if (!cfg.autoCreate) return;
    const now = new Date();
    const window = { gte: addDays(now, -AUTO_GRACE_DAYS), lte: addDays(now, cfg.leadDays) };
    const deals = await this.prisma.deal.findMany({
      where: {
        companyId, deletedAt: null,
        buyerParty: { isSelf: false }, // our own purchases: nobody to remind
        OR: [{ dueDate: window }, { liftingDate: window }, { degumDetail: { paymentDueDate: window } }],
      },
      include: { ...DEAL_INCLUDE, mailReminders: { select: { kind: true } } },
      take: 500,
    });
    for (const deal of deals) {
      for (const d of deadlinesOf(deal)) {
        if (d.date < window.gte || d.date > window.lte) continue;
        if (deal.mailReminders.some((r) => r.kind === d.kind)) continue; // already reminded, or cleared
        await this.createDeadline(companyId, null, deal, d, {}, null, true);
        stats.created++;
      }
    }
  }

  /** Active deadline reminders follow their deal: a moved date, a removed date or a deleted deal. */
  private async followDeals(companyId: string, stats: SweepStats) {
    const cfg = await this.config(companyId);
    const rows = await this.prisma.mailReminder.findMany({
      where: { companyId, status: 'ACTIVE', kind: { not: 'FOLLOW_UP' }, dealId: { not: null } },
      include: { deal: { include: DEAL_INCLUDE } },
    });
    const now = new Date();
    for (const r of rows) {
      const deal = r.deal!;
      if (deal.deletedAt) {
        await this.close(r.id, 'DEAL_REMOVED', `Deal ${deal.dealNo} was deleted.`, null);
        stats.stopped++;
        continue;
      }
      const d = deadlinesOf(deal).find((x) => x.kind === r.kind);
      if (!d) {
        await this.close(r.id, 'CLEARED', 'The due date was removed from the deal.', null);
        stats.stopped++;
      } else if (d.date.getTime() !== r.deadline?.getTime()) {
        await this.prisma.mailReminder.update({
          where: { id: r.id },
          data: {
            deadline: d.date,
            ...(r.sentCount === 0 ? { nextDueAt: later(addDays(d.date, -cfg.leadDays), now) } : {}),
          },
        });
        stats.updated++;
      }
    }
  }

  /** Stops every active reminder whose thread got an answer from the party. */
  private async checkReplies(companies: string[], stats: SweepStats) {
    if (!this.imap.isConfigured) return;
    const rows = await this.prisma.mailReminder.findMany({
      where: {
        companyId: { in: companies }, status: 'ACTIVE',
        threadStartedAt: { not: null }, NOT: { threadReferences: { isEmpty: true } },
      },
    });
    if (!rows.length) return;
    const oldest = rows.reduce((m, r) => (r.threadStartedAt! < m ? r.threadStartedAt! : m), new Date());
    const since = later(oldest, addDays(new Date(), -REPLY_LOOKBACK_DAYS));
    const received = await this.imap.receivedSince(since);
    stats.repliesChecked = true;
    for (const r of rows) {
      const hit = findReply(r, received, this.imap.address);
      if (!hit) continue;
      await this.prisma.mailReminder.update({
        where: { id: r.id },
        data: {
          status: 'STOPPED', stopReason: 'REPLIED', stoppedAt: new Date(),
          repliedAt: hit.date ? new Date(hit.date) : new Date(), replyFrom: hit.from[0] ?? null, replySubject: hit.subject,
        },
      });
      await this.audit.record({
        companyId: r.companyId, action: 'UPDATE', entityType: 'MailReminder', entityId: r.id,
        summary: `Reminder "${r.subject}" stopped: ${hit.from[0] ?? 'the party'} replied`,
      });
      stats.replied++;
    }
    await this.prisma.mailReminder.updateMany({
      where: { id: { in: rows.map((r) => r.id) }, status: 'ACTIVE' },
      data: { lastCheckedAt: new Date() },
    });
  }

  // ── Reading ─────────────────────────────────────────────────────────────────
  async status(user: RequestUser) {
    const now = new Date();
    const [due, active] = await Promise.all([
      this.prisma.mailReminder.count({ where: { companyId: user.companyId, status: 'ACTIVE', nextDueAt: { lte: now } } }),
      this.prisma.mailReminder.count({ where: { companyId: user.companyId, status: 'ACTIVE' } }),
    ]);
    return {
      due, active,
      canSend: this.mail.isConfigured,
      repliesTracked: this.imap.isConfigured,
      lastSweep: this.lastSweep,
    };
  }

  async list(user: RequestUser, q: ReminderQueryDto) {
    const now = new Date();
    const where: Prisma.MailReminderWhereInput = {
      companyId: user.companyId,
      ...(q.dealId ? { dealId: q.dealId } : {}),
      ...(q.kind ? { kind: q.kind } : {}),
      ...(q.view === 'due' ? { status: 'ACTIVE', nextDueAt: { lte: now } }
        : q.view === 'active' ? { status: 'ACTIVE' }
          : q.view === 'closed' ? { status: { in: ['STOPPED', 'COMPLETED'] } } : {}),
    };
    const rows = await this.prisma.mailReminder.findMany({
      where,
      include: LIST_INCLUDE,
      orderBy: q.view === 'closed' ? { updatedAt: 'desc' } : [{ nextDueAt: 'asc' }, { createdAt: 'asc' }],
      take: 500,
    });
    return rows.map((r) => present(r, now));
  }

  /** A deal's dates, who would be reminded, the thread a reminder would reply in, and its reminders. */
  async forDeal(user: RequestUser, dealId: string) {
    const deal = await this.deal(user.companyId, dealId);
    const cfg = await this.config(user.companyId);
    const thread = await this.dealThread(user.companyId, deal, true);
    const reminders = await this.prisma.mailReminder.findMany({
      where: { companyId: user.companyId, dealId },
      include: LIST_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
    const now = new Date();
    return {
      deal: { id: deal.id, dealNo: deal.dealNo, buyer: deal.buyerParty, seller: deal.sellerParty },
      deadlines: deadlinesOf(deal).map((d) => {
        const draft = this.draft(cfg, deal, d, thread);
        return { ...d, ...draft, nextDueAt: later(addDays(d.date, -cfg.leadDays), now) };
      }),
      thread: thread && { subject: thread.subject, startedAt: thread.startedAt, to: thread.to },
      defaults: { intervalDays: cfg.intervalDays, maxCount: cfg.maxCount, leadDays: cfg.leadDays },
      reminders: reminders.map((r) => present(r, now)),
    };
  }

  // ── Creating ────────────────────────────────────────────────────────────────
  async createForDeal(user: RequestUser, dealId: string, dto: CreateDealReminderDto, ctx: Ctx) {
    const deal = await this.deal(user.companyId, dealId);
    const d = deadlinesOf(deal).find((x) => x.kind === dto.kind);
    if (!d) throw new BadRequestException(`Deal ${deal.dealNo} has no ${KIND_LABEL[dto.kind]} date.`);
    const open = await this.prisma.mailReminder.findFirst({
      where: { companyId: user.companyId, dealId, kind: dto.kind, status: 'ACTIVE' },
    });
    if (open) throw new BadRequestException(`Deal ${deal.dealNo} already has an active ${KIND_LABEL[dto.kind]} reminder.`);
    const r = await this.createDeadline(user.companyId, user.id, deal, d, dto, ctx, false);
    return this.one(user, r.id);
  }

  private async createDeadline(
    companyId: string, userId: string | null, deal: DealRow, d: Deadline,
    dto: Partial<CreateDealReminderDto>, ctx: Ctx | null, auto: boolean,
  ) {
    const cfg = await this.config(companyId);
    const thread = await this.dealThread(companyId, deal, !auto);
    const draft = this.draft(cfg, deal, d, thread);
    const now = new Date();
    const r = await this.prisma.mailReminder.create({
      data: {
        companyId, kind: d.kind, dealId: deal.id, auto,
        to: dto.to?.length ? dto.to : draft.to,
        cc: dto.cc ?? [],
        subject: draft.subject,
        message: dto.message?.trim() || draft.message,
        threadMessageId: thread?.messageId ?? null,
        threadReferences: thread?.references ?? [],
        threadStartedAt: thread?.startedAt ?? null,
        deadline: d.date,
        intervalDays: dto.intervalDays ?? cfg.intervalDays,
        maxCount: dto.maxCount ?? cfg.maxCount,
        nextDueAt: dto.nextDueAt ? new Date(dto.nextDueAt) : later(addDays(d.date, -cfg.leadDays), now),
        createdById: userId,
      },
    });
    await this.audit.record({
      companyId, actorId: userId, action: 'CREATE', entityType: 'MailReminder', entityId: r.id,
      summary: `${auto ? 'Queued' : 'Created'} ${KIND_LABEL[d.kind]} reminder for ${deal.dealNo} (due ${fmtDate(d.date)})`,
      ...(ctx ?? {}),
    });
    return r;
  }

  /** Default recipients, subject and text of a deadline reminder. */
  private draft(cfg: Awaited<ReturnType<RemindersService['config']>>, deal: DealRow, d: Deadline, thread: Thread | null) {
    const tpl = cfg.templates[TEMPLATE_KEY[d.kind]] ?? {};
    const vars = {
      party: deal.buyerParty?.name ?? 'Sir/Madam',
      dealNo: deal.manualNoteNo ? `${deal.dealNo} (${deal.manualNoteNo})` : deal.dealNo,
      amount: fmtAmount(d.amount),
      dueDate: fmtDate(d.date),
      material: deal.product?.name ?? deal.product?.code ?? '',
      quantity: Number(deal.quantity).toLocaleString('en-IN', { maximumFractionDigits: 3 }),
      deposit: fmtAmount(deal.deposit == null ? null : Number(deal.deposit)),
    };
    const buyer = partyEmails(deal.buyerParty?.email);
    return {
      to: buyer.length ? buyer : (thread?.to ?? []),
      subject: thread?.subject ?? baseSubject(fill(tpl.subject || `Reminder — {dealNo}`, vars)),
      message: fill(tpl.body || 'Dear {party}, this is a reminder for {dealNo}, due on {dueDate}.', vars),
    };
  }

  async createFollowUp(user: RequestUser, dto: CreateFollowUpDto, ctx: Ctx) {
    const cfg = await this.config(user.companyId);
    let thread: Thread;
    let dealId: string | null = null;
    let source: { folder: string; uid: number } | null = null;

    if (dto.emailLogId) {
      const log = await this.prisma.emailLog.findFirst({ where: { id: dto.emailLogId, companyId: user.companyId } });
      if (!log) throw new NotFoundException('Email not found.');
      if (!log.messageId) throw new BadRequestException('That email has no Message-ID, so a reminder cannot reply in its thread.');
      thread = {
        messageId: log.messageId, references: [log.inReplyTo, log.messageId].filter((x): x is string => !!x),
        subject: baseSubject(log.subject), startedAt: log.sentAt, to: log.to, cc: log.cc,
      };
      dealId = log.dealId;
    } else {
      if (!dto.folder || !dto.uid) throw new BadRequestException('Pick the email to follow up.');
      const m = await this.imap.get(dto.folder, dto.uid);
      if (!m.messageId) throw new BadRequestException('That email has no Message-ID, so a reminder cannot reply in its thread.');
      const own = this.imap.address;
      const people = (list: { address: string }[]) => list.map((a) => a.address).filter((a) => a && a !== own);
      // A sent email is followed up with its recipients; a received one with its sender.
      const to = dto.folder === 'sent' ? people(m.to) : people(m.replyTo.length ? m.replyTo : m.from);
      thread = {
        messageId: m.messageId, references: [...m.references, m.messageId],
        subject: baseSubject(m.subject), startedAt: m.date ? new Date(m.date) : new Date(),
        to, cc: dto.folder === 'sent' ? people(m.cc) : [],
      };
      source = { folder: dto.folder, uid: dto.uid };
      const tokens = dealTokens(m.subject);
      if (tokens.length) {
        const deal = await this.prisma.deal.findFirst({
          where: { companyId: user.companyId, deletedAt: null, dealNo: { in: tokens } }, select: { id: true },
        });
        dealId = deal?.id ?? null;
      }
    }

    const open = await this.prisma.mailReminder.findFirst({
      where: { companyId: user.companyId, status: 'ACTIVE', kind: 'FOLLOW_UP', threadReferences: { has: thread.messageId } },
    });
    if (open) throw new BadRequestException('This email already has an active follow-up reminder.');

    const interval = dto.intervalDays ?? cfg.intervalDays;
    const tpl = cfg.templates.followUp ?? {};
    const r = await this.prisma.mailReminder.create({
      data: {
        companyId: user.companyId, kind: 'FOLLOW_UP', dealId,
        to: dto.to?.length ? dto.to : thread.to,
        cc: dto.cc ?? thread.cc,
        subject: thread.subject || '(no subject)',
        message: dto.message?.trim() || fill(tpl.body || 'This is a gentle reminder regarding our email below.', { subject: thread.subject }),
        threadMessageId: thread.messageId,
        threadReferences: [...new Set(thread.references)],
        threadStartedAt: thread.startedAt,
        sourceFolder: source?.folder ?? null,
        sourceUid: source?.uid ?? null,
        intervalDays: interval,
        maxCount: dto.maxCount ?? cfg.maxCount,
        nextDueAt: dto.nextDueAt ? new Date(dto.nextDueAt) : later(addDays(thread.startedAt, interval), new Date()),
        createdById: user.id,
      },
    });
    await this.audit.record({
      companyId: user.companyId, actorId: user.id, action: 'CREATE', entityType: 'MailReminder', entityId: r.id,
      summary: `Follow-up reminder on "${r.subject}" every ${r.intervalDays} day(s), up to ${r.maxCount}`, ...ctx,
    });
    return this.one(user, r.id);
  }

  // ── Changing ────────────────────────────────────────────────────────────────
  async update(user: RequestUser, id: string, dto: UpdateReminderDto, ctx: Ctx) {
    const r = await this.active(user, id);
    const data: Prisma.MailReminderUpdateInput = { updatedById: user.id };
    if (dto.to) data.to = dto.to;
    if (dto.cc) data.cc = dto.cc;
    if (dto.message?.trim()) data.message = dto.message.trim();
    if (dto.subject?.trim()) {
      if (r.threadMessageId) throw new BadRequestException('The subject follows the email thread and cannot be changed.');
      data.subject = baseSubject(dto.subject);
    }
    if (dto.intervalDays) data.intervalDays = dto.intervalDays;
    if (dto.maxCount) {
      if (dto.maxCount < r.sentCount) throw new BadRequestException(`${r.sentCount} reminder(s) were already sent.`);
      data.maxCount = dto.maxCount;
    }
    if (dto.nextDueAt) data.nextDueAt = new Date(dto.nextDueAt);
    await this.prisma.mailReminder.update({ where: { id }, data });
    await this.audit.record({
      companyId: user.companyId, actorId: user.id, action: 'UPDATE', entityType: 'MailReminder', entityId: id,
      summary: `Edited reminder "${r.subject}"`, diff: { ...dto }, ...ctx,
    });
    return this.one(user, id);
  }

  async snooze(user: RequestUser, id: string, dto: SnoozeReminderDto, ctx: Ctx) {
    const r = await this.active(user, id);
    const nextDueAt = addDays(new Date(), dto.days);
    await this.prisma.mailReminder.update({ where: { id }, data: { nextDueAt, updatedById: user.id } });
    await this.audit.record({
      companyId: user.companyId, actorId: user.id, action: 'UPDATE', entityType: 'MailReminder', entityId: id,
      summary: `Snoozed reminder "${r.subject}" for ${dto.days} day(s)`, ...ctx,
    });
    return this.one(user, id);
  }

  async stop(user: RequestUser, id: string, dto: StopReminderDto, ctx: Ctx) {
    const r = await this.active(user, id);
    await this.close(id, dto.reason, dto.note?.trim() || null, user.id);
    await this.audit.record({
      companyId: user.companyId, actorId: user.id, action: 'UPDATE', entityType: 'MailReminder', entityId: id,
      summary: `${dto.reason === 'CLEARED' ? 'Marked cleared' : 'Stopped'}: reminder "${r.subject}"`, diff: { ...dto }, ...ctx,
    });
    return this.one(user, id);
  }

  async resume(user: RequestUser, id: string, ctx: Ctx) {
    const r = await this.find(user, id);
    if (r.status === 'ACTIVE') return this.one(user, id);
    if (r.dealId && r.kind !== 'FOLLOW_UP') {
      const open = await this.prisma.mailReminder.findFirst({
        where: { companyId: user.companyId, dealId: r.dealId, kind: r.kind, status: 'ACTIVE' },
      });
      if (open) throw new BadRequestException('This deal already has an active reminder of this kind.');
    }
    await this.prisma.mailReminder.update({
      where: { id },
      data: {
        status: 'ACTIVE', stopReason: null, stopNote: null, stoppedAt: null, stoppedById: null,
        repliedAt: null, replyFrom: null, replySubject: null,
        maxCount: Math.max(r.maxCount, r.sentCount + 1),
        nextDueAt: later(r.nextDueAt, new Date()),
        // A resumed thread is only checked for replies that arrive from now on.
        ...(r.threadStartedAt ? { threadStartedAt: new Date() } : {}),
        updatedById: user.id,
      },
    });
    await this.audit.record({
      companyId: user.companyId, actorId: user.id, action: 'UPDATE', entityType: 'MailReminder', entityId: id,
      summary: `Resumed reminder "${r.subject}"`, ...ctx,
    });
    return this.one(user, id);
  }

  /** Sends one reminder as approved by the user, as a reply in its thread. */
  async send(user: RequestUser, id: string, dto: SendReminderDto, ctx: Ctx) {
    const r = await this.active(user, id);
    let thread = r.threadMessageId
      ? { messageId: r.threadMessageId, references: r.threadReferences, subject: r.subject, startedAt: r.threadStartedAt }
      : null;
    if (!thread && r.dealId) {
      // Queued before the contract note was emailed, or found in Sent only now.
      const deal = await this.deal(user.companyId, r.dealId);
      const t = await this.dealThread(user.companyId, deal, true);
      if (t) thread = t;
    }
    const cc = (dto.cc ?? []).filter((e) => !dto.to.includes(e));
    const message = dto.message?.trim() || r.message;
    const base = thread?.subject ?? (dto.subject?.trim() ? baseSubject(dto.subject) : r.subject);
    const subject = thread ? `Re: ${base}` : dto.subject?.trim() || base;

    const { messageId } = await this.mail.send({
      to: dto.to, cc, subject,
      html: mailHtml(message), text: mailText(message),
      inReplyTo: thread?.messageId,
      references: thread?.references,
    });

    const now = new Date();
    const sentCount = r.sentCount + 1;
    const done = sentCount >= r.maxCount;
    const refs = [...new Set([...(thread?.references ?? []), ...(messageId ? [messageId] : [])])];
    await this.prisma.$transaction([
      this.prisma.emailLog.create({
        data: {
          companyId: user.companyId, kind: 'REMINDER', dealId: r.dealId, reminderId: r.id,
          messageId, inReplyTo: thread?.messageId ?? null, subject, to: dto.to, cc, body: message, sentById: user.id,
        },
      }),
      this.prisma.mailReminder.update({
        where: { id },
        data: {
          to: dto.to, cc, message, subject: base,
          sentCount, lastSentAt: now,
          threadMessageId: messageId ?? thread?.messageId ?? null,
          threadReferences: refs,
          threadStartedAt: thread?.startedAt ?? now,
          nextDueAt: addDays(now, r.intervalDays),
          ...(done ? { status: 'COMPLETED', stopReason: 'MAX_REACHED', stoppedAt: now } : {}),
          updatedById: user.id,
        },
      }),
    ]);
    await this.audit.record({
      companyId: user.companyId, actorId: user.id, action: 'EXPORT', entityType: 'Email', entityId: id,
      summary: `Sent reminder ${sentCount}/${r.maxCount} "${subject}" to ${[...dto.to, ...cc].join(', ')}`,
      diff: { to: dto.to, cc, subject }, ...ctx,
    });
    return this.one(user, id);
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────
  private async deal(companyId: string, id: string) {
    const deal = await this.prisma.deal.findFirst({ where: { id, companyId, deletedAt: null }, include: DEAL_INCLUDE });
    if (!deal) throw new NotFoundException('Deal not found.');
    return deal;
  }

  /**
   * The email a deal's reminders reply to: its latest contract note, else the
   * latest email the app sent about it, else (when `searchMailbox`) the newest
   * email in Sent whose subject carries the deal number.
   */
  private async dealThread(companyId: string, deal: DealRow, searchMailbox: boolean): Promise<Thread | null> {
    const base = { companyId, dealId: deal.id, messageId: { not: null } };
    const log =
      (await this.prisma.emailLog.findFirst({ where: { ...base, kind: 'CONTRACT_NOTE' }, orderBy: { sentAt: 'desc' } })) ??
      (await this.prisma.emailLog.findFirst({ where: { ...base, kind: { in: ['COMPOSE', 'REPLY'] } }, orderBy: { sentAt: 'desc' } }));
    if (log) {
      return {
        messageId: log.messageId!, references: [log.inReplyTo, log.messageId].filter((x): x is string => !!x),
        subject: baseSubject(log.subject), startedAt: log.sentAt, to: log.to, cc: log.cc,
      };
    }
    if (!searchMailbox || !this.imap.isConfigured) return null;
    try {
      const { items } = await this.imap.list('sent', 1, 10, deal.dealNo);
      const hit = items.find((m) => dealTokens(m.subject).includes(deal.dealNo.toUpperCase()));
      if (!hit) return null;
      const m = await this.imap.get('sent', hit.uid);
      if (!m.messageId) return null;
      const own = this.imap.address;
      return {
        messageId: m.messageId, references: [...m.references, m.messageId],
        subject: baseSubject(m.subject), startedAt: m.date ? new Date(m.date) : new Date(),
        to: m.to.map((a) => a.address).filter((a) => a !== own), cc: m.cc.map((a) => a.address).filter((a) => a !== own),
      };
    } catch (e: any) {
      this.logger.warn(`Sent folder lookup for ${deal.dealNo} failed: ${e?.message ?? e}`);
      return null;
    }
  }

  private async find(user: RequestUser, id: string) {
    const r = await this.prisma.mailReminder.findFirst({ where: { id, companyId: user.companyId } });
    if (!r) throw new NotFoundException('Reminder not found.');
    return r;
  }

  private async active(user: RequestUser, id: string) {
    const r = await this.find(user, id);
    if (r.status !== 'ACTIVE') throw new BadRequestException('This reminder is no longer active.');
    return r;
  }

  private close(id: string, reason: ReminderStopReason, note: string | null, userId: string | null) {
    return this.prisma.mailReminder.update({
      where: { id },
      data: { status: 'STOPPED', stopReason: reason, stopNote: note, stoppedAt: new Date(), stoppedById: userId },
    });
  }

  private async one(user: RequestUser, id: string) {
    const r = await this.prisma.mailReminder.findFirst({ where: { id, companyId: user.companyId }, include: LIST_INCLUDE });
    if (!r) throw new NotFoundException('Reminder not found.');
    return present(r, new Date());
  }
}

function present(r: Prisma.MailReminderGetPayload<{ include: typeof LIST_INCLUDE }>, now: Date) {
  return {
    ...r,
    due: r.status === 'ACTIVE' && r.nextDueAt <= now,
    threaded: !!r.threadMessageId,
  };
}

/** An Inbox email that answers the reminder's thread: by its headers, or same subject from a recipient. */
export function findReply(
  r: Pick<MailReminder, 'threadReferences' | 'threadStartedAt' | 'subject' | 'to' | 'cc'>,
  received: ReceivedHeaders[], ownAddress: string,
): ReceivedHeaders | null {
  const refs = new Set(r.threadReferences);
  const people = new Set([...r.to, ...r.cc].map((e) => e.toLowerCase()));
  const subject = normSubject(r.subject);
  const after = r.threadStartedAt?.getTime() ?? 0;
  return received.find((m) => {
    if (m.messageId && refs.has(m.messageId)) return false; // one of ours
    if (ownAddress && m.from.includes(ownAddress)) return false;
    if (m.date && new Date(m.date).getTime() <= after) return false;
    const inThread = (m.inReplyTo && refs.has(m.inReplyTo)) || m.references.some((x) => refs.has(x));
    return inThread || (!!subject && normSubject(m.subject) === subject && m.from.some((f) => people.has(f)));
  }) ?? null;
}
