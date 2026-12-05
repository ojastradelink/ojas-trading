'use client';

import { useMutation } from '@tanstack/react-query';
import { ArrowLeftRight, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { apiPost } from '@/lib/api';
import { useAuth } from '@/lib/auth-store';
import { formatNumber } from '@/lib/format';
import { apiError, type Chain, type Entry, KIND_LABEL, num, REASON_LABEL, rupees, STATUS_LABEL } from '@/lib/settlement';
import { cn } from '@/lib/utils';

interface Preview {
  legs: { position: number; sellerPartyId: string; buyerPartyId: string; quantity: number; rate: number; sellerParty: { name: string }; buyerParty: { name: string }; contracts: string[] }[];
  differences: {
    key: string; dealId: string; dealNo: string; debtorPartyId: string; creditorPartyId: string; amount: number;
    quantity: number; rateDiff: number; contractRate: number; billingRate: number; dependsOnKey: string | null;
  }[];
  skippedDifferences: { entryNo: string; dealNo?: string }[];
  deposits: { entry: Entry; held: number; unpaid: number; proposal: DepositPlan & { depositEntryId: string } }[];
  openEntries: { entry: Entry; proposal: { entryId: string; action: OpenAction } }[];
}

interface Row {
  key: string; include: boolean; kind: 'PRICE_DIFFERENCE' | 'MISC'; dealId: string | null; dealNo?: string;
  debtorPartyId: string; creditorPartyId: string; amount: string; quantity?: number; rateDiff?: number;
  dependsOnKey: string | null; description: string; basis?: string;
}
interface DepositPlan { applyAmount: number; applyToKey: string | null; refundAmount: number; goodsAdjustAmount: number; cancelUnpaid: boolean; reason?: string }
type OpenAction = 'KEEP' | 'CANCEL' | 'SETTLED' | 'DISPUTED';

const STEPS = ['Change', 'Differences', 'Deposits & open items', 'Confirm'];
const today = () => new Date().toISOString().slice(0, 10);

/**
 * Modify Chain / Remove Party. The system proposes; the user confirms or edits
 * every entry before anything is saved. Nothing is settled or cancelled on its own.
 */
export function ModifyChainWizard({ chain, onClose, onDone }: { chain: Chain; onClose: () => void; onDone: (c: Chain) => void }) {
  const canApprove = useAuth((s) => s.can('settlement:approve'));
  const [step, setStep] = useState(0);
  const [removed, setRemoved] = useState<string[]>(chain.intermediaries.map((p) => p.id));
  const [effectiveDate, setEffectiveDate] = useState(today());
  const [reason, setReason] = useState('DIRECT_BILLING');
  const [reasonNote, setReasonNote] = useState('');
  const [rates, setRates] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [deposits, setDeposits] = useState<Record<string, DepositPlan>>({});
  const [open, setOpen] = useState<Record<string, { action: OpenAction; reason: string }>>({});
  const [localError, setLocalError] = useState('');

  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of chain.originalChain) m.set(p.id, p.name);
    return m;
  }, [chain]);
  const nm = (id: string) => names.get(id) ?? '—';

  const load = useMutation({
    mutationFn: (billingRates: (number | null)[]) =>
      apiPost<Preview>(`/settlements/chains/${chain.id}/revisions/preview`, { removePartyIds: removed, billingRates }),
    onSuccess: (p) => {
      setPreview(p);
      setRates(p.legs.map((l) => String(l.rate)));
      setRows(p.differences.map((d) => ({
        key: d.key, include: true, kind: 'PRICE_DIFFERENCE', dealId: d.dealId, dealNo: d.dealNo,
        debtorPartyId: d.debtorPartyId, creditorPartyId: d.creditorPartyId, amount: String(d.amount),
        quantity: d.quantity, rateDiff: d.rateDiff, dependsOnKey: d.dependsOnKey,
        description: `Price difference on ${d.dealNo}`,
        basis: `(${rupees(d.contractRate)} − ${rupees(d.billingRate)}) × ${formatNumber(d.quantity, 3)} MT`,
      })));
      setDeposits(Object.fromEntries(p.deposits.map((d) => [d.proposal.depositEntryId, { ...d.proposal, reason: '' }])));
      setOpen(Object.fromEntries(p.openEntries.map((o) => [o.entry.id, { action: 'KEEP' as OpenAction, reason: '' }])));
    },
  });

  // Recalculate when the removed parties change on step 1.
  useEffect(() => { setPreview(null); }, [removed]);

  const commit = useMutation({
    mutationFn: () => apiPost<Chain>(`/settlements/chains/${chain.id}/revisions`, body()),
    onSuccess: (c) => onDone(c),
  });

  const included = rows.filter((r) => r.include && num(r.amount) > 0);
  function body() {
    const keys = new Set(included.map((r) => r.key));
    return {
      effectiveDate, reason, reasonNote: reasonNote || null, removePartyIds: removed,
      legs: (preview?.legs ?? []).map((l, i) => ({ sellerPartyId: l.sellerPartyId, buyerPartyId: l.buyerPartyId, quantity: l.quantity, rate: num(rates[i] ?? l.rate) })),
      entries: included.map((r) => ({
        key: r.key, dealId: r.dealId, kind: r.kind, debtorPartyId: r.debtorPartyId, creditorPartyId: r.creditorPartyId,
        amount: num(r.amount), quantity: r.quantity ?? null, rateDiff: r.rateDiff ?? null,
        description: r.description || null, dueDate: effectiveDate,
        dependsOnKey: r.dependsOnKey && keys.has(r.dependsOnKey) ? r.dependsOnKey : null,
      })),
      deposits: Object.entries(deposits).map(([depositEntryId, d]) => ({
        depositEntryId,
        applyAmount: d.applyToKey && keys.has(d.applyToKey) ? num(d.applyAmount) : 0,
        applyToKey: d.applyToKey && keys.has(d.applyToKey) ? d.applyToKey : null,
        refundAmount: num(d.refundAmount), goodsAdjustAmount: num(d.goodsAdjustAmount),
        cancelUnpaid: d.cancelUnpaid, reason: d.reason || null,
      })),
      openEntries: Object.entries(open).map(([entryId, o]) => ({ entryId, action: o.action, reason: o.reason || null })),
    };
  }

  function next() {
    setLocalError('');
    if (step === 0) {
      if (!removed.length) return setLocalError('Pick at least one party to remove from the billing.');
      load.mutate(rates.length && preview ? rates.map((r) => (r === '' ? null : num(r))) : [], { onSuccess: () => setStep(1) });
      return;
    }
    if (step === 1) {
      const bad = rows.find((r) => r.include && (!r.debtorPartyId || !r.creditorPartyId || r.debtorPartyId === r.creditorPartyId || num(r.amount) <= 0));
      if (bad) return setLocalError('Every included entry needs a payer, a different receiver and an amount.');
    }
    if (step === 2) {
      for (const d of preview?.deposits ?? []) {
        const plan = deposits[d.entry.id];
        const used = num(plan.applyAmount) + num(plan.refundAmount) + num(plan.goodsAdjustAmount);
        if (used > d.held + 0.001) return setLocalError(`${d.entry.entryNo}: only ${rupees(d.held)} is held.`);
        if (num(plan.applyAmount) > 0 && !(plan.applyToKey && included.some((r) => r.key === plan.applyToKey))) {
          return setLocalError(`${d.entry.entryNo}: choose an included entry to apply the deposit against.`);
        }
      }
      const cancelNoReason = Object.entries(open).find(([, o]) => o.action === 'CANCEL' && !o.reason.trim());
      if (cancelNoReason) return setLocalError('Give a reason for every entry you cancel.');
    }
    setStep((s) => s + 1);
  }

  const setRow = (key: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const setDep = (id: string, patch: Partial<DepositPlan>) => setDeposits((s) => ({ ...s, [id]: { ...s[id], ...patch } }));

  // ── Step bodies ──
  const step0 = (
    <div className="space-y-4">
      <div>
        <Label>Remove from the billing</Label>
        <p className="mb-2 text-xs text-muted-foreground">Only a middle party can be removed. Its original contracts and every amount it owes or is owed stay on record.</p>
        <div className="flex flex-wrap gap-2">
          {chain.intermediaries.map((p) => {
            const on = removed.includes(p.id);
            return (
              <button key={p.id} type="button"
                onClick={() => setRemoved((r) => (on ? r.filter((x) => x !== p.id) : [...r, p.id]))}
                className={cn('rounded-full border px-3 py-1 text-sm', on ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:bg-accent')}>
                {p.name}
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-sm">
          Original: {chain.originalChain.map((p) => p.name).join(' → ')}<br />
          Revised: <b>{chain.originalChain.filter((p) => !removed.includes(p.id)).map((p) => p.name).join(' → ')}</b>
        </p>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label>Effective date</Label>
          <Input type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label>Why is the billing changing?</Label>
          <Select value={reason} onChange={(e) => setReason(e.target.value)}>
            {Object.entries(REASON_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label>Note</Label>
          <Textarea rows={2} value={reasonNote} onChange={(e) => setReasonNote(e.target.value)} placeholder="Who agreed, reference…" />
        </div>
      </div>
    </div>
  );

  const legsBlock = preview && (
    <div className="rounded-md border border-border bg-muted/30 p-3">
      <p className="mb-2 text-xs font-semibold uppercase text-muted-foreground">Revised billing</p>
      <div className="space-y-2">
        {preview.legs.map((l, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">{l.sellerParty.name} → {l.buyerParty.name}</span>
            <span className="text-muted-foreground">{formatNumber(l.quantity, 3)} MT · replaces {l.contracts.join(', ')} · billed @</span>
            <Input className="h-8 w-32" type="number" min={0} value={rates[i] ?? ''} onChange={(e) => setRates((r) => r.map((x, j) => (j === i ? e.target.value : x)))} />
          </div>
        ))}
      </div>
      <div className="mt-2 flex items-center justify-between">
        <p className="text-xs text-muted-foreground">Defaults to the first seller&apos;s rate. Each contract is washed out at this rate: (contract rate − billing rate) × qty, paid by the buyer to the seller.</p>
        <Button size="sm" variant="outline" disabled={load.isPending}
          onClick={() => load.mutate(rates.map((r) => (r === '' ? null : num(r))))}>
          {load.isPending ? 'Calculating…' : 'Recalculate'}
        </Button>
      </div>
    </div>
  );

  const partySelect = (value: string, onChange: (v: string) => void) => (
    <Select className="h-8" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">—</option>
      {chain.originalChain.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </Select>
  );

  const step1 = (
    <div className="space-y-3">
      {legsBlock}
      {!!preview?.skippedDifferences.length && (
        <p className="text-xs text-amber-700">Already recorded, not recalculated: {preview.skippedDifferences.map((s) => `${s.entryNo} (${s.dealNo})`).join(', ')}. Cancel one first to recalculate it.</p>
      )}
      {rows.length === 0 && <p className="text-sm text-muted-foreground">No price differences: every contract is at the billing rate.</p>}
      {rows.map((r) => (
        <div key={r.key} className={cn('rounded-md border border-border p-3', !r.include && 'opacity-50')}>
          <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
            <input type="checkbox" checked={r.include} onChange={(e) => setRow(r.key, { include: e.target.checked })} />
            <Badge>{r.kind === 'MISC' ? 'Miscellaneous' : `Difference · ${r.dealNo}`}</Badge>
            {r.basis && <span className="text-xs text-muted-foreground">{r.basis}</span>}
            {r.kind === 'MISC' && (
              <Button variant="ghost" size="icon" className="ml-auto" title="Remove" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
                <Trash2 className="size-4" />
              </Button>
            )}
          </div>
          <div className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[1fr_auto_1fr_8rem]">
            <div className="space-y-1"><Label className="text-xs">Payer</Label>{partySelect(r.debtorPartyId, (v) => setRow(r.key, { debtorPartyId: v }))}</div>
            <Button variant="outline" size="icon" title="Swap direction" onClick={() => setRow(r.key, { debtorPartyId: r.creditorPartyId, creditorPartyId: r.debtorPartyId })}>
              <ArrowLeftRight className="size-4" />
            </Button>
            <div className="space-y-1"><Label className="text-xs">Receiver</Label>{partySelect(r.creditorPartyId, (v) => setRow(r.key, { creditorPartyId: v }))}</div>
            <div className="space-y-1"><Label className="text-xs">Amount ₹</Label>
              <Input className="h-8" type="number" min={0} step="0.01" value={r.amount} onChange={(e) => setRow(r.key, { amount: e.target.value })} /></div>
          </div>
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <Label className="text-xs">Payable</Label>
              <Select className="h-8" value={r.dependsOnKey ?? ''} onChange={(e) => setRow(r.key, { dependsOnKey: e.target.value || null })}>
                <option value="">Independently</option>
                {rows.filter((x) => x.key !== r.key).map((x) => (
                  <option key={x.key} value={x.key}>After {nm(x.debtorPartyId)} pays {nm(x.creditorPartyId)}{x.dealNo ? ` (${x.dealNo})` : ''}</option>
                ))}
              </Select>
            </div>
            <div className="space-y-1"><Label className="text-xs">Description</Label>
              <Input className="h-8" value={r.description} onChange={(e) => setRow(r.key, { description: e.target.value })} /></div>
          </div>
        </div>
      ))}
      <Button variant="outline" size="sm" onClick={() => setRows((rs) => [...rs, {
        key: `misc:${Date.now()}`, include: true, kind: 'MISC', dealId: null, debtorPartyId: '', creditorPartyId: '',
        amount: '', dependsOnKey: null, description: '',
      }])}>
        <Plus className="size-4" /> Add miscellaneous amount
      </Button>
    </div>
  );

  const step2 = (
    <div className="space-y-4">
      <div>
        <p className="mb-2 text-xs font-semibold uppercase text-muted-foreground">Deposits on the changed contracts</p>
        {!preview?.deposits.length && <p className="text-sm text-muted-foreground">No deposits on these contracts.</p>}
        <div className="space-y-2">
          {preview?.deposits.map((d) => {
            const plan = deposits[d.entry.id];
            const targets = included.filter((r) => r.debtorPartyId === d.entry.debtorPartyId && r.creditorPartyId === d.entry.creditorPartyId);
            const left = d.held - num(plan.applyAmount) - num(plan.refundAmount) - num(plan.goodsAdjustAmount);
            return (
              <div key={d.entry.id} className="rounded-md border border-border p-3 text-sm">
                <p className="mb-2">
                  <b>{d.entry.entryNo}</b> · {d.entry.deal?.dealNo} · paid by {d.entry.debtorParty.name} to {d.entry.creditorParty.name} ·{' '}
                  {rupees(d.entry.amount)} · <span className="font-medium">{rupees(d.held)} held</span>
                  {d.unpaid > 0 && <span className="text-amber-700"> · {rupees(d.unpaid)} not yet paid</span>}
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                  <div className="space-y-1 sm:col-span-2">
                    <Label className="text-xs">Apply against</Label>
                    <Select className="h-8" value={plan.applyToKey ?? ''} onChange={(e) => setDep(d.entry.id, { applyToKey: e.target.value || null })}>
                      <option value="">—</option>
                      {targets.map((t) => <option key={t.key} value={t.key}>{t.description || t.key} · {rupees(t.amount)}</option>)}
                    </Select>
                  </div>
                  <div className="space-y-1"><Label className="text-xs">Apply ₹</Label>
                    <Input className="h-8" type="number" min={0} value={String(plan.applyAmount)} onChange={(e) => setDep(d.entry.id, { applyAmount: num(e.target.value) })} /></div>
                  <div className="space-y-1"><Label className="text-xs">Refund ₹</Label>
                    <Input className="h-8" type="number" min={0} value={String(plan.refundAmount)} onChange={(e) => setDep(d.entry.id, { refundAmount: num(e.target.value) })} /></div>
                  <div className="space-y-1"><Label className="text-xs">Deducted from goods ₹</Label>
                    <Input className="h-8" type="number" min={0} value={String(plan.goodsAdjustAmount)} onChange={(e) => setDep(d.entry.id, { goodsAdjustAmount: num(e.target.value) })} /></div>
                  <div className="space-y-1 sm:col-span-3"><Label className="text-xs">Note</Label>
                    <Input className="h-8" value={plan.reason ?? ''} onChange={(e) => setDep(d.entry.id, { reason: e.target.value })} /></div>
                </div>
                <p className={cn('mt-1 text-xs', left < -0.001 ? 'text-destructive' : 'text-muted-foreground')}>
                  {left > 0.001 ? `${rupees(left)} stays held by ${d.entry.creditorParty.name}.` : left < -0.001 ? 'More than is held.' : 'Fully accounted for.'}
                  {num(plan.refundAmount) > 0 && ` Refund: ${d.entry.creditorParty.name} → ${d.entry.debtorParty.name}.`}
                </p>
                {d.unpaid > 0 && d.entry.deposit?.paid === 0 && (
                  <label className={cn('mt-1 flex items-center gap-2 text-xs', !canApprove && 'opacity-50')}>
                    <input type="checkbox" disabled={!canApprove} checked={plan.cancelUnpaid} onChange={(e) => setDep(d.entry.id, { cancelUnpaid: e.target.checked })} />
                    Cancel this unpaid deposit{!canApprove && ' (needs approval rights)'}
                  </label>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div>
        <p className="mb-2 text-xs font-semibold uppercase text-muted-foreground">Other open items involving the removed parties</p>
        {!preview?.openEntries.length && <p className="text-sm text-muted-foreground">None.</p>}
        <div className="space-y-2">
          {preview?.openEntries.map(({ entry: e }) => {
            const o = open[e.id];
            return (
              <div key={e.id} className="grid grid-cols-1 items-end gap-2 rounded-md border border-border p-3 text-sm sm:grid-cols-[1fr_12rem_1fr]">
                <div>
                  <b>{e.entryNo}</b> · {KIND_LABEL[e.kind]} · {e.debtorParty.name} → {e.creditorParty.name}<br />
                  <span className="text-muted-foreground">{rupees(e.outstanding)} outstanding · {STATUS_LABEL[e.status]}</span>
                </div>
                <Select className="h-8" value={o.action} onChange={(ev) => setOpen((s) => ({ ...s, [e.id]: { ...o, action: ev.target.value as OpenAction } }))}>
                  <option value="KEEP">Remains payable</option>
                  <option value="SETTLED">Already settled</option>
                  <option value="DISPUTED">Disputed</option>
                  <option value="CANCEL" disabled={!canApprove}>Cancel (authorised){!canApprove ? ' — needs approval' : ''}</option>
                </Select>
                <Input className="h-8" placeholder={o.action === 'CANCEL' ? 'Reason (required)' : 'Note'} value={o.reason}
                  onChange={(ev) => setOpen((s) => ({ ...s, [e.id]: { ...o, reason: ev.target.value } }))} />
              </div>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">To refund, apply or transfer an amount differently, keep it here and use the entry&apos;s actions afterwards.</p>
      </div>
    </div>
  );

  const b = step === 3 ? body() : null;
  const step3 = b && (
    <div className="space-y-3 text-sm">
      <p><b>Billing from {effectiveDate}:</b> {preview?.legs.map((l, i) => `${l.sellerParty.name} → ${l.buyerParty.name} @ ${rupees(num(rates[i]))}`).join('; ')}</p>
      <p><b>Reason:</b> {REASON_LABEL[reason]}{reasonNote ? ` — ${reasonNote}` : ''}</p>
      <div>
        <b>New entries</b>
        {b.entries.length === 0 ? <p className="text-muted-foreground">None.</p> : (
          <ul className="ml-4 list-disc">
            {b.entries.map((e) => <li key={e.key}>{nm(e.debtorPartyId)} pays {nm(e.creditorPartyId)} {rupees(e.amount)} — {e.description}{e.dependsOnKey ? ' (after the payment it depends on)' : ''}</li>)}
          </ul>
        )}
      </div>
      <div>
        <b>Deposits</b>
        <ul className="ml-4 list-disc">
          {preview?.deposits.map((d) => {
            const p = b.deposits.find((x) => x.depositEntryId === d.entry.id)!;
            const parts = [
              p.applyAmount > 0 && `${rupees(p.applyAmount)} applied`,
              p.refundAmount > 0 && `${rupees(p.refundAmount)} refunded by ${d.entry.creditorParty.name}`,
              p.goodsAdjustAmount > 0 && `${rupees(p.goodsAdjustAmount)} deducted from goods payment`,
              p.cancelUnpaid && 'cancelled (unpaid)',
            ].filter(Boolean);
            return <li key={d.entry.id}>{d.entry.entryNo}: {parts.length ? parts.join(', ') : 'no change'}</li>;
          })}
          {!preview?.deposits.length && <li className="text-muted-foreground">None.</li>}
        </ul>
      </div>
      {b.openEntries.some((o) => o.action !== 'KEEP') && (
        <div>
          <b>Open items</b>
          <ul className="ml-4 list-disc">
            {b.openEntries.filter((o) => o.action !== 'KEEP').map((o) => {
              const e = preview!.openEntries.find((x) => x.entry.id === o.entryId)!.entry;
              return <li key={o.entryId}>{e.entryNo}: {o.action.toLowerCase()}{o.reason ? ` — ${o.reason}` : ''}</li>;
            })}
          </ul>
        </div>
      )}
      <p className="text-xs text-muted-foreground">The original contracts stay as they are. This adds a billing revision and the entries above; it can&apos;t be edited later, only corrected with new entries, payments or authorised cancellations.</p>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} aria-hidden />
      <div className="relative z-10 flex max-h-[92vh] w-full max-w-3xl flex-col rounded-lg border border-border bg-background shadow-lg">
        <div className="border-b border-border px-5 py-3">
          <h2 className="text-sm font-semibold">Modify chain {chain.chainNo} / remove party</h2>
          <ol className="mt-2 flex flex-wrap gap-2 text-xs">
            {STEPS.map((s, i) => (
              <li key={s} className={cn('rounded-full px-2 py-0.5', i === step ? 'bg-primary text-primary-foreground' : i < step ? 'bg-secondary' : 'text-muted-foreground')}>
                {i + 1}. {s}
              </li>
            ))}
          </ol>
        </div>
        <div className="flex-1 overflow-y-auto p-5">
          {step === 0 && step0}
          {step === 1 && step1}
          {step === 2 && step2}
          {step === 3 && step3}
          {(localError || load.isError || commit.isError) && (
            <p className="mt-3 text-sm text-destructive">{localError || apiError(load.error ?? commit.error)}</p>
          )}
        </div>
        <div className="flex justify-between gap-2 border-t border-border px-5 py-3">
          <Button variant="outline" onClick={step === 0 ? onClose : () => { setLocalError(''); setStep((s) => s - 1); }}>
            {step === 0 ? 'Cancel' : 'Back'}
          </Button>
          {step < 3 ? (
            <Button onClick={next} disabled={load.isPending}>{load.isPending ? 'Calculating…' : 'Next'}</Button>
          ) : (
            <Button onClick={() => commit.mutate()} disabled={commit.isPending}>{commit.isPending ? 'Saving…' : 'Confirm and save'}</Button>
          )}
        </div>
      </div>
    </div>
  );
}
