'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellPlus, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Modal } from '@/components/ui/modal';
import { apiGet, apiPost } from '@/lib/api';
import { useAuth } from '@/lib/auth-store';
import { formatDate } from '@/lib/format';
import {
  daysTo, type DealDeadline, type DealReminders, fromDateInput, REMINDER_KIND_COLOR, REMINDER_KIND_LABEL,
  reminderError, toDateInput,
} from '@/lib/reminders';
import { ReminderActionModal, type ReminderAction } from './reminder-action-modal';
import { RemindersTable } from './reminders-table';

const money = (n: number | null) => (n == null ? '' : `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

/** Sets up a reminder for one of the deal's dates. */
function DeadlineRow({ dealId, d, defaults, hasActive, onCreated }: {
  dealId: string;
  d: DealDeadline;
  defaults: DealReminders['defaults'];
  hasActive: boolean;
  onCreated: (msg: string) => void;
}) {
  const canSend = useAuth((s) => s.can('mail:send'));
  const [open, setOpen] = useState(false);
  const [every, setEvery] = useState(String(defaults.intervalDays));
  const [max, setMax] = useState(String(defaults.maxCount));
  const [first, setFirst] = useState(toDateInput(d.nextDueAt));
  const left = daysTo(d.date);

  const create = useMutation({
    mutationFn: () => apiPost(`/reminders/deal/${dealId}`, {
      kind: d.kind, intervalDays: Number(every), maxCount: Number(max), nextDueAt: fromDateInput(first),
    }),
    onSuccess: () => { setOpen(false); onCreated(`${REMINDER_KIND_LABEL[d.kind]} reminder set from ${formatDate(fromDateInput(first))}.`); },
  });

  return (
    <div className="rounded-md border border-border p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge color={REMINDER_KIND_COLOR[d.kind]}>{REMINDER_KIND_LABEL[d.kind]}</Badge>
        <span className="font-medium">{formatDate(d.date)}</span>
        {left != null && (
          <span className={left < 0 ? 'text-destructive' : 'text-muted-foreground'}>
            {left === 0 ? 'today' : left < 0 ? `${-left} day(s) ago` : `in ${left} day(s)`}
          </span>
        )}
        {d.amount != null && <span className="text-muted-foreground">· {money(d.amount)}</span>}
        <span className="ml-auto">
          {hasActive ? <span className="text-xs text-muted-foreground">Reminder active</span>
            : canSend && !open && <Button size="sm" variant="outline" onClick={() => setOpen(true)}><BellPlus className="size-4" /> Set reminder</Button>}
        </span>
      </div>
      {open && (
        <div className="mt-3 space-y-3 border-t border-border pt-3">
          <p className="text-xs text-muted-foreground">
            To <span className="font-medium text-foreground">{d.to.join(', ') || 'nobody yet: no email on file'}</span>.
            Subject “{d.subject}”. You can change the recipients and text before each send.
          </p>
          <p className="whitespace-pre-line rounded bg-muted/40 p-2 text-xs">{d.message}</p>
          <div className="grid grid-cols-3 gap-2">
            <div className="space-y-1"><Label className="text-xs">First reminder on</Label>
              <Input type="date" value={first} onChange={(e) => setFirst(e.target.value)} /></div>
            <div className="space-y-1"><Label className="text-xs">Then every (days)</Label>
              <Input type="number" min={1} max={60} value={every} onChange={(e) => setEvery(e.target.value)} /></div>
            <div className="space-y-1"><Label className="text-xs">At most</Label>
              <Input type="number" min={1} max={20} value={max} onChange={(e) => setMax(e.target.value)} /></div>
          </div>
          {create.isError && <p className="text-sm text-destructive">{reminderError(create.error)}</p>}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button size="sm" disabled={create.isPending || !first || !(Number(every) >= 1) || !(Number(max) >= 1)} onClick={() => create.mutate()}>
              {create.isPending && <Loader2 className="size-4 animate-spin" />} Set reminder
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** A deal's dates and reminders: set new ones, send, snooze or clear existing ones. */
export function DealRemindersModal({ dealId, dealNo, onClose }: { dealId: string | null; dealNo?: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [action, setAction] = useState<ReminderAction | null>(null);
  const [notice, setNotice] = useState('');
  const q = useQuery({
    queryKey: ['reminders', 'deal', dealId],
    queryFn: () => apiGet<DealReminders>(`/reminders/deal/${dealId}`),
    enabled: !!dealId,
  });
  if (!dealId) return null;

  const done = (msg: string) => {
    setAction(null);
    setNotice(msg);
    qc.invalidateQueries({ queryKey: ['reminders'] });
  };
  const data = q.data;
  const close = () => { setNotice(''); onClose(); };

  return (
    <>
      <Modal open wide onClose={close} title={`Reminders · ${data?.deal.dealNo ?? dealNo ?? ''}`}>
        {q.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {q.isError && <p className="text-sm text-destructive">{reminderError(q.error)}</p>}
        {data && (
          <div className="space-y-4">
            {notice && <p className="rounded-md bg-green-50 px-3 py-2 text-sm text-green-700 dark:bg-green-950/30 dark:text-green-400">{notice}</p>}
            <p className="text-xs text-muted-foreground">
              {data.thread
                ? <>Reminders reply in the thread “{data.thread.subject}”, sent {formatDate(data.thread.startedAt)}.</>
                : <>No email about this deal yet. Email the contract note first to keep reminders in its thread.</>}
              {' '}Deadline reminders are also queued on their own {data.defaults.leadDays} day(s) before the date. Nothing is sent until someone reviews it.
            </p>

            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase text-muted-foreground">Deadlines</p>
              {!data.deadlines.length && <p className="text-sm text-muted-foreground">This deal has no payment, lifting or degum payment date.</p>}
              {data.deadlines.map((d) => (
                <DeadlineRow
                  key={d.kind}
                  dealId={dealId}
                  d={d}
                  defaults={data.defaults}
                  hasActive={data.reminders.some((r) => r.kind === d.kind && r.status === 'ACTIVE')}
                  onCreated={done}
                />
              ))}
            </div>

            {data.reminders.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-semibold uppercase text-muted-foreground">Reminders on this deal</p>
                <RemindersTable rows={data.reminders} onAction={setAction} compact />
              </div>
            )}
          </div>
        )}
      </Modal>
      <ReminderActionModal action={action} onClose={() => setAction(null)} onDone={done} />
    </>
  );
}
