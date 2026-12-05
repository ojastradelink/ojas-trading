'use client';

import Link from 'next/link';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { type PartyPosition, rupees } from '@/lib/settlement';
import { cn } from '@/lib/utils';

const COLS: { key: keyof PartyPosition; label: string; title?: string }[] = [
  { key: 'totalReceivable', label: 'Total receivable' },
  { key: 'totalPayable', label: 'Total payable' },
  { key: 'depositsPaid', label: 'Deposits paid' },
  { key: 'depositsReceived', label: 'Deposits received' },
  { key: 'depositsHeld', label: 'Deposits held', title: 'Other parties\' deposits this party still holds' },
  { key: 'refundsDue', label: 'Refunds due', title: 'Deposit refunds this party still has to pay' },
  { key: 'priceDifference', label: 'Price difference', title: '+ to receive, − to pay' },
  { key: 'paymentsMade', label: 'Payments made' },
  { key: 'paymentsReceived', label: 'Payments received' },
  { key: 'receivableOutstanding', label: 'To receive' },
  { key: 'payableOutstanding', label: 'To pay' },
];

/** Party-wise position. Net: + the party is owed, − the party owes. */
export function PositionsTable({ rows, link }: { rows: PartyPosition[]; link?: boolean }) {
  if (!rows.length) return <p className="rounded-md border border-border p-4 text-sm text-muted-foreground">No settlement entries yet.</p>;
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Party</TableHead>
            {COLS.map((c) => <TableHead key={c.key} className="text-right" title={c.title}>{c.label}</TableHead>)}
            <TableHead className="text-right">Net outstanding</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((p) => (
            <TableRow key={p.partyId}>
              <TableCell className="font-medium">
                {link ? <Link className="text-primary hover:underline" href={`/settlements/parties/${p.partyId}`}>{p.partyName}</Link> : p.partyName}
              </TableCell>
              {COLS.map((c) => <TableCell key={c.key} className="text-right tabular-nums">{rupees(p[c.key])}</TableCell>)}
              <TableCell className={cn('text-right font-semibold tabular-nums', p.netOutstanding > 0 && 'text-green-700', p.netOutstanding < 0 && 'text-destructive')}>
                {p.netOutstanding > 0 ? '+' : ''}{rupees(p.netOutstanding)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
