'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { EmailList } from '@/components/email-list';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { apiPost } from '@/lib/api';
import { fromDateInput, reminderError, toDateInput } from '@/lib/reminders';

export interface FollowUpSource {
  folder: 'inbox' | 'sent';
  uid: number;
  subject: string;
  date: string | null;
  /** Who would be reminded: the recipients of a sent email, the sender of a received one. */
  to: string[];
  cc: string[];
}

/** "Remind if no reply": a follow-up on an email in the mailbox, sent in its thread. */
export function FollowUpModal({ source, onClose, onDone }: {
  source: FollowUpSource | null;
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const [to, setTo] = useState<string[]>([]);
  const [cc, setCc] = useState<string[]>([]);
  const [every, setEvery] = useState('2');
  const [max, setMax] = useState('3');
  const [first, setFirst] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!source) return;
    setTo(source.to); setCc(source.cc); setEvery('2'); setMax('3'); setMessage('');
    const base = source.date ? new Date(source.date) : new Date();
    const due = new Date(Math.max(base.getTime() + 2 * 86_400_000, Date.now()));
    setFirst(toDateInput(due));
  }, [source]);

  const create = useMutation({
    mutationFn: () => apiPost('/reminders/follow-up', {
      folder: source!.folder, uid: source!.uid, to, cc,
      intervalDays: Number(every), maxCount: Number(max), nextDueAt: fromDateInput(first),
      message: message.trim() || undefined,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['reminders'] });
      onDone(`Follow-up set. It shows under Reminders on ${first.split('-').reverse().join('-')} unless they reply first.`);
    },
  });

  if (!source) return null;
  return (
    <Modal
      open
      onClose={() => { create.reset(); onClose(); }}
      title="Remind if no reply"
      footer={(
        <>
          <Button variant="outline" onClick={() => { create.reset(); onClose(); }}>Cancel</Button>
          <Button disabled={create.isPending || !to.length || !first || !(Number(every) >= 1) || !(Number(max) >= 1)} onClick={() => create.mutate()}>
            {create.isPending && <Loader2 className="size-4 animate-spin" />} Set follow-up
          </Button>
        </>
      )}
    >
      <div className="space-y-3">
        <p className="text-sm">
          Follow up <span className="font-medium">“{source.subject || '(no subject)'}”</span>. Reminders go out as replies in this
          thread, only after you review each one, and stop when they reply.
        </p>
        <EmailList label="Remind" value={to} onChange={setTo} />
        <EmailList label="CC" value={cc} onChange={setCc} />
        <div className="grid grid-cols-3 gap-2">
          <div className="space-y-1"><Label className="text-xs">First reminder on</Label>
            <Input type="date" value={first} onChange={(e) => setFirst(e.target.value)} /></div>
          <div className="space-y-1"><Label className="text-xs">Then every (days)</Label>
            <Input type="number" min={1} max={60} value={every} onChange={(e) => setEvery(e.target.value)} /></div>
          <div className="space-y-1"><Label className="text-xs">At most</Label>
            <Input type="number" min={1} max={20} value={max} onChange={(e) => setMax(e.target.value)} /></div>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Message (optional)</Label>
          <Textarea rows={3} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Leave blank for the follow-up template in Settings → Templates." />
        </div>
        {create.isError && <p className="text-sm text-destructive">{reminderError(create.error)}</p>}
      </div>
    </Modal>
  );
}
