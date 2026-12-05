'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { EntryActionModal, type EntryAction } from '@/components/settlement/entry-action-modal';
import { PageHeader } from '@/components/page-header';
import { EntriesTable } from '@/components/settlement/entries-table';
import { PositionsTable } from '@/components/settlement/positions-table';
import { apiGet } from '@/lib/api';
import { apiError, type Entry, type PartyPosition } from '@/lib/settlement';

interface Statement {
  party: { id: string; name: string; city: string | null; gstin: string | null };
  position: Omit<PartyPosition, 'partyName'> | null;
  entries: Entry[];
}

/** Everything one party owes or is owed, across all chains. */
export default function PartyStatementPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const [action, setAction] = useState<EntryAction | null>(null);
  const q = useQuery({ queryKey: ['settlements', 'party', id], queryFn: () => apiGet<Statement>(`/settlements/parties/${id}`) });
  if (q.isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (q.isError || !q.data) return <p className="text-sm text-destructive">{apiError(q.error, 'Party not found.')}</p>;
  const { party, position, entries } = q.data;
  const deposits = entries.filter((e) => e.kind === 'DEPOSIT');
  const others = entries.filter((e) => e.kind !== 'DEPOSIT');
  return (
    <div className="space-y-5">
      <div>
        <Link href="/settlements" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" /> Settlements
        </Link>
        <PageHeader title={party.name} description={[party.city, party.gstin && `GSTIN ${party.gstin}`].filter(Boolean).join(' · ') || 'Settlement statement'} />
        {position && <PositionsTable rows={[{ ...position, partyName: party.name }]} />}
      </div>
      <div>
        <h2 className="mb-2 text-sm font-semibold">Obligations</h2>
        <EntriesTable entries={others} variant="obligations" showChain onAction={setAction} />
      </div>
      <div>
        <h2 className="mb-2 text-sm font-semibold">Deposits</h2>
        <EntriesTable entries={deposits} variant="deposits" showChain onAction={setAction} />
      </div>
      <p className="text-xs text-muted-foreground">To use a held deposit against an entry, open its chain.</p>
      <EntryActionModal action={action} onClose={() => setAction(null)} onDone={() => qc.invalidateQueries({ queryKey: ['settlements'] })} />
    </div>
  );
}
