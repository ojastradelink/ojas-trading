'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { PageHeader } from '@/components/page-header';
import { ReminderActionModal, type ReminderAction } from '@/components/reminders/reminder-action-modal';
import { RemindersTable } from '@/components/reminders/reminders-table';
import { Button } from '@/components/ui/button';
import { apiGet, apiPost } from '@/lib/api';
import { useAuth } from '@/lib/auth-store';
import { formatDateTime } from '@/lib/format';
import { type Reminder, reminderError, type ReminderStatusInfo } from '@/lib/reminders';
import { cn } from '@/lib/utils';

type View = 'due' | 'active' | 'closed';
const TABS: { id: View; label: string; empty: string }[] = [
  { id: 'due', label: 'Due now', empty: 'Nothing is due. Reminders show up here when their day comes.' },
  { id: 'active', label: 'All active', empty: 'No active reminders. Set one from a deal (bell icon) or from a sent email in Mail.' },
  { id: 'closed', label: 'Closed', empty: 'No closed reminders yet.' },
];

export default function RemindersPage() {
  const qc = useQueryClient();
  const canSend = useAuth((s) => s.can('mail:send'));
  const [view, setView] = useState<View>('due');
  const [action, setAction] = useState<ReminderAction | null>(null);
  const [notice, setNotice] = useState('');

  const status = useQuery({
    queryKey: ['reminders', 'status'],
    queryFn: () => apiGet<ReminderStatusInfo>('/reminders/status'),
    refetchInterval: 60_000,
  });
  const list = useQuery({
    queryKey: ['reminders', 'list', view],
    queryFn: () => apiGet<Reminder[]>('/reminders', { view }),
    refetchInterval: 60_000,
  });

  const sweep = useMutation({
    mutationFn: () => apiPost<{ created: number; replied: number; stopped: number; error?: string }>('/reminders/sweep'),
    onSuccess: (s) => {
      qc.invalidateQueries({ queryKey: ['reminders'] });
      const parts = [
        s.created ? `${s.created} new deadline reminder(s) queued` : '',
        s.replied ? `${s.replied} stopped after a reply` : '',
        s.stopped ? `${s.stopped} closed (deal changed)` : '',
      ].filter(Boolean);
      setNotice(s.error ?? (parts.length ? `${parts.join(', ')}.` : 'Checked: nothing new.'));
    },
    onError: (e) => setNotice(reminderError(e)),
  });

  const st = status.data;
  const rows = list.data ?? [];
  const tab = TABS.find((t) => t.id === view)!;

  return (
    <div>
      <PageHeader
        title="Reminders"
        description="Follow-ups on sent emails and payment / lifting deadlines. Nothing is sent until you review it."
        actions={canSend && (
          <Button variant="outline" onClick={() => sweep.mutate()} disabled={sweep.isPending}>
            <RefreshCw className={cn('size-4', sweep.isPending && 'animate-spin')} /> Check now
          </Button>
        )}
      />

      {st && !st.canSend && (
        <p className="mb-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
          Email is not configured on the server (SMTP), so reminders cannot be sent yet.
        </p>
      )}
      {st && !st.repliesTracked && (
        <p className="mb-3 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Replies are not tracked because the mailbox (IMAP) is not connected. Stop or mark reminders cleared by hand when the party answers.
        </p>
      )}
      {notice && <p className="mb-3 rounded-md bg-green-50 px-3 py-2 text-sm text-green-700 dark:bg-green-950/30 dark:text-green-400">{notice}</p>}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-border">
        <div className="flex gap-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setView(t.id)}
              className={cn(
                'flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors',
                view === t.id ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              {t.label}
              {t.id === 'due' && !!st?.due && <span className="rounded-full bg-amber-500 px-1.5 text-[11px] font-semibold text-white">{st.due}</span>}
              {t.id === 'active' && !!st?.active && <span className="text-xs text-muted-foreground">({st.active})</span>}
            </button>
          ))}
        </div>
        {st?.lastSweep && (
          <span className="pb-2 text-xs text-muted-foreground">
            Last checked {formatDateTime(st.lastSweep.at)}{st.repliesTracked ? ' (deadlines and replies)' : ' (deadlines)'}
          </span>
        )}
      </div>

      {list.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {list.isError && <p className="text-sm text-destructive">{reminderError(list.error)}</p>}
      {list.isSuccess && !rows.length && (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border p-10 text-sm text-muted-foreground">
          <BellRing className="size-8 opacity-40" /> {tab.empty}
        </div>
      )}
      <RemindersTable rows={rows} onAction={setAction} />

      <ReminderActionModal
        action={action}
        onClose={() => setAction(null)}
        onDone={(msg) => { setAction(null); setNotice(msg); qc.invalidateQueries({ queryKey: ['reminders'] }); }}
      />
    </div>
  );
}
