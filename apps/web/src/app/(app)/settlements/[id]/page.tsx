'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, GitBranchPlus, Plus, Printer, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { PageHeader } from '@/components/page-header';
import { EntriesTable, StatusBadge } from '@/components/settlement/entries-table';
import { EntryActionModal, type EntryAction } from '@/components/settlement/entry-action-modal';
import { ModifyChainWizard } from '@/components/settlement/modify-chain-wizard';
import { PositionsTable } from '@/components/settlement/positions-table';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { apiDelete, apiGet, apiPost } from '@/lib/api';
import { useAuth } from '@/lib/auth-store';
import { formatCurrency, formatDate, formatNumber } from '@/lib/format';
import { apiError, type Chain, type Entry, num, pathText, printStatement, REASON_LABEL, rupees } from '@/lib/settlement';
import { cn } from '@/lib/utils';

type Tab = 'structure' | 'deposits' | 'settlement';

export default function ChainPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const can = useAuth((s) => s.can);
  const [tab, setTab] = useState<Tab>('structure');
  const [action, setAction] = useState<EntryAction | null>(null);
  const [wizard, setWizard] = useState(false);
  const [adding, setAdding] = useState(false);

  const q = useQuery({ queryKey: ['settlement-chain', id], queryFn: () => apiGet<Chain>(`/settlements/chains/${id}`) });
  const chain = q.data;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['settlement-chain', id] });
    qc.invalidateQueries({ queryKey: ['settlements'] });
  };

  const remove = useMutation({
    mutationFn: () => apiDelete(`/settlements/chains/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['settlements'] }); qc.invalidateQueries({ queryKey: ['deals'] }); router.push('/settlements'); },
  });

  const deposits = useMemo(() => chain?.entries.filter((e) => e.kind === 'DEPOSIT') ?? [], [chain]);
  const obligations = useMemo(() => chain?.entries.filter((e) => e.kind !== 'DEPOSIT') ?? [], [chain]);

  /** Opposite amounts between the same two parties — shown as a proposed net, offset only on confirmation. */
  const nets = useMemo(() => {
    const open = obligations.filter((e) => e.outstanding > 0 && e.status !== 'CANCELLED');
    const pairs = new Map<string, { a: Entry[]; b: Entry[]; p1: string; p2: string }>();
    for (const e of open) {
      const [p1, p2] = [e.debtorPartyId, e.creditorPartyId].sort();
      const k = `${p1}|${p2}`;
      const g = pairs.get(k) ?? { a: [], b: [], p1, p2 };
      (e.debtorPartyId === p1 ? g.a : g.b).push(e);
      pairs.set(k, g);
    }
    return [...pairs.values()].filter((g) => g.a.length && g.b.length).map((g) => {
      const sumA = g.a.reduce((s, e) => s + e.outstanding, 0);
      const sumB = g.b.reduce((s, e) => s + e.outstanding, 0);
      const top = (xs: Entry[]) => [...xs].sort((x, y) => y.outstanding - x.outstanding)[0];
      return { ...g, sumA, sumB, topA: top(g.a), topB: top(g.b) };
    });
  }, [obligations]);

  if (q.isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (q.isError || !chain) return <p className="text-sm text-destructive">{apiError(q.error, 'Chain not found.')}</p>;

  const removedNames = (ids: string[]) => ids.map((pid) => chain.originalChain.find((p) => p.id === pid)?.name ?? '—').join(', ');
  const latest = chain.revisions[chain.revisions.length - 1];
  const canApply = (e: Entry) => deposits.some((d) => d.status !== 'CANCELLED' && (d.deposit?.held ?? 0) > 0 &&
    d.debtorPartyId === e.debtorPartyId && d.creditorPartyId === e.creditorPartyId);

  return (
    <div>
      <Link href="/settlements" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Settlements
      </Link>
      <PageHeader
        title={`Chain ${chain.chainNo}`}
        description={`${chain.product ? `${chain.product.code} — ${chain.product.name} · ` : ''}${pathText(chain.originalChain)}`}
        actions={
          <>
            <StatusBadge status={chain.status} />
            <Button variant="outline" size="sm" onClick={() => printStatement(chain)}>
              <Printer className="size-4" /> Statement
            </Button>
            {can('settlement:create') && (
              <Button variant="outline" size="sm" onClick={() => setAction({ type: 'new', chain })}>
                <Plus className="size-4" /> Misc amount
              </Button>
            )}
            {can('settlement:update') && chain.intermediaries.length > 0 && (
              <Button size="sm" onClick={() => setWizard(true)}>Modify chain / remove party</Button>
            )}
          </>
        }
      />

      <div className="mb-4 inline-flex rounded-lg border border-border bg-card p-1" role="tablist">
        {([['structure', 'A. Trade structure'], ['deposits', 'B. Deposits'], ['settlement', 'C. Financial settlement']] as const).map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={cn('rounded-md px-3 py-1.5 text-sm font-medium transition-colors', tab === key ? 'bg-primary text-primary-foreground' : 'text-foreground/80 hover:bg-accent')}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'structure' && (
        <div className="space-y-5">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded-lg border border-border bg-card p-4">
              <p className="text-xs font-semibold uppercase text-muted-foreground">Original chain</p>
              <p className="mt-1 text-base font-medium">{pathText(chain.originalChain)}</p>
            </div>
            <div className="rounded-lg border border-border bg-card p-4">
              <p className="text-xs font-semibold uppercase text-muted-foreground">Billing now</p>
              <p className="mt-1 text-base font-medium">
                {latest ? latest.legs.map((l) => `${l.sellerParty.name} → ${l.buyerParty.name} @ ${rupees(l.rate)}`).join('; ') : 'As the original chain'}
              </p>
              {latest && <p className="text-xs text-muted-foreground">Since {formatDate(latest.effectiveDate)}</p>}
            </div>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Contracts</h2>
              {!chain.revisions.length && can('settlement:update') && (
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => setAdding(true)}><GitBranchPlus className="size-4" /> Add deal</Button>
                  {can('settlement:delete') && (
                    <Button variant="ghost" size="sm" className="text-destructive" disabled={remove.isPending}
                      onClick={() => { if (window.confirm(`Delete chain ${chain.chainNo}? The deals stay; its deposit entries are cancelled.`)) remove.mutate(); }}>
                      <Trash2 className="size-4" /> Delete chain
                    </Button>
                  )}
                </div>
              )}
            </div>
            {remove.isError && <p className="mb-2 text-sm text-destructive">{apiError(remove.error)}</p>}
            <div className="overflow-x-auto rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Deal</TableHead><TableHead>Date</TableHead><TableHead>Seller</TableHead><TableHead>Buyer</TableHead>
                    <TableHead className="text-right">Qty (MT)</TableHead><TableHead className="text-right">Rate</TableHead>
                    <TableHead className="text-right">Value</TableHead><TableHead className="text-right">Deposit</TableHead><TableHead>Due</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {chain.links.map(({ deal: d }) => (
                    <TableRow key={d.id}>
                      <TableCell className="font-medium">{d.dealNo}</TableCell>
                      <TableCell>{formatDate(d.date)}</TableCell>
                      <TableCell>{d.sellerParty?.name}</TableCell>
                      <TableCell>{d.buyerParty?.name}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatNumber(d.quantity, 3)}</TableCell>
                      <TableCell className="text-right tabular-nums">{rupees(d.rate)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatCurrency(num(d.rate) * num(d.quantity))}</TableCell>
                      <TableCell className="text-right tabular-nums">{d.deposit ? rupees(d.deposit) : '—'}</TableCell>
                      <TableCell>{formatDate(d.dueDate)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>

          <div>
            <h2 className="mb-2 text-sm font-semibold">History</h2>
            <ol className="space-y-3 border-l-2 border-border pl-4">
              <li>
                <p className="text-sm font-medium">Chain recorded — {formatDate(chain.createdAt)}</p>
                <p className="text-xs text-muted-foreground">{pathText(chain.originalChain)}{chain.notes ? ` · ${chain.notes}` : ''}</p>
              </li>
              {chain.revisions.map((r) => (
                <li key={r.id}>
                  <p className="text-sm font-medium">Revision {r.revisionNo} — effective {formatDate(r.effectiveDate)}</p>
                  <p className="text-xs">{REASON_LABEL[r.reason] ?? r.reason}{r.reasonNote ? ` — ${r.reasonNote}` : ''}</p>
                  {r.removedPartyIds.length > 0 && <p className="text-xs">Removed from billing: {removedNames(r.removedPartyIds)}</p>}
                  <p className="text-xs text-muted-foreground">
                    Billing: {r.legs.map((l) => `${l.sellerParty.name} → ${l.buyerParty.name}, ${formatNumber(l.quantity, 3)} MT @ ${rupees(l.rate)}`).join('; ')}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}

      {tab === 'deposits' && (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            The buyer pays the deposit to the seller. It is then applied against what the buyer owes, refunded, or deducted from the goods payment.
          </p>
          <EntriesTable entries={deposits} variant="deposits" onAction={setAction} />
        </div>
      )}

      {tab === 'settlement' && (
        <div className="space-y-5">
          <EntriesTable entries={obligations} variant="obligations" onAction={setAction} canApplyDeposit={canApply} />

          {nets.length > 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 dark:bg-amber-950/20">
              <h2 className="text-sm font-semibold">Proposed net settlement</h2>
              <p className="mb-2 text-xs text-muted-foreground">Amounts in both directions between the same two parties. They stay separate until an authorised user confirms the offset.</p>
              <div className="space-y-2">
                {nets.map((g) => {
                  const n1 = chain.originalChain.find((p) => p.id === g.p1)?.name ?? g.topA.debtorParty.name;
                  const n2 = chain.originalChain.find((p) => p.id === g.p2)?.name ?? g.topA.creditorParty.name;
                  const net = g.sumA - g.sumB;
                  return (
                    <div key={g.p1 + g.p2} className="flex flex-wrap items-center gap-3 text-sm">
                      <span>{n1} owes {n2} {rupees(g.sumA)}; {n2} owes {n1} {rupees(g.sumB)} →</span>
                      <b>{net >= 0 ? `${n1} pays ${n2} ${rupees(net)}` : `${n2} pays ${n1} ${rupees(-net)}`}</b>
                      {can('settlement:approve') && (
                        <Button size="sm" variant="outline" onClick={() => setAction({ type: 'offset', a: g.topA, b: g.topB })}>
                          Confirm offset {g.topA.entryNo} ↔ {g.topB.entryNo}
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <h2 className="mb-2 text-sm font-semibold">Party-wise position (this chain)</h2>
            <PositionsTable rows={chain.parties} link />
          </div>
        </div>
      )}

      <EntryActionModal action={action} chain={chain} onClose={() => setAction(null)} onDone={refresh} />
      {wizard && (
        <ModifyChainWizard chain={chain} onClose={() => setWizard(false)}
          onDone={(c) => { setWizard(false); qc.setQueryData(['settlement-chain', id], c); refresh(); qc.invalidateQueries({ queryKey: ['deals'] }); setTab('settlement'); }} />
      )}
      {adding && <AddDealModal chain={chain} onClose={() => setAdding(false)} onDone={() => { setAdding(false); refresh(); qc.invalidateQueries({ queryKey: ['deals'] }); }} />}
    </div>
  );
}

/** Extend the chain with a deal that sells to its first seller, or buys from its final buyer. */
function AddDealModal({ chain, onClose, onDone }: { chain: Chain; onClose: () => void; onDone: () => void }) {
  const [dealId, setDealId] = useState('');
  const [at, setAt] = useState<'start' | 'end'>('end');
  const first = chain.links[0]?.deal;
  const last = chain.links[chain.links.length - 1]?.deal;
  const add = useMutation({
    mutationFn: () => apiPost<Chain>(`/settlements/chains/${chain.id}/deals`, { dealId, at }),
    onSuccess: onDone,
  });
  return (
    <Modal open onClose={onClose} title={`Add a deal to ${chain.chainNo}`}
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={!dealId || add.isPending} onClick={() => add.mutate()}>{add.isPending ? 'Adding…' : 'Add'}</Button></>}>
      <div className="space-y-3">
        <Select value={at} onChange={(e) => { setAt(e.target.value as 'start' | 'end'); setDealId(''); }}>
          <option value="end">At the end — sold by {last?.buyerParty?.name}</option>
          <option value="start">At the start — sold to {first?.sellerParty?.name}</option>
        </Select>
        <Combobox
          endpoint="/deals"
          params={at === 'end' ? { sellerPartyId: last?.buyerPartyId, productId: chain.product?.id } : { buyerPartyId: first?.sellerPartyId, productId: chain.product?.id }}
          value={dealId}
          onChange={(v) => setDealId(v)}
          mapLabel={(d) => `${d.dealNo} · ${d.sellerParty?.name} → ${d.buyerParty?.name} · ${formatNumber(d.quantity, 3)} MT @ ${rupees(d.rate)}${d.chainLink ? ` · in ${d.chainLink.chain.chainNo}` : ''}`}
          placeholder="Pick the deal…"
        />
        {add.isError && <p className="text-sm text-destructive">{apiError(add.error)}</p>}
      </div>
    </Modal>
  );
}
