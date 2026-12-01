import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Check, Loader2, RefreshCw, Unlink } from 'lucide-react'
import { apiFetch } from '@/lib/api'
import { btnGhost, btnSecondary, inputBase } from '@/lib/ui'
import { useCached } from '@/lib/cached'
import { financeApi } from '@/lib/financeApi'
import type { Rate, WisePayee, WiseRecipient } from '@/types/finance'
import { card } from './bits'
import { WiseAccountForm } from './WisePay'

/**
 * Payouts > Rates > Team: one row per person with everything their pay is
 * worked out from and sent by. How they are paid (per custom, per hour, and
 * the head designer's share of the month), their rates, their Wise recipient
 * and their tax form. It was three lists of the same people (Per hour,
 * Paying through Wise, Rates per custom).
 *
 * Designers are paid per custom (new and repeat; blank goes back to their
 * level's default) and the head designer also gets the fee. Everyone else is
 * paid per hour. A designer who also has an hourly rate shows both.
 */
type CustomRate = { userId: string; name: string; level: string; newCents: number; repeatCents: number; custom: boolean; defaults: { newCents: number; repeatCents: number } }

const dollars = (c: number | null | undefined) => (c == null ? '' : (c / 100).toFixed(c % 100 ? 2 : 0))
const toCents = (v: string) => (v.trim() === '' ? null : Math.round(Number(v) * 100))
const ROLE: Record<string, string> = { head_designer: 'Head designer', designer: 'Designer', fulfillment: 'Fulfillment', support: 'Support', sales: 'Sales', creators: 'Creators' }
const money = 'w-20 py-1 text-right tabular-nums'

export default function TeamRates() {
  const { data: got, error, setData: setGot } = useCached(['finance', 'rates'], () => financeApi.payoutRates())
  const { data: customs, setData: setCustoms } = useCached(['finance', 'custom-rates'], () => apiFetch('/api/admin/custom-counter?rates=1').then(r => (r.ok ? r.json() : Promise.reject(new Error('Could not load the rates per custom')))) as Promise<{ rates: CustomRate[] }>)
  const { data: payeesGot, setData: setPayeesGot } = useCached(['finance', 'wise-payees'], () => financeApi.wisePayees())
  const [recips, setRecips] = useState<WiseRecipient[] | null>(null)
  const [recipError, setRecipError] = useState<string | null>(null)
  const loadRecips = useCallback(async () => {
    setRecipError(null)
    try { setRecips((await financeApi.wiseRecipients()).recipients) } catch (e) { setRecipError((e as Error).message) }
  }, [])
  useEffect(() => { loadRecips() }, [loadRecips])

  if (error) return <div className={`${card} p-4 text-sm text-red-700`}>{error}</div>
  if (!got || !customs || !payeesGot) return <div className={`${card} p-8 flex justify-center`}><Loader2 className="w-4 h-4 animate-spin text-off-black/30" /></div>

  const payees = new Map(payeesGot.payees.map(p => [p.userId, p]))
  const perCustom = new Map(customs.rates.map(c => [c.userId, c]))
  const people = got.rates.filter(r => r.role !== 'admin')
  return (
    <div className={`${card} overflow-hidden`}>
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 border-b border-border-gray">
        <p className="text-[11px] text-off-black/50 max-w-3xl">
          A new rate applies from the next approval; weeks and months already approved keep theirs. To pay through Wise, add the person as a recipient in Wise (on the business account; bank details stay in Wise) and pick them here, or link their own Wise account. Wise also needs their tax form on file.
          {recipError && <span className="block text-amber-800">Could not read recipients from Wise: {recipError}</span>}
          {recips && !recips.length && <span className="block text-amber-800">Wise has no recipients on the business profile yet.</span>}
        </p>
        <button onClick={loadRecips} className={btnGhost} title="Read the recipient list from Wise again"><RefreshCw className="w-3.5 h-3.5" /> Wise list</button>
      </div>
      {people.map(r => (
        <Person key={r.userId} rate={r} custom={perCustom.get(r.userId) || null} payee={payees.get(r.userId) || null} recips={recips}
          onRates={rates => setGot({ rates })} onCustoms={rates => setCustoms({ rates })} onPayees={list => setPayeesGot({ payees: list })} />
      ))}
    </div>
  )
}

function Person({ rate, custom, payee, recips, onRates, onCustoms, onPayees }: {
  rate: Rate; custom: CustomRate | null; payee: WisePayee | null; recips: WiseRecipient[] | null
  onRates: (r: Rate[]) => void; onCustoms: (r: CustomRate[]) => void; onPayees: (p: WisePayee[]) => void
}) {
  const designer = Boolean(custom)
  const hourly = !designer || rate.hourlyRateCents != null
  const [hour, setHour] = useState(dollars(rate.hourlyRateCents))
  const [fresh, setFresh] = useState(custom && custom.custom ? dollars(custom.newCents) : '')
  const [repeat, setRepeat] = useState(custom && custom.custom ? dollars(custom.repeatCents) : '')
  const [busy, setBusy] = useState(false)
  const [linking, setLinking] = useState(false)
  useEffect(() => { setHour(dollars(rate.hourlyRateCents)) }, [rate.hourlyRateCents])
  useEffect(() => { setFresh(custom?.custom ? dollars(custom.newCents) : ''); setRepeat(custom?.custom ? dollars(custom.repeatCents) : '') }, [custom?.newCents, custom?.repeatCents, custom?.custom]) // eslint-disable-line react-hooks/exhaustive-deps

  const hourChanged = hour !== dollars(rate.hourlyRateCents)
  const customChanged = Boolean(custom) && (fresh !== (custom!.custom ? dollars(custom!.newCents) : '') || repeat !== (custom!.custom ? dollars(custom!.repeatCents) : ''))
  const run = async (fn: () => Promise<void>, done: string) => {
    setBusy(true)
    try { await fn(); toast.success(done) } catch (e) { toast.error((e as Error).message) } finally { setBusy(false) }
  }
  const saveRates = () => run(async () => {
    if (hourChanged) {
      const cents = toCents(hour)
      if (cents !== null && !Number.isFinite(cents)) throw new Error('The hourly rate is not a number')
      onRates((await financeApi.setHourlyRate(rate.userId, cents)).rates)
    }
    if (customChanged) {
      const res = await apiFetch('/api/admin/custom-counter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'rates', userId: rate.userId, newCents: toCents(fresh), repeatCents: toCents(repeat) }) })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(out.error || 'Could not save the rates per custom')
      onCustoms(out.rates)
    }
  }, 'Rates saved')
  const wise = (fn: () => Promise<{ payees: WisePayee[] }>, done: string) => run(async () => { onPayees((await fn()).payees) }, done)

  const how = [designer ? 'Per custom' : null, rate.role === 'head_designer' ? '+ 7.5% fee' : null, hourly && designer ? '+ per hour' : !designer ? 'Per hour' : null].filter(Boolean).join(' ')
  const linkedMissing = payee?.recipientId && !payee.wiseAccount && recips && !recips.some(x => x.id === payee.recipientId)

  return (
    <div className="flex flex-wrap items-start gap-x-6 gap-y-2 px-4 py-3 border-b border-border-gray/60 last:border-0 text-xs">
      <div className="w-44 shrink-0">
        <p className="text-sm font-medium text-off-black">{rate.name}</p>
        <p className="text-[11px] text-off-black/50">{ROLE[rate.role] || rate.role.replace('_', ' ')}</p>
      </div>

      <div className="w-[300px] shrink-0 space-y-1.5">
        <p className="text-[11px] font-semibold text-off-black/60">{how}</p>
        {designer && (
          <div className="flex flex-wrap items-center gap-2 text-off-black/60">
            <label className="inline-flex items-center gap-1">New $<input value={fresh} onChange={e => setFresh(e.target.value)} placeholder={dollars(custom!.defaults.newCents)} inputMode="decimal" className={`${inputBase} ${money}`} /></label>
            <label className="inline-flex items-center gap-1">Repeat $<input value={repeat} onChange={e => setRepeat(e.target.value)} placeholder={dollars(custom!.defaults.repeatCents)} inputMode="decimal" className={`${inputBase} ${money}`} /></label>
          </div>
        )}
        {hourly && (
          <label className="inline-flex items-center gap-1 text-off-black/60">$<input value={hour} onChange={e => setHour(e.target.value)} placeholder="No rate" inputMode="decimal" className={`${inputBase} ${money}`} /> per hour</label>
        )}
        {rate.role === 'head_designer' && <p className="text-[11px] text-off-black/45">The fee is 7.5% of the month's contribution margin.</p>}
        {(hourChanged || customChanged) && <button onClick={saveRates} disabled={busy} className={`${btnSecondary} py-1`}>{busy ? 'Saving…' : 'Save rates'}</button>}
        {designer && !customChanged && <p className="text-[11px] text-off-black/40">{custom!.custom ? 'Own rate' : `${custom!.level} default`}</p>}
      </div>

      <div className="flex-1 min-w-[260px] space-y-1.5">
        <p className="text-[11px] font-semibold text-off-black/60">Wise</p>
        {linking && payee ? (
          <WiseAccountForm payee={payee} onCancel={() => setLinking(false)} onDone={list => { onPayees(list); setLinking(false) }} />
        ) : payee?.wiseAccount ? (
          <span className="inline-flex items-center gap-1.5">
            <span>{payee.recipientName} <span className="text-off-black/45">· their Wise account</span></span>
            <button title="Unlink" disabled={busy} onClick={() => wise(() => financeApi.wiseLink(rate.userId, null), 'Unlinked')} className={btnGhost}><Unlink className="w-3.5 h-3.5" /></button>
          </span>
        ) : recips ? (
          <select value={payee?.recipientId || ''} disabled={busy}
            onChange={e => wise(() => financeApi.wiseLink(rate.userId, e.target.value || null), e.target.value ? 'Recipient linked' : 'Recipient unlinked')}
            className={`${inputBase} py-1 w-full max-w-[320px]`}>
            <option value="">Not linked</option>
            {linkedMissing && <option value={payee!.recipientId!}>{payee!.recipientName || payee!.recipientId} (not in Wise list)</option>}
            {recips.map(x => <option key={x.id} value={x.id} disabled={!!x.problem}>{x.name} · {x.currency} · {x.summary}{x.problem ? ' (not usable)' : ''}</option>)}
          </select>
        ) : <span className="text-off-black/60">{payee?.recipientName || 'Not linked'}</span>}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {payee?.currency && <span className="text-off-black/50">{payee.currency}{payee.country ? ` · ${payee.country}` : ''}</span>}
          {!linking && !payee?.wiseAccount && payee && <button onClick={() => setLinking(true)} className="text-[11px] text-blue-600 hover:underline" title="Link them by Wisetag, email or phone">Has their own Wise account?</button>}
        </div>
      </div>

      <div className="w-48 shrink-0 space-y-1.5">
        <p className="text-[11px] font-semibold text-off-black/60">Tax form</p>
        {payee ? (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <select value={payee.taxFormType || ''} disabled={busy}
              onChange={e => wise(() => financeApi.wiseTaxForm(rate.userId, e.target.value || null, Boolean(e.target.value) && payee.taxFormOnFile), 'Tax form saved')}
              className={`${inputBase} py-1 w-24`}>
              <option value="">None</option><option value="W-9">W-9</option><option value="W-8BEN">W-8BEN</option>
            </select>
            <label className={`inline-flex items-center gap-1 ${payee.taxFormType ? '' : 'opacity-40'}`}>
              <input type="checkbox" checked={payee.taxFormOnFile} disabled={!payee.taxFormType || busy}
                onChange={e => wise(() => financeApi.wiseTaxForm(rate.userId, payee.taxFormType, e.target.checked), e.target.checked ? 'Marked on file' : 'Marked not on file')} />
              On file
            </label>
            {payee.taxFormOnFile && <Check className="w-3.5 h-3.5 text-emerald-600" />}
          </span>
        ) : <span className="text-off-black/40">–</span>}
      </div>
    </div>
  )
}
