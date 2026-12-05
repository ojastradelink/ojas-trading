'use client';

import { useMutation } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { apiPatch, apiPost } from '@/lib/api';
import { apiError, ALLOCATION_LABEL, type Allocation, type Chain, type Entry, KIND_LABEL, rupees } from '@/lib/settlement';

export type EntryAction =
  | { type: 'payment'; entry: Entry }
  | { type: 'apply'; entry: Entry }
  | { type: 'goods'; entry: Entry }
  | { type: 'refund'; entry: Entry }
  | { type: 'cancel'; entry: Entry }
  | { type: 'dispute'; entry: Entry }
  | { type: 'void'; entry: Entry; allocation: Allocation }
  | { type: 'offset'; a: Entry; b: Entry }
  | { type: 'new'; chain?: Chain | null };

const today = () => new Date().toISOString().slice(0, 10);
const TITLE: Record<EntryAction['type'], string> = {
  payment: 'Record payment', apply: 'Apply a deposit', goods: 'Deducted from goods payment', refund: 'Refund deposit',
  cancel: 'Cancel entry', dispute: 'Dispute', void: 'Void', offset: 'Confirm offset', new: 'New settlement entry',
};

/** One dialog for every change to the ledger. Everything is recorded; nothing is deleted. */
export function EntryActionModal({ action, chain, onClose, onDone }: {
  action: EntryAction | null;
  chain?: Chain | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [f, setF] = useState<Record<string, string>>({});
  const set = (k: string, v: string) => setF((s) => ({ ...s, [k]: v }));

  // Sensible defaults per action.
  useEffect(() => {
    if (!action) return;
    const e = 'entry' in action ? action.entry : null;
    const held = e?.deposit?.held ?? 0;
    switch (action.type) {
      case 'payment': setF({ amount: String(e!.outstanding), date: today() }); break;
      case 'goods': setF({ amount: String(held), date: today() }); break;
      case 'refund': setF({ amount: String(held), dueDate: '' }); break;
      case 'dispute': setF({ notes: e!.notes ?? '' }); break;
      case 'offset': setF({ amount: String(Math.min(action.a.outstanding, action.b.outstanding)), date: today() }); break;
      case 'apply': {
        const first = depositsFor(e!)[0];
        setF({ counterEntryId: first?.id ?? '', amount: first ? String(Math.min(first.deposit!.held, e!.outstanding)) : '' , date: today() });
        break;
      }
      case 'new': setF({ kind: 'MISC', chainId: action.chain?.id ?? '' }); break;
      default: setF({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action]);

  /** Paid deposits the same payer gave the same receiver, with money still held. */
  function depositsFor(e: Entry) {
    return (chain?.entries ?? []).filter((d) => d.kind === 'DEPOSIT' && d.status !== 'CANCELLED' && d.id !== e.id &&
      d.debtorPartyId === e.debtorPartyId && d.creditorPartyId === e.creditorPartyId && (d.deposit?.held ?? 0) > 0);
  }

  const run = useMutation({
    mutationFn: async () => {
      if (!action) return;
      const amount = Number(f.amount);
      switch (action.type) {
        case 'payment':
          return apiPost(`/settlements/entries/${action.entry.id}/allocations`, {
            kind: 'PAYMENT', amount, date: f.date || undefined, reference: f.reference || null, mode: f.mode || null, notes: f.notes || null,
          });
        case 'apply':
          return apiPost(`/settlements/entries/${action.entry.id}/allocations`, {
            kind: 'DEPOSIT_APPLIED', amount, counterEntryId: f.counterEntryId, date: f.date || undefined, notes: f.notes || null,
          });
        case 'goods':
          return apiPost(`/settlements/entries/${action.entry.id}/allocations`, {
            kind: 'ADJUSTED_IN_GOODS_PAYMENT', amount, date: f.date || undefined, notes: f.notes || null,
          });
        case 'refund':
          return apiPost(`/settlements/entries/${action.entry.id}/refund`, { amount, dueDate: f.dueDate || null, description: f.description || null });
        case 'cancel':
          return apiPost(`/settlements/entries/${action.entry.id}/cancel`, { reason: f.reason ?? '' });
        case 'dispute':
          return apiPatch(`/settlements/entries/${action.entry.id}`, { disputed: !action.entry.disputed, notes: f.notes || null });
        case 'void':
          return apiPost(`/settlements/allocations/${action.allocation.id}/void`, { reason: f.reason ?? '' });
        case 'offset':
          return apiPost('/settlements/offsets', { entryAId: action.a.id, entryBId: action.b.id, amount, date: f.date || undefined, notes: f.notes || null });
        case 'new':
          return apiPost('/settlements/entries', {
            chainId: f.chainId || null, dealId: f.dealId || null, kind: f.kind, amount,
            debtorPartyId: f.debtorPartyId, creditorPartyId: f.creditorPartyId,
            description: f.description || null, dueDate: f.dueDate || null,
            dependsOnEntryId: f.dependsOnEntryId || null, documentRef: f.documentRef || null, notes: f.notes || null,
          });
      }
    },
    onSuccess: () => { onDone(); close(); },
  });

  function close() { run.reset(); setF({}); onClose(); }
  if (!action) return null;

  const e = 'entry' in action ? action.entry : null;
  const amountField = (label: string, hint?: string) => (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Input type="number" min={0} step="0.01" value={f.amount ?? ''} onChange={(ev) => set('amount', ev.target.value)} />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
  const dateField = (key = 'date', label = 'Date') => (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Input type="date" value={f[key] ?? ''} onChange={(ev) => set(key, ev.target.value)} />
    </div>
  );
  const textField = (key: string, label: string, placeholder?: string) => (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Input value={f[key] ?? ''} placeholder={placeholder} onChange={(ev) => set(key, ev.target.value)} />
    </div>
  );
  const notesField = (key = 'notes', label = 'Notes') => (
    <div className="space-y-1.5 sm:col-span-2">
      <Label>{label}</Label>
      <Textarea rows={2} value={f[key] ?? ''} onChange={(ev) => set(key, ev.target.value)} />
    </div>
  );

  let body: React.ReactNode = null;
  let canSubmit = true;
  switch (action.type) {
    case 'payment':
      body = (
        <>
          {amountField('Amount paid (₹)', `${e!.debtorParty.name} → ${e!.creditorParty.name} · ${rupees(e!.outstanding)} outstanding`)}
          {dateField()}
          {textField('reference', 'Payment reference', 'UTR / cheque no.')}
          {textField('mode', 'Mode', 'RTGS, NEFT, cheque, cash…')}
          {e!.awaiting && (
            <p className="text-xs text-amber-700 sm:col-span-2">
              This amount is payable after {e!.dependsOn?.entryNo} is received, which is still open. Record it only if it was actually paid.
            </p>
          )}
          {notesField()}
        </>
      );
      canSubmit = Number(f.amount) > 0;
      break;
    case 'apply': {
      const options = depositsFor(e!);
      const chosen = options.find((d) => d.id === f.counterEntryId);
      body = options.length ? (
        <>
          <div className="space-y-1.5 sm:col-span-2">
            <Label>Deposit</Label>
            <Select value={f.counterEntryId ?? ''} onChange={(ev) => set('counterEntryId', ev.target.value)}>
              {options.map((d) => (
                <option key={d.id} value={d.id}>{d.entryNo} · {d.deal?.dealNo ?? ''} · {rupees(d.deposit!.held)} held</option>
              ))}
            </Select>
          </div>
          {amountField('Amount to apply (₹)', chosen ? `Up to ${rupees(Math.min(chosen.deposit!.held, e!.outstanding))}` : undefined)}
          {dateField()}
          {notesField()}
        </>
      ) : (
        <p className="text-sm text-muted-foreground sm:col-span-2">
          No paid deposit from {e!.debtorParty.name} is held by {e!.creditorParty.name} in this chain.
        </p>
      );
      canSubmit = !!chosen && Number(f.amount) > 0;
      break;
    }
    case 'goods':
      body = (
        <>
          {amountField('Amount deducted (₹)', `${e!.debtorParty.name} deducted this deposit from the goods payment to ${e!.creditorParty.name}. ${rupees(e!.deposit?.held)} held.`)}
          {dateField()}
          {notesField()}
        </>
      );
      canSubmit = Number(f.amount) > 0;
      break;
    case 'refund':
      body = (
        <>
          {amountField('Refund amount (₹)', `${e!.creditorParty.name} returns it to ${e!.debtorParty.name}. ${rupees(e!.deposit?.held)} held.`)}
          {dateField('dueDate', 'Due by')}
          {notesField('description', 'Description')}
        </>
      );
      canSubmit = Number(f.amount) > 0;
      break;
    case 'cancel':
      body = (
        <>
          <p className="text-sm sm:col-span-2">
            {e!.entryNo} · {KIND_LABEL[e!.kind]} · {e!.debtorParty.name} → {e!.creditorParty.name} · {rupees(e!.amount)}.
            It stays in the ledger, marked cancelled, with your reason.
          </p>
          {notesField('reason', 'Reason (required)')}
        </>
      );
      canSubmit = !!f.reason?.trim();
      break;
    case 'dispute':
      body = (
        <>
          <p className="text-sm sm:col-span-2">
            {e!.disputed ? `Clear the dispute on ${e!.entryNo}.` : `Mark ${e!.entryNo} as disputed. It stays payable but is flagged until cleared.`}
          </p>
          {notesField()}
        </>
      );
      break;
    case 'void':
      body = (
        <>
          <p className="text-sm sm:col-span-2">
            Void the {ALLOCATION_LABEL[action.allocation.kind].toLowerCase()} of {rupees(action.allocation.amount)} on {e!.entryNo}
            {action.allocation.reference ? ` (ref ${action.allocation.reference})` : ''}.
            {action.allocation.kind === 'OFFSET' ? ' Both sides of the offset are voided.' : ''} The record is kept, marked void.
          </p>
          {notesField('reason', 'Reason (required)')}
        </>
      );
      canSubmit = !!f.reason?.trim();
      break;
    case 'offset':
      body = (
        <>
          <div className="space-y-1 text-sm sm:col-span-2">
            <p>{action.a.entryNo}: {action.a.debtorParty.name} owes {action.a.creditorParty.name} {rupees(action.a.outstanding)}</p>
            <p>{action.b.entryNo}: {action.b.debtorParty.name} owes {action.b.creditorParty.name} {rupees(action.b.outstanding)}</p>
            <p className="text-muted-foreground">The same amount is settled on both, so only the difference remains to be paid.</p>
          </div>
          {amountField('Offset amount (₹)')}
          {dateField()}
          {notesField()}
        </>
      );
      canSubmit = Number(f.amount) > 0;
      break;
    case 'new': {
      const deals = chain?.links.map((l) => l.deal) ?? [];
      body = (
        <>
          <div className="space-y-1.5">
            <Label>Type</Label>
            <Select value={f.kind ?? 'MISC'} onChange={(ev) => set('kind', ev.target.value)}>
              <option value="MISC">Miscellaneous</option>
              <option value="PRICE_DIFFERENCE">Price difference</option>
            </Select>
          </div>
          {amountField('Amount (₹)')}
          <div className="space-y-1.5">
            <Label>Payer<span className="text-destructive"> *</span></Label>
            <Combobox endpoint="/parties" value={f.debtorPartyId ?? ''} onChange={(id) => set('debtorPartyId', id)} mapLabel={(it) => it.name} placeholder="Who pays…" />
          </div>
          <div className="space-y-1.5">
            <Label>Receiver<span className="text-destructive"> *</span></Label>
            <Combobox endpoint="/parties" value={f.creditorPartyId ?? ''} onChange={(id) => set('creditorPartyId', id)} mapLabel={(it) => it.name} placeholder="Who receives…" />
          </div>
          {deals.length > 0 && (
            <div className="space-y-1.5">
              <Label>Contract</Label>
              <Select value={f.dealId ?? ''} onChange={(ev) => set('dealId', ev.target.value)}>
                <option value="">—</option>
                {deals.map((d) => <option key={d.id} value={d.id}>{d.dealNo} · {d.sellerParty?.name} → {d.buyerParty?.name}</option>)}
              </Select>
            </div>
          )}
          {dateField('dueDate', 'Due by')}
          {chain && chain.entries.length > 0 && (
            <div className="space-y-1.5">
              <Label>Payable after</Label>
              <Select value={f.dependsOnEntryId ?? ''} onChange={(ev) => set('dependsOnEntryId', ev.target.value)}>
                <option value="">Independent</option>
                {chain.entries.filter((x) => x.status !== 'CANCELLED').map((x) => (
                  <option key={x.id} value={x.id}>{x.entryNo} · {x.debtorParty.name} → {x.creditorParty.name}</option>
                ))}
              </Select>
            </div>
          )}
          {textField('documentRef', 'Document reference', 'Debit note / voucher no.')}
          {notesField('description', 'Description')}
        </>
      );
      canSubmit = Number(f.amount) > 0 && !!f.debtorPartyId && !!f.creditorPartyId && f.debtorPartyId !== f.creditorPartyId;
      break;
    }
  }

  return (
    <Modal
      open
      onClose={close}
      title={e ? `${TITLE[action.type]} · ${e.entryNo}` : TITLE[action.type]}
      footer={
        <>
          <Button variant="outline" onClick={close}>Close</Button>
          <Button onClick={() => run.mutate()} disabled={!canSubmit || run.isPending}
            variant={action.type === 'cancel' || action.type === 'void' ? 'destructive' : 'default'}>
            {run.isPending ? 'Saving…' : action.type === 'dispute' && e?.disputed ? 'Clear dispute' : TITLE[action.type]}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{body}</div>
      {run.isError && <p className="mt-3 text-sm text-destructive">{apiError(run.error, 'Save failed.')}</p>}
    </Modal>
  );
}
