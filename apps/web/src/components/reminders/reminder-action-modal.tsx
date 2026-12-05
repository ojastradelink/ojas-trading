'use client';

import { useMutation } from '@tanstack/react-query';
import { Loader2, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { EmailList } from '@/components/email-list';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { apiPatch, apiPost } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';
import {
  fromDateInput, type Reminder, REMINDER_KIND_COLOR, REMINDER_KIND_LABEL, reminderError, toDateInput,
} from '@/lib/reminders';

export type ReminderAction =
  | { type: 'send'; reminder: Reminder }
  | { type: 'edit'; reminder: Reminder }
  | { type: 'snooze'; reminder: Reminder }
  | { type: 'stop'; reminder: Reminder; reason: 'CLEARED' | 'MANUAL' }
  | { type: 'resume'; reminder: Reminder };

const TITLE: Record<ReminderAction['type'], string> = {
  send: 'Review and send reminder',
  edit: 'Edit reminder',
  snooze: 'Snooze reminder',
  stop: 'Stop reminder',
  resume: 'Resume reminder',
};

/** Who / what / which thread, at the top of every reminder dialog. */
export function ReminderSummary({ r }: { r: Reminder }) {
  return (
    <div className="space-y-1 rounded-md border border-border bg-muted/30 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge color={REMINDER_KIND_COLOR[r.kind]}>{REMINDER_KIND_LABEL[r.kind]}</Badge>
        {r.deal && <span className="font-medium">{r.deal.dealNo}</span>}
        {r.deal?.buyerParty && <span className="text-muted-foreground">· {r.deal.buyerParty.name}</span>}
        {r.deadline && <span className="text-muted-foreground">· due {formatDate(r.deadline)}</span>}
      </div>
      <p className="text-xs text-muted-foreground">
        {r.threaded
          ? <>Goes out as a reply in the thread <span className="font-medium text-foreground">“{r.subject}”</span>{r.threadStartedAt && <> (started {formatDate(r.threadStartedAt)})</>}.</>
          : <>No earlier email found for this deal, so the first reminder starts a new thread.</>}
        {' '}Sent {r.sentCount} of {r.maxCount}, every {r.intervalDays} day{r.intervalDays === 1 ? '' : 's'}.
      </p>
    </div>
  );
}

/** Every change to a reminder. Sending happens only here, after the user has read the email. */
export function ReminderActionModal({ action, onClose, onDone }: {
  action: ReminderAction | null;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const r = action?.reminder;
  const [to, setTo] = useState<string[]>([]);
  const [cc, setCc] = useState<string[]>([]);
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [every, setEvery] = useState('');
  const [max, setMax] = useState('');
  const [next, setNext] = useState('');
  const [days, setDays] = useState('2');
  const [note, setNote] = useState('');

  useEffect(() => {
    if (!r) return;
    setTo(r.to); setCc(r.cc); setSubject(r.subject); setMessage(r.message);
    setEvery(String(r.intervalDays)); setMax(String(r.maxCount)); setNext(toDateInput(r.nextDueAt));
    setDays('2'); setNote('');
  }, [r]);

  const run = useMutation({
    mutationFn: async (): Promise<string> => {
      if (!action || !r) return '';
      const id = r.id;
      switch (action.type) {
        case 'send':
          await apiPost(`/reminders/${id}/send`, { to, cc, message, ...(r.threaded ? {} : { subject }) });
          return `Reminder sent to ${to.join(', ')}.`;
        case 'edit':
          await apiPatch(`/reminders/${id}`, {
            to, cc, message, intervalDays: Number(every), maxCount: Number(max), nextDueAt: fromDateInput(next),
            ...(r.threaded ? {} : { subject }),
          });
          return 'Reminder updated.';
        case 'snooze':
          await apiPost(`/reminders/${id}/snooze`, { days: Number(days) });
          return `Snoozed for ${days} day(s).`;
        case 'stop':
          await apiPost(`/reminders/${id}/stop`, { reason: action.reason, note: note.trim() || undefined });
          return action.reason === 'CLEARED' ? 'Marked cleared. No more reminders.' : 'Reminder stopped.';
        case 'resume':
          await apiPost(`/reminders/${id}/resume`);
          return 'Reminder resumed.';
      }
    },
    onSuccess: (msg) => { run.reset(); onDone(msg); },
  });

  if (!action || !r) return null;
  const close = () => { run.reset(); onClose(); };
  const t = action.type;
  const title = t === 'stop' && action.reason === 'CLEARED' ? 'Mark cleared' : TITLE[t];
  const disabled = run.isPending
    || ((t === 'send' || t === 'edit') && (!to.length || !message.trim()))
    || (t === 'edit' && (!(Number(every) >= 1) || !(Number(max) >= Math.max(1, r.sentCount)) || !next))
    || (t === 'snooze' && !(Number(days) >= 1));

  return (
    <Modal
      open
      onClose={close}
      title={title}
      footer={(
        <>
          <Button variant="outline" onClick={close}>Cancel</Button>
          <Button
            disabled={disabled}
            variant={t === 'stop' && action.reason === 'MANUAL' ? 'destructive' : 'default'}
            onClick={() => run.mutate()}
          >
            {run.isPending && <Loader2 className="size-4 animate-spin" />}
            {t === 'send' && !run.isPending && <Send className="size-4" />}
            {t === 'send' ? (run.isPending ? 'Sending…' : 'Send now') : t === 'edit' ? 'Save'
              : t === 'snooze' ? 'Snooze' : t === 'resume' ? 'Resume'
                : action.reason === 'CLEARED' ? 'Mark cleared' : 'Stop reminders'}
          </Button>
        </>
      )}
    >
      <div className="space-y-3">
        <ReminderSummary r={r} />

        {(t === 'send' || t === 'edit') && (
          <>
            <EmailList label="To" value={to} onChange={setTo} />
            {!to.length && <p className="text-xs text-amber-600">Add the party&apos;s email address to send this reminder.</p>}
            <EmailList label="CC" value={cc} onChange={setCc} />
            <div className="space-y-1">
              <Label className="text-xs">Subject</Label>
              {r.threaded
                ? <Input value={`Re: ${r.subject}`} disabled />
                : <Input value={subject} onChange={(e) => setSubject(e.target.value)} />}
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Message</Label>
              <Textarea rows={5} value={message} onChange={(e) => setMessage(e.target.value)} />
              <p className="text-xs text-muted-foreground">The firm&apos;s signature is added below. Your edits are kept for the next reminder.</p>
            </div>
          </>
        )}

        {t === 'edit' && (
          <div className="grid grid-cols-3 gap-2">
            <div className="space-y-1"><Label className="text-xs">Every (days)</Label>
              <Input type="number" min={1} max={60} value={every} onChange={(e) => setEvery(e.target.value)} /></div>
            <div className="space-y-1"><Label className="text-xs">At most</Label>
              <Input type="number" min={Math.max(1, r.sentCount)} max={20} value={max} onChange={(e) => setMax(e.target.value)} /></div>
            <div className="space-y-1"><Label className="text-xs">Next due</Label>
              <Input type="date" value={next} onChange={(e) => setNext(e.target.value)} /></div>
          </div>
        )}

        {t === 'snooze' && (
          <div className="space-y-2">
            <Label className="text-xs">Remind again in</Label>
            <div className="flex flex-wrap items-center gap-2">
              {['1', '2', '3', '7'].map((d) => (
                <Button key={d} size="sm" variant={days === d ? 'default' : 'outline'} onClick={() => setDays(d)}>
                  {d} day{d === '1' ? '' : 's'}
                </Button>
              ))}
              <Input type="number" min={1} max={60} className="w-20" value={days} onChange={(e) => setDays(e.target.value)} />
            </div>
          </div>
        )}

        {t === 'stop' && (
          <div className="space-y-1">
            <p className="text-sm text-muted-foreground">
              {action.reason === 'CLEARED'
                ? 'Use this once the payment or lifting has been done. No more reminders go out.'
                : 'No more reminders go out for this. You can resume it later.'}
            </p>
            <Label className="text-xs">Note (optional)</Label>
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={action.reason === 'CLEARED' ? 'e.g. Paid by RTGS on 5 Dec' : ''} />
          </div>
        )}

        {t === 'resume' && (
          <p className="text-sm text-muted-foreground">
            Reminders start again from {formatDate(new Date(Math.max(Date.parse(r.nextDueAt), Date.now())))}.
            {r.sentCount >= r.maxCount && ' One more reminder is allowed.'}
          </p>
        )}

        {t === 'send' && r.emails.length > 0 && (
          <div className="space-y-1 text-xs">
            <p className="font-semibold text-muted-foreground">Sent before</p>
            {r.emails.map((e) => (
              <p key={e.id} className="text-muted-foreground">{formatDateTime(e.sentAt)} → {e.to.join(', ')}</p>
            ))}
          </div>
        )}

        {run.isError && <p className="text-sm text-destructive">{reminderError(run.error)}</p>}
      </div>
    </Modal>
  );
}
