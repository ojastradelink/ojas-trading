'use client';

import { ChevronDown, ChevronRight } from 'lucide-react';
import { Fragment, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/lib/auth-store';
import { formatDate } from '@/lib/format';
import { ALLOCATION_LABEL, type Entry, entryStatusLabel, KIND_LABEL, rupees, STATUS_COLOR, STATUS_LABEL } from '@/lib/settlement';
import { cn } from '@/lib/utils';
import type { EntryAction } from './entry-action-modal';

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  return <Badge color={STATUS_COLOR[status]}>{label ?? STATUS_LABEL[status] ?? status}</Badge>;
}

/**
 * Ledger rows with their history (payments, applications, offsets) folded underneath.
 * `variant="deposits"` shows a deposit's paid / used / held columns.
 */
export function EntriesTable({ entries, variant, onAction, canApplyDeposit, showChain }: {
  entries: Entry[];
  variant: 'deposits' | 'obligations';
  onAction?: (a: EntryAction) => void;
  /** Whether a held deposit exists that this entry could use. */
  canApplyDeposit?: (e: Entry) => boolean;
  showChain?: boolean;
}) {
  const can = useAuth((s) => s.can);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const update = can('settlement:update');
  const approve = can('settlement:approve');
  const deposits = variant === 'deposits';
  const cols = deposits ? 12 : 11;

  if (!entries.length) return <p className="rounded-md border border-border p-4 text-sm text-muted-foreground">Nothing recorded.</p>;

  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-6" />
            <TableHead>No.</TableHead>
            {showChain && <TableHead>Chain</TableHead>}
            <TableHead>{deposits ? 'Contract' : 'Type'}</TableHead>
            <TableHead>{deposits ? 'Paid by → held by' : 'Payer → receiver'}</TableHead>
            <TableHead className="text-right">Amount</TableHead>
            {deposits ? (
              <>
                <TableHead className="text-right">Paid</TableHead>
                <TableHead className="text-right">Applied</TableHead>
                <TableHead className="text-right">Refunded</TableHead>
                <TableHead className="text-right">Deducted</TableHead>
                <TableHead className="text-right">Held</TableHead>
              </>
            ) : (
              <>
                <TableHead className="text-right">Settled</TableHead>
                <TableHead className="text-right">Outstanding</TableHead>
                <TableHead>Due</TableHead>
              </>
            )}
            <TableHead>Status</TableHead>
            {onAction && <TableHead />}
          </TableRow>
        </TableHeader>
        <TableBody>
          {entries.map((e) => {
            const live = e.status !== 'CANCELLED';
            const held = e.deposit?.held ?? 0;
            const nothingRecorded = !e.allocations.some((a) => !a.voidedAt) && !e.counterAllocations.some((a) => !a.voidedAt) && (e.deposit ? e.deposit.refunded === 0 : true);
            const history = [
              ...e.allocations.map((a) => ({ ...a, on: e.entryNo, mine: true })),
              ...e.counterAllocations.filter((a) => a.kind === 'DEPOSIT_APPLIED').map((a) => ({ ...a, on: a.entry.entryNo, mine: false })),
            ];
            return (
              <Fragment key={e.id}>
                <TableRow className={cn(!live && 'opacity-60')}>
                  <TableCell>
                    {(history.length > 0 || e.cancelReason || e.notes) && (
                      <button type="button" onClick={() => setOpen((s) => ({ ...s, [e.id]: !s[e.id] }))} title="History">
                        {open[e.id] ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                      </button>
                    )}
                  </TableCell>
                  <TableCell className="font-medium">{e.entryNo}</TableCell>
                  {showChain && <TableCell>{e.chain?.chainNo ?? '—'}</TableCell>}
                  <TableCell>
                    {deposits ? e.deal?.dealNo ?? '—' : (
                      <span>
                        {KIND_LABEL[e.kind]}
                        {e.deal && <span className="text-muted-foreground"> · {e.deal.dealNo}</span>}
                        {e.description && <span className="block text-xs text-muted-foreground">{e.description}</span>}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>{e.debtorParty.name} → {e.creditorParty.name}</TableCell>
                  <TableCell className="text-right tabular-nums">{rupees(e.amount)}</TableCell>
                  {deposits ? (
                    <>
                      <TableCell className="text-right tabular-nums">{rupees(e.deposit?.paid)}</TableCell>
                      <TableCell className="text-right tabular-nums">{rupees(e.deposit?.applied)}</TableCell>
                      <TableCell className="text-right tabular-nums">{rupees(e.deposit?.refunded)}</TableCell>
                      <TableCell className="text-right tabular-nums">{rupees(e.deposit?.adjusted)}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{rupees(held)}</TableCell>
                    </>
                  ) : (
                    <>
                      <TableCell className="text-right tabular-nums">{rupees(e.settled)}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{rupees(e.outstanding)}</TableCell>
                      <TableCell>{formatDate(e.dueDate)}</TableCell>
                    </>
                  )}
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1">
                      <StatusBadge status={e.status} label={entryStatusLabel(e)} />
                      {deposits && live && e.outstanding > 0 && <Badge color="#b45309">{rupees(e.outstanding)} unpaid</Badge>}
                      {e.awaiting && <Badge color="#7c3aed" title="Payable once this is received">After {e.dependsOn?.entryNo}</Badge>}
                      {e.disputed && e.status !== 'DISPUTED' && <Badge color={STATUS_COLOR.DISPUTED}>Disputed</Badge>}
                    </div>
                  </TableCell>
                  {onAction && (
                    <TableCell>
                      {live && update && (
                        <div className="flex justify-end gap-1">
                          {e.outstanding > 0 && <Button size="sm" variant="outline" onClick={() => onAction({ type: 'payment', entry: e })}>Pay</Button>}
                          {!deposits && e.outstanding > 0 && canApplyDeposit?.(e) && (
                            <Button size="sm" variant="outline" onClick={() => onAction({ type: 'apply', entry: e })}>Use deposit</Button>
                          )}
                          {deposits && held > 0 && <Button size="sm" variant="outline" onClick={() => onAction({ type: 'refund', entry: e })}>Refund</Button>}
                          {deposits && held > 0 && <Button size="sm" variant="outline" onClick={() => onAction({ type: 'goods', entry: e })}>Deducted</Button>}
                          {!deposits && <Button size="sm" variant="ghost" onClick={() => onAction({ type: 'dispute', entry: e })}>{e.disputed ? 'Undispute' : 'Dispute'}</Button>}
                          {approve && nothingRecorded && (
                            <Button size="sm" variant="ghost" className="text-destructive" onClick={() => onAction({ type: 'cancel', entry: e })}>Cancel</Button>
                          )}
                        </div>
                      )}
                    </TableCell>
                  )}
                </TableRow>
                {open[e.id] && (
                  <TableRow className="bg-muted/30">
                    <TableCell />
                    <TableCell colSpan={cols + (showChain ? 1 : 0) - 1} className="whitespace-normal">
                      <div className="space-y-1 py-1 text-xs">
                        {e.cancelReason && <p className="text-destructive">Cancelled {formatDate(e.cancelledAt)}: {e.cancelReason}</p>}
                        {e.notes && <p>Note: {e.notes}</p>}
                        {e.documentRef && <p>Document: {e.documentRef}</p>}
                        {e.sourceEntry && <p>Refund of deposit {e.sourceEntry.entryNo}</p>}
                        {history.map((a) => (
                          <div key={a.id} className={cn('flex flex-wrap items-center gap-2', a.voidedAt && 'line-through opacity-60')}>
                            <span>{formatDate(a.date)}</span>
                            <span className="font-medium">
                              {a.mine ? ALLOCATION_LABEL[a.kind] : `Applied against ${a.on}`}
                              {a.mine && a.kind === 'DEPOSIT_APPLIED' && ' (from a deposit)'}
                            </span>
                            <span className="tabular-nums">{rupees(a.amount)}</span>
                            {a.reference && <span>ref {a.reference}</span>}
                            {a.mode && <span>{a.mode}</span>}
                            {a.notes && <span className="text-muted-foreground">{a.notes}</span>}
                            {a.voidedAt && <span className="no-underline">void: {a.voidReason}</span>}
                            {!a.voidedAt && a.mine && approve && onAction && (
                              <Button size="sm" variant="ghost" className="h-6 px-2 text-destructive" onClick={() => onAction({ type: 'void', entry: e, allocation: a })}>Void</Button>
                            )}
                          </div>
                        ))}
                      </div>
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
