// Email reminders — types and labels shared by the Reminders page, the deal
// dialog and the Mail page. The API never sends on its own: due reminders wait
// for a user to review and send them.

export type ReminderKind = 'FOLLOW_UP' | 'DEAL_PAYMENT' | 'LIFTING' | 'DEGUM_PAYMENT';
export type DeadlineKind = Exclude<ReminderKind, 'FOLLOW_UP'>;
export type ReminderStatus = 'ACTIVE' | 'STOPPED' | 'COMPLETED';

interface PartyRef { id: string; name: string; email: string | null }

export interface ReminderEmail {
  id: string; sentAt: string; to: string[]; cc: string[]; subject: string; body: string | null;
}

export interface Reminder {
  id: string;
  kind: ReminderKind;
  status: ReminderStatus;
  stopReason: 'REPLIED' | 'CLEARED' | 'MANUAL' | 'DEAL_REMOVED' | 'MAX_REACHED' | null;
  stopNote: string | null;
  stoppedAt: string | null;
  auto: boolean;
  to: string[];
  cc: string[];
  subject: string;
  message: string;
  threaded: boolean;
  threadStartedAt: string | null;
  deadline: string | null;
  intervalDays: number;
  maxCount: number;
  sentCount: number;
  nextDueAt: string;
  lastSentAt: string | null;
  lastCheckedAt: string | null;
  repliedAt: string | null;
  replyFrom: string | null;
  replySubject: string | null;
  createdAt: string;
  due: boolean;
  deal: {
    id: string; dealNo: string; quantity: string; rate: string;
    buyerParty: PartyRef | null; sellerParty: PartyRef | null; product: { name: string } | null;
  } | null;
  emails: ReminderEmail[];
}

export interface ReminderStatusInfo {
  due: number;
  active: number;
  canSend: boolean;
  repliesTracked: boolean;
  lastSweep: { at: string; created: number; replied: number; stopped: number; error?: string } | null;
}

export interface DealDeadline {
  kind: DeadlineKind; date: string; amount: number | null;
  to: string[]; subject: string; message: string; nextDueAt: string;
}

export interface DealReminders {
  deal: { id: string; dealNo: string; buyer: PartyRef | null; seller: PartyRef | null };
  deadlines: DealDeadline[];
  thread: { subject: string; startedAt: string; to: string[] } | null;
  defaults: { intervalDays: number; maxCount: number; leadDays: number };
  reminders: Reminder[];
}

export const REMINDER_KIND_LABEL: Record<ReminderKind, string> = {
  FOLLOW_UP: 'No reply',
  DEAL_PAYMENT: 'Payment due',
  LIFTING: 'Lifting due',
  DEGUM_PAYMENT: 'Degum final payment',
};

export const REMINDER_KIND_COLOR: Record<ReminderKind, string> = {
  FOLLOW_UP: '#475569',
  DEAL_PAYMENT: '#b45309',
  LIFTING: '#0369a1',
  DEGUM_PAYMENT: '#7c3aed',
};

export const STOP_LABEL: Record<NonNullable<Reminder['stopReason']>, string> = {
  REPLIED: 'Replied',
  CLEARED: 'Cleared',
  MANUAL: 'Stopped',
  DEAL_REMOVED: 'Deal deleted',
  MAX_REACHED: 'All sent',
};

export const reminderError = (e: unknown): string => {
  const m = (e as any)?.response?.data?.message ?? (e as any)?.message ?? 'Something went wrong.';
  return Array.isArray(m) ? m.join(' ') : String(m);
};

/** "Due today", "Overdue 2 days", "In 3 days". */
export function dueText(r: Pick<Reminder, 'nextDueAt' | 'status'>): string {
  if (r.status !== 'ACTIVE') return '—';
  const days = Math.round((startOfDay(new Date(r.nextDueAt)) - startOfDay(new Date())) / 86_400_000);
  if (days === 0) return 'Due today';
  if (days < 0) return `Due ${-days} day${days === -1 ? '' : 's'} ago`;
  return `In ${days} day${days === 1 ? '' : 's'}`;
}

/** Days from today to a deadline: negative = passed. */
export function daysTo(date: string | null): number | null {
  if (!date) return null;
  return Math.round((startOfDay(new Date(date)) - startOfDay(new Date())) / 86_400_000);
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

export const toDateInput = (v: string | Date) => {
  const d = new Date(v);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** A yyyy-mm-dd picked in the browser, as that local day at 9 am. */
export const fromDateInput = (v: string) => new Date(`${v}T09:00:00`).toISOString();
