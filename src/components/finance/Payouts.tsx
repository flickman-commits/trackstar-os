import { useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import RacePayouts from '@/components/finance/RacePayouts'
import PayoutsMonth from '@/components/finance/PayoutsMonth'
import TeamRates from '@/components/finance/TeamRates'
import { segment, segmentGroup } from '@/lib/ui'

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
            <div><h2 className="text-base font-semibold text-off-black">Team</h2><p className="text-[11px] text-off-black/50">Each person: how they are paid, their rates, their Wise account and tax form.</p></div>
            <TeamRates />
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
