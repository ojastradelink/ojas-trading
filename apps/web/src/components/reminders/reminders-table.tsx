'use client';

import { CornerUpLeft } from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/lib/auth-store';
import { formatDate, formatDateTime } from '@/lib/format';
import {
  daysTo, dueText, type Reminder, REMINDER_KIND_COLOR, REMINDER_KIND_LABEL, STOP_LABEL,
} from '@/lib/reminders';
import { cn } from '@/lib/utils';
import type { ReminderAction } from './reminder-action-modal';

function StatusCell({ r }: { r: Reminder }) {
  if (r.status === 'ACTIVE') {
    return (
      <span className={cn('text-sm', r.due ? 'font-semibold text-amber-700 dark:text-amber-400' : 'text-muted-foreground')}>
        {dueText(r)}
      </span>
    );
  }
  const color = r.stopReason === 'REPLIED' || r.stopReason === 'CLEARED' ? '#15803d' : '#64748b';
  return (
    <div className="space-y-0.5">
      <Badge color={color}>{r.stopReason ? STOP_LABEL[r.stopReason] : r.status}</Badge>
      {r.stopReason === 'REPLIED' && r.replyFrom && (
        <p className="text-xs text-muted-foreground">{r.replyFrom}{r.repliedAt && `, ${formatDate(r.repliedAt)}`}</p>
      )}
      {r.stopNote && <p className="max-w-56 text-xs text-muted-foreground">{r.stopNote}</p>}
    </div>
  );
}

/** Reminders with what can be done to each. `compact` drops the deal column (inside a deal's dialog). */
export function RemindersTable({ rows, onAction, compact }: {
  rows: Reminder[];
  onAction: (a: ReminderAction) => void;
  compact?: boolean;
}) {
  const canSend = useAuth((s) => s.can('mail:send'));
  if (!rows.length) return null;
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Reminder</TableHead>
            {!compact && <TableHead>Deal / email</TableHead>}
            <TableHead>To</TableHead>
            <TableHead>Deadline</TableHead>
            <TableHead className="text-center">Sent</TableHead>
            <TableHead>Next</TableHead>
            {canSend && <TableHead />}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            const left = daysTo(r.deadline);
            const active = r.status === 'ACTIVE';
            return (
              <TableRow key={r.id} className={cn(!active && 'opacity-75')}>
                <TableCell>
                  <div className="flex flex-col items-start gap-1">
                    <Badge color={REMINDER_KIND_COLOR[r.kind]}>{REMINDER_KIND_LABEL[r.kind]}</Badge>
                    {r.auto && <span className="text-[11px] text-muted-foreground">auto-queued</span>}
                  </div>
                </TableCell>
                {!compact && (
                  <TableCell className="max-w-64">
                    {r.deal && (
                      <Link href={`/deals?search=${encodeURIComponent(r.deal.dealNo)}`} className="font-medium text-primary hover:underline">
                        {r.deal.dealNo}
                      </Link>
                    )}
                    {r.deal?.buyerParty && <span className="text-muted-foreground"> · {r.deal.buyerParty.name}</span>}
                    <p className="flex items-center gap-1 truncate text-xs text-muted-foreground" title={r.subject}>
                      {r.threaded && <CornerUpLeft className="size-3 shrink-0" />} {r.subject}
                    </p>
                  </TableCell>
                )}
                <TableCell className="max-w-48">
                  {r.to.length
                    ? <span className="block truncate text-sm" title={[...r.to, ...r.cc].join(', ')}>{r.to.join(', ')}{r.cc.length > 0 && <span className="text-muted-foreground"> +{r.cc.length} cc</span>}</span>
                    : <span className="text-xs text-amber-600">No email on file</span>}
                </TableCell>
                <TableCell>
                  {r.deadline ? (
                    <div>
                      <span>{formatDate(r.deadline)}</span>
                      {active && left != null && left <= 0 && (
                        <p className="text-xs text-destructive">{left === 0 ? 'today' : `${-left} day${left === -1 ? '' : 's'} late`}</p>
                      )}
                    </div>
                  ) : <span className="text-muted-foreground">—</span>}
                </TableCell>
                <TableCell className="text-center tabular-nums" title={r.lastSentAt ? `Last sent ${formatDateTime(r.lastSentAt)}` : 'Not sent yet'}>
                  {r.sentCount}/{r.maxCount}
                </TableCell>
                <TableCell><StatusCell r={r} /></TableCell>
                {canSend && (
                  <TableCell>
                    <div className="ml-auto flex max-w-[220px] flex-wrap justify-end gap-x-1 gap-y-0.5">
                      {active ? (
                        <>
                          <Button size="sm" className="h-7 px-2.5" variant={r.due ? 'default' : 'outline'} onClick={() => onAction({ type: 'send', reminder: r })}>
                            {r.due ? 'Review & send' : 'Send now'}
                          </Button>
                          <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => onAction({ type: 'snooze', reminder: r })}>Snooze</Button>
                          <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => onAction({ type: 'edit', reminder: r })}>Edit</Button>
                          {r.kind !== 'FOLLOW_UP' && (
                            <Button size="sm" variant="ghost" className="h-7 px-2 text-green-700" onClick={() => onAction({ type: 'stop', reminder: r, reason: 'CLEARED' })}>Cleared</Button>
                          )}
                          <Button size="sm" variant="ghost" className="h-7 px-2 text-destructive" onClick={() => onAction({ type: 'stop', reminder: r, reason: 'MANUAL' })}>Stop</Button>
                        </>
                      ) : r.stopReason !== 'DEAL_REMOVED' && (
                        <Button size="sm" variant="ghost" onClick={() => onAction({ type: 'resume', reminder: r })}>Resume</Button>
                      )}
                    </div>
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
