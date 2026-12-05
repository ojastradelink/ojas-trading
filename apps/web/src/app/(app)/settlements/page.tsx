'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ColumnDef } from '@tanstack/react-table';
import { Plus, Search, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { DataTable } from '@/components/data-table';
import { PageHeader } from '@/components/page-header';
import { EntriesTable, StatusBadge } from '@/components/settlement/entries-table';
import { EntryActionModal, type EntryAction } from '@/components/settlement/entry-action-modal';
import { PositionsTable } from '@/components/settlement/positions-table';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { apiGet, apiPost, type Paginated } from '@/lib/api';
import { useAuth } from '@/lib/auth-store';
import { formatDate, formatNumber } from '@/lib/format';
import { apiError, type Chain, type Entry, KIND_LABEL, type PartyPosition, rupees, STATUS_LABEL } from '@/lib/settlement';
import { cn } from '@/lib/utils';

type Tab = 'chains' | 'parties' | 'ledger';

interface ChainRow {
  id: string; chainNo: string; status: string; createdAt: string; revisions: number;
  product: { code: string; name: string } | null;
  deals: { id: string; dealNo: string }[];
  originalChain: { id: string; name: string }[];
  billingChain: { id: string; name: string }[] | null;
  openEntries: number; outstanding: number;
}

const path = (p: { name: string }[] | null) => (p ?? []).map((x) => x.name).join(' → ');

export default function SettlementsPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const can = useAuth((s) => s.can);
  const [tab, setTab] = useState<Tab>('chains');
  const [creating, setCreating] = useState<string | null>(null); // '' = blank, else first deal id
  const [action, setAction] = useState<EntryAction | null>(null);

  // Chains
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const chains = useQuery({
    queryKey: ['settlements', 'chains', page, search, status],
    queryFn: () => apiGet<Paginated<ChainRow>>('/settlements/chains', { page, limit: 25, search: search || undefined, status: status || undefined }),
    enabled: tab === 'chains',
  });

  // Party balances
  const parties = useQuery({
    queryKey: ['settlements', 'parties'],
    queryFn: () => apiGet<PartyPosition[]>('/settlements/parties'),
    enabled: tab === 'parties',
  });

  // Ledger
  const [lPage, setLPage] = useState(1);
  const [lf, setLf] = useState<Record<string, string>>({});
  const [lLabel, setLLabel] = useState('');
  const ledger = useQuery({
    queryKey: ['settlements', 'entries', lPage, lf],
    queryFn: () => apiGet<Paginated<Entry>>('/settlements/entries', {
      page: lPage, limit: 50, ...Object.fromEntries(Object.entries(lf).filter(([, v]) => v)),
    }),
    enabled: tab === 'ledger',
  });
  const setL = (k: string, v: string) => { setLf((s) => ({ ...s, [k]: v })); setLPage(1); };

  // Deals page → "Settlement" on a deal with no chain lands here as ?newChainFrom=<deal id>.
  useEffect(() => {
    const from = new URLSearchParams(window.location.search).get('newChainFrom');
    if (!from) return;
    window.history.replaceState(null, '', window.location.pathname);
    setCreating(from);
  }, []);

  const columns = useMemo<ColumnDef<ChainRow, any>[]>(() => [
    { id: 'chainNo', header: 'Chain', accessorKey: 'chainNo', cell: ({ getValue }) => <span className="font-medium">{getValue()}</span> },
    { id: 'material', header: 'Material', accessorFn: (r) => r.product?.code ?? '—' },
    { id: 'original', header: 'Original chain', accessorFn: (r) => path(r.originalChain) },
    { id: 'billing', header: 'Billing now', accessorFn: (r) => (r.billingChain ? path(r.billingChain) : 'Unchanged') },
    { id: 'deals', header: 'Deals', accessorFn: (r) => r.deals.map((d) => d.dealNo).join(', ') },
    { id: 'open', header: 'Open items', accessorKey: 'openEntries', meta: { cellClassName: 'text-right' } },
    { id: 'outstanding', header: 'Outstanding', accessorKey: 'outstanding', cell: ({ getValue }) => rupees(getValue()), meta: { cellClassName: 'text-right tabular-nums' } },
    { id: 'status', header: 'Status', accessorKey: 'status', cell: ({ getValue }) => <StatusBadge status={getValue()} /> },
    { id: 'createdAt', header: 'Recorded', accessorKey: 'createdAt', cell: ({ getValue }) => formatDate(getValue()) },
  ], []);

  return (
    <div>
      <PageHeader
        title="Settlements"
        description="Trade chains, billing changes, deposits and who owes whom"
        actions={
          <>
            {can('settlement:create') && (
              <Button variant="outline" size="sm" onClick={() => setAction({ type: 'new', chain: null })}>
                <Plus className="size-4" /> Misc amount
              </Button>
            )}
            {can('settlement:create') && (
              <Button size="sm" onClick={() => setCreating('')}>
                <Plus className="size-4" /> New chain
              </Button>
            )}
          </>
        }
      />

      <div className="mb-4 inline-flex rounded-lg border border-border bg-card p-1" role="tablist">
        {([['chains', 'Chains'], ['parties', 'Party balances'], ['ledger', 'Ledger']] as const).map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={cn('rounded-md px-3 py-1.5 text-sm font-medium transition-colors', tab === key ? 'bg-primary text-primary-foreground' : 'text-foreground/80 hover:bg-accent')}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'chains' && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="relative w-full max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input placeholder="Search chain, deal, party…" className="pl-8" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
            </div>
            <Select className="h-9 w-44" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">All statuses</option>
              {['OPEN', 'REVISED', 'SETTLED'].map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </Select>
          </div>
          <DataTable columns={columns} data={chains.data?.items ?? []} meta={chains.data?.meta} isLoading={chains.isLoading}
            onPageChange={setPage} onRowClick={(r) => router.push(`/settlements/${r.id}`)} storageKey="settlement-chains" />
        </>
      )}

      {tab === 'parties' && (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">Across every chain and standalone entry. Net: + the party is owed, − the party owes. Click a party for its statement.</p>
          {parties.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : <PositionsTable rows={parties.data ?? []} link />}
        </div>
      )}

      {tab === 'ledger' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <div className="relative w-full max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input placeholder="Search no., party, deal…" className="pl-8" value={lf.search ?? ''} onChange={(e) => setL('search', e.target.value)} />
            </div>
            <Select className="h-9 w-44" value={lf.kind ?? ''} onChange={(e) => setL('kind', e.target.value)}>
              <option value="">All types</option>
              {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
            <Select className="h-9 w-40" value={lf.status ?? ''} onChange={(e) => setL('status', e.target.value)}>
              <option value="">All statuses</option>
              {['PENDING', 'PARTIAL', 'SETTLED', 'DISPUTED', 'CANCELLED'].map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </Select>
            <div className="w-56">
              <Combobox endpoint="/parties" value={lf.partyId ?? ''} selectedLabel={lLabel}
                onChange={(id, it) => { setL('partyId', id); setLLabel(it.name); }} mapLabel={(it) => it.name} placeholder="Any party" />
            </div>
            {Object.values(lf).some(Boolean) && (
              <Button variant="ghost" size="sm" onClick={() => { setLf({}); setLLabel(''); setLPage(1); }}><X className="size-4" /> Clear</Button>
            )}
          </div>
          {ledger.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : (
            <EntriesTable entries={ledger.data?.items ?? []} variant="obligations" showChain onAction={setAction} />
          )}
          {ledger.data && ledger.data.meta.totalPages > 1 && (
            <div className="flex items-center justify-end gap-2 text-sm">
              <Button variant="outline" size="sm" disabled={!ledger.data.meta.hasPrev} onClick={() => setLPage((p) => p - 1)}>Previous</Button>
              <span>Page {ledger.data.meta.page} of {ledger.data.meta.totalPages}</span>
              <Button variant="outline" size="sm" disabled={!ledger.data.meta.hasNext} onClick={() => setLPage((p) => p + 1)}>Next</Button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">To use a held deposit against an entry, open its chain.</p>
        </div>
      )}

      {creating !== null && (
        <NewChainModal firstDealId={creating || undefined} onClose={() => setCreating(null)}
          onDone={(c) => { setCreating(null); qc.invalidateQueries({ queryKey: ['settlements'] }); qc.invalidateQueries({ queryKey: ['deals'] }); router.push(`/settlements/${c.id}`); }} />
      )}
      <EntryActionModal action={action} onClose={() => setAction(null)} onDone={() => qc.invalidateQueries({ queryKey: ['settlements'] })} />
    </div>
  );
}

interface PickedDeal {
  id: string; dealNo: string; buyerPartyId: string; sellerPartyId: string; productId: string | null;
  quantity: string; rate: string; deposit: string | null;
  buyerParty?: { name: string }; sellerParty?: { name: string }; product?: { code: string } | null;
  chainLink?: { chain: { chainNo: string } } | null;
}

/** Pick the original contracts in order: first seller's deal, then each onward sale. */
function NewChainModal({ firstDealId, onClose, onDone }: { firstDealId?: string; onClose: () => void; onDone: (c: Chain) => void }) {
  const [deals, setDeals] = useState<PickedDeal[]>([]);
  const [notes, setNotes] = useState('');
  const [picker, setPicker] = useState('');

  useEffect(() => {
    if (firstDealId) apiGet<PickedDeal>(`/deals/${firstDealId}`).then((d) => setDeals([d])).catch(() => undefined);
  }, [firstDealId]);

  const create = useMutation({
    mutationFn: () => apiPost<Chain>('/settlements/chains', { dealIds: deals.map((d) => d.id), notes: notes || null }),
    onSuccess: onDone,
  });
  const last = deals[deals.length - 1];
  const taken = deals.find((d) => d.chainLink);
  const label = (d: PickedDeal) =>
    `${d.dealNo} · ${d.sellerParty?.name} → ${d.buyerParty?.name} · ${formatNumber(d.quantity, 3)} MT @ ${rupees(d.rate)}${d.chainLink ? ` · in ${d.chainLink.chain.chainNo}` : ''}`;

  return (
    <Modal open onClose={onClose} title="New trade chain"
      footer={<>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button disabled={!deals.length || !!taken || create.isPending} onClick={() => create.mutate()}>{create.isPending ? 'Creating…' : 'Create chain'}</Button>
      </>}>
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">
          Add the original contracts in order, starting with the first seller&apos;s. Each next deal must be sold by the previous deal&apos;s buyer, on the same material.
          Deposits on these deals are recorded as buyer → seller.
        </p>
        {deals.length > 0 && (
          <ol className="space-y-1 text-sm">
            {deals.map((d, i) => (
              <li key={d.id} className="flex items-center justify-between rounded-md border border-border px-3 py-1.5">
                <span>{i + 1}. {label(d)}{d.deposit ? ` · deposit ${rupees(d.deposit)}` : ''}</span>
                {i === deals.length - 1 && (
                  <Button variant="ghost" size="icon" title="Remove" onClick={() => setDeals((s) => s.slice(0, -1))}><X className="size-4" /></Button>
                )}
              </li>
            ))}
          </ol>
        )}
        {deals.length > 0 && <p className="text-sm"><b>Chain:</b> {[deals[0].sellerParty?.name, ...deals.map((d) => d.buyerParty?.name)].join(' → ')}</p>}
        <div className="space-y-1.5">
          <Label>{deals.length ? `Next deal — sold by ${last.buyerParty?.name}` : 'First deal'}</Label>
          <Combobox
            key={deals.length}
            endpoint="/deals"
            params={last ? { sellerPartyId: last.buyerPartyId, productId: last.productId ?? undefined } : undefined}
            value={picker}
            onChange={(_, d) => { setPicker(''); if (!deals.some((x) => x.id === d.id)) setDeals((s) => [...s, d]); }}
            mapLabel={label}
            placeholder="Search deal no. or party…"
          />
        </div>
        <div className="space-y-1.5">
          <Label>Notes</Label>
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        {taken && <p className="text-sm text-destructive">{taken.dealNo} is already in chain {taken.chainLink!.chain.chainNo}.</p>}
        {create.isError && <p className="text-sm text-destructive">{apiError(create.error)}</p>}
      </div>
    </Modal>
  );
}
