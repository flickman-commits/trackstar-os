import { useEffect, useState } from 'react'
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
 * Payouts: two tabs.
 *
 *   Month   one month at a time, by who is owed (PayoutsMonth.tsx).
 *   Rates   the numbers the month is worked out from, for people and races
 *           alike: hourly rates, rates per custom, Wise payees, then each
 *           partner race's terms, sales and payout. ?tab=races (the links on
 *           the Month tab) opens it at the races.
 */
type Tab = 'month' | 'rates'
const TABS: [Tab, string][] = [['month', 'Month'], ['rates', 'Rates']]

export default function Payouts() {
  const [params, setParams] = useSearchParams()
  const raw = params.get('tab')
  const tab: Tab = raw === 'rates' || raw === 'races' ? 'rates' : 'month'
  const setTab = (t: Tab) => setParams(p => { const n = new URLSearchParams(p); if (t === 'month') n.delete('tab'); else n.set('tab', t); return n })
  const toRaces = raw === 'races'
  useEffect(() => {
    if (!toRaces) return
    // The team rates above load first and push the races down: wait until both have drawn, then go to the races.
    let tries = 0
    const t = window.setInterval(() => {
      const el = document.getElementById('race-rates')
      const ready = el && !document.querySelector('#race-rates .animate-spin') && el.getBoundingClientRect().height > 120 && !el.previousElementSibling?.querySelector('.animate-spin')
      if (ready || ++tries > 40) { window.clearInterval(t); el?.scrollIntoView({ block: 'start' }) }
    }, 250)
    return () => window.clearInterval(t)
  }, [toRaces])
  return (
    <div className="space-y-4">
      <div className={segmentGroup}>{TABS.map(([k, l]) => <button key={k} onClick={() => setTab(k)} className={segment(tab === k, 'sm')}>{l}</button>)}</div>
      {tab === 'rates' ? (
        <div className="space-y-8">
          <section className="space-y-3">
            <div><h2 className="text-base font-semibold text-off-black">Team</h2><p className="text-[11px] text-off-black/50">What each person is paid per hour or per custom, and where their pay goes.</p></div>
            <Rates />
          </section>
          <section id="race-rates" className="space-y-3 scroll-mt-4">
            <div><h2 className="text-base font-semibold text-off-black">Races</h2><p className="text-[11px] text-off-black/50">Each partner race's share, its sales, and its payout.</p></div>
            <RacePayouts />
          </section>
        </div>
      ) : <PayoutsMonth />}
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
