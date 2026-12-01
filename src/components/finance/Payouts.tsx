import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { RatesEditor } from '@/components/CustomCounter'
import RacePayouts from '@/components/finance/RacePayouts'
import PayoutsMonth from '@/components/finance/PayoutsMonth'
import { WisePayees } from '@/components/finance/WisePay'
import { btnSecondary, inputBase, segment, segmentGroup } from '@/lib/ui'
import { useCached } from '@/lib/cached'
import { financeApi } from '@/lib/financeApi'
import type { Rate } from '@/types/finance'
import { card, ErrorCard, Spinner, tableHead } from './bits'

/**
 * Payouts: one month at a time. Everything paid out for the month (customs
 * per designer, the head designer's fee, hours by the week, race partners
 * due that month), each In progress, Submitted or Approved, and the month's
 * total. Arrows step back through past months. Races and Rates keep their
 * own tabs.
 */
type Tab = 'month' | 'races' | 'rates'
const TABS: [Tab, string][] = [['month', 'Month'], ['races', 'Races'], ['rates', 'Rates']]

export default function Payouts() {
  const [params, setParams] = useSearchParams()
  const raw = params.get('tab')
  const tab: Tab = raw === 'races' || raw === 'rates' ? raw : 'month'
  const setTab = (t: Tab) => setParams(p => { const n = new URLSearchParams(p); if (t === 'month') n.delete('tab'); else n.set('tab', t); return n })
  return (
    <div className="space-y-4">
      <div className={segmentGroup}>{TABS.map(([k, l]) => <button key={k} onClick={() => setTab(k)} className={segment(tab === k, 'sm')}>{l}</button>)}</div>
      {tab === 'races' ? <RacePayouts /> : tab === 'rates' ? <Rates /> : <PayoutsMonth />}
    </div>
  )
}

/** Hourly rates per person, and each designer's rate per custom. */
function Rates() {
  const { data: got, error, reload: load, setData: setGot } = useCached(['finance', 'rates'], () => financeApi.payoutRates())
  const rates = got?.rates ?? null
  const setRates = (r: Rate[]) => setGot({ rates: r })
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState<string | null>(null)
  const dollars = (c: number | null) => (c == null ? '' : (c / 100).toFixed(c % 100 ? 2 : 0))
  const save = async (r: Rate) => {
    const v = draft[r.userId]
    const cents = v === undefined || v.trim() === '' ? null : Math.round(Number(v) * 100)
    if (cents !== null && !Number.isFinite(cents)) { toast.error('That is not a number'); return }
    setSaving(r.userId)
    try { const out = await financeApi.setHourlyRate(r.userId, cents); setRates(out.rates); setDraft(p => { const n = { ...p }; delete n[r.userId]; return n }); toast.success('Rate saved') } catch (e) { toast.error((e as Error).message) } finally { setSaving(null) }
  }
  if (error) return <ErrorCard text={error} />
  if (!rates) return <Spinner />
  return (
    <div className="space-y-4">
      <div className={`${card} p-4`}>
        <h3 className="text-sm font-semibold text-off-black mb-1">Per hour</h3>
        <p className="text-[11px] text-off-black/50 mb-3">For approved timesheets. A change applies from the next approval; approved weeks keep the rate they were approved at.</p>
        <table className="w-full text-xs">
          <thead><tr className="border-b border-border-gray"><th className={`py-1.5 text-left ${tableHead}`}>Person</th><th className={`py-1.5 text-left ${tableHead}`}>Role</th><th className={`py-1.5 text-left ${tableHead}`}>Per hour</th></tr></thead>
          <tbody>{rates.map(r => {
            const d = draft[r.userId] ?? dollars(r.hourlyRateCents)
            const changed = draft[r.userId] !== undefined && draft[r.userId] !== dollars(r.hourlyRateCents)
            return (
              <tr key={r.userId} className="border-b border-border-gray/60">
                <td className="py-1.5 font-medium">{r.name}</td><td className="py-1.5 text-off-black/60">{r.role.replace('_', ' ')}</td>
                <td className="py-1.5"><span className="inline-flex items-center gap-1.5"><span className="text-off-black/40">$</span><input value={d} onChange={e => setDraft(p => ({ ...p, [r.userId]: e.target.value }))} placeholder="not hourly" inputMode="decimal" className={`${inputBase} w-24 py-1`} />{changed && <button onClick={() => save(r)} disabled={saving === r.userId} className={`${btnSecondary} py-1`}>{saving === r.userId ? 'Saving…' : 'Save'}</button>}</span></td>
              </tr>
            )
          })}</tbody>
        </table>
      </div>
      <WisePayees />
      <RatesEditor onSaved={load} />
    </div>
  )
}
