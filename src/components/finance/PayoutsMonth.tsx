import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { Check, ChevronDown, ChevronLeft, ChevronRight, FileText, Send, Undo2 } from 'lucide-react'
import ActionModal from '@/components/ActionModal'
import CustomCounter from '@/components/CustomCounter'
import { btnPrimary, btnSecondary, btnGhost, modalPrimary } from '@/lib/ui'
import { useCached, prefetch } from '@/lib/cached'
import { financeApi, usd, dayLabel, todayET, monthLabel, shiftMonth } from '@/lib/financeApi'
import type { MonthLine, MonthPayouts, PayoutMethod } from '@/types/finance'
import { card, ErrorCard, Spinner, Updating } from './bits'
import { PayModal } from './PayPeriods'
import { WiseActions, WiseChip, WiseSendButton } from './WisePay'

/**
 * Payouts for one month, laid out by who is owed.
 *
 *   The numbers   owed now, coming up, paid, and the month's total (team and
 *                 races) against the month before.
 *   To pay now    everything due and not paid, people and races together,
 *                 each with the button that deals with it.
 *   Team          one row per person under their department, with their
 *                 total for the month and whether it is paid. How they are
 *                 paid (customs, the fee, hours by pay period) is the detail
 *                 under the person, not the page's structure.
 *   Races         one row per partner race whose payout falls due this month.
 *
 * A person is paid in units: a designer's month (customs and, for the head
 * designer, the fee, paid on the last day), and an hourly person's two-week
 * pay period (paid the Monday after it ends). The month a unit shows in is
 * the month it is paid in, so the total is cash out that month.
 */
type UnitState = 'paid' | 'approved' | 'submitted' | 'in_progress'
type Unit = {
  key: string; userId: string; name: string; role: string | null; kind: 'design' | 'hours'
  label: string; detail: string; lines: MonthLine[]; cents: number; unpaidCents: number
  payday: string; due: boolean; state: UnitState
  wise: NonNullable<MonthLine['wise']> | null; wiseOpen: boolean
  method: PayoutMethod | null; paidRef: string | null; sentBack: boolean
  period?: { start: string; end: string; payday: string }
}

const hm = (m = 0) => { const h = Math.floor(m / 60), r = Math.round(m % 60); return h && r ? `${h}h ${r}m` : h ? `${h}h` : `${r}m` }
const rateText = (c?: number | null) => (c == null ? 'no rate set' : `$${(c / 100).toFixed(c % 100 ? 2 : 0)}/h`)
const sum = (ls: MonthLine[]) => ls.reduce((n, l) => n + (l.amountCents || 0), 0)
// Paid means the money has left: a line on a Wise payment still on its way (or failed) is not paid yet.
const settled = (l: MonthLine) => Boolean(l.paid && (!l.wise || l.wise.status === 'funded' || l.wise.status === 'sent'))

const DEPARTMENTS: [string, string][] = [['design', 'Design'], ['fulfillment', 'Fulfillment'], ['support', 'Support'], ['sales', 'Sales'], ['creators', 'Creators'], ['other', 'Other']]
const departmentOf = (units: Unit[]) => {
  if (units.some(u => u.kind === 'design')) return 'design'
  const role = units[0]?.role || ''
  return role === 'designer' || role === 'head_designer' ? 'design' : DEPARTMENTS.some(d => d[0] === role) ? role : 'other'
}

/** The lines of a month as the payments they are made in. */
function unitsOf(data: MonthPayouts): Unit[] {
  const today = data.today
  const out: Unit[] = []
  const wiseOf = (ls: MonthLine[]) => ls.find(l => l.wise && l.wise.status !== 'cancelled')?.wise || null
  const finish = (u: Omit<Unit, 'cents' | 'unpaidCents' | 'due' | 'wise' | 'wiseOpen' | 'paidRef' | 'sentBack' | 'method'>): Unit => {
    const wise = wiseOf(u.lines)
    return {
      ...u, cents: sum(u.lines), unpaidCents: sum(u.lines.filter(l => !settled(l))), due: today >= u.payday,
      wise, wiseOpen: Boolean(wise && wise.status !== 'funded' && wise.status !== 'sent'),
      method: u.lines.find(l => l.payoutMethod)?.payoutMethod ?? null,
      paidRef: u.lines.find(l => l.paid && l.paidRef)?.paidRef || null, sentBack: u.lines.some(l => l.sentBack),
    }
  }
  // A designer's month: customs and the fee, one payment.
  const designers = new Map<string, MonthLine[]>()
  for (const l of data.lines) if ((l.kind === 'customs' || l.kind === 'designer_fee') && l.userId) designers.set(l.userId, [...(designers.get(l.userId) || []), l])
  for (const [userId, lines] of designers) {
    const unpaid = lines.filter(l => !l.paid)
    out.push(finish({
      key: `design:${userId}`, userId, name: lines[0].name, role: lines[0].role ?? 'designer', kind: 'design',
      label: lines.some(l => l.kind === 'designer_fee') ? 'Customs and fee' : 'Customs',
      detail: lines.map(l => (l.kind === 'designer_fee' ? `fee ${usd(l.amountCents || 0)} (${l.detail})` : `${l.detail} ${usd(l.amountCents || 0)}`)).join(' + '),
      lines, payday: data.designPayday, state: !unpaid.length ? 'paid' : 'approved',
    }))
  }
  // An hourly person's pay period: its weeks, one payment.
  const periods = new Map<string, MonthLine[]>()
  for (const l of data.lines) if (l.kind === 'hours' && l.userId && l.period) { const k = `${l.userId}|${l.period.start}`; periods.set(k, [...(periods.get(k) || []), l]) }
  for (const [k, lines] of periods) {
    const period = lines[0].period!
    const unpaid = lines.filter(l => !l.paid)
    out.push(finish({
      key: `hours:${k}`, userId: lines[0].userId!, name: lines[0].name, role: lines[0].role ?? null, kind: 'hours',
      label: `Hours, ${dayLabel(period.start)} to ${dayLabel(period.end)}`,
      detail: `${lines.map(w => `${dayLabel(w.weekStart || '')} week ${hm(w.minutes)}`).join(', ')} at ${rateText(lines[0].rateCents)}`,
      lines, payday: period.payday, period,
      state: !unpaid.length ? 'paid' : unpaid.some(w => w.status === 'submitted') ? 'submitted' : unpaid.some(w => w.status === 'in_progress') ? 'in_progress' : 'approved',
    }))
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.payday.localeCompare(b.payday))
}

const chipBase = 'inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-semibold whitespace-nowrap'
const TONE = {
  paid: 'bg-emerald-100 border-emerald-300 text-emerald-800', due: 'bg-amber-100 border-amber-300 text-amber-900',
  wait: 'bg-amber-50 border-amber-200 text-amber-800/80', later: 'bg-white border-border-gray text-off-black/55', sent: 'bg-blue-100 border-blue-300 text-blue-800',
}
const Chip = ({ tone, children }: { tone: keyof typeof TONE; children: React.ReactNode }) => <span className={`${chipBase} ${TONE[tone]}`}>{children}</span>

/** Where one payment stands, in the words the question is asked in: is it paid, is it due, what is it waiting on. */
function UnitChip({ u }: { u: Unit }) {
  if (u.wiseOpen && u.wise) return <WiseChip status={u.wise.status} />
  if (u.state === 'paid') return <Chip tone="paid">Paid</Chip>
  if (u.state === 'submitted') return <Chip tone="due">Approve hours</Chip>
  if (u.state === 'in_progress') return <Chip tone="wait">{u.sentBack ? 'Hours sent back' : 'Hours not submitted'}</Chip>
  return u.due ? <Chip tone="due">Due</Chip> : <Chip tone="later">Due {dayLabel(u.payday, 'weekday')}</Chip>
}

export default function PayoutsMonth() {
  const [params, setParams] = useSearchParams()
  const thisMonth = todayET().slice(0, 7)
  const month = params.get('month') || thisMonth
  const setMonth = (m: string) => setParams(p => { const n = new URLSearchParams(p); if (m === thisMonth) n.delete('month'); else n.set('month', m); return n })
  const { data, error, updating, reload: load } = useCached(['finance', 'payouts', month], () => financeApi.payoutsMonth(month))
  // The month before: read ahead so stepping back shows at once, and so this month can be set against it.
  const before = shiftMonth(month, -1)
  const { data: last } = useCached(['finance', 'payouts', before], () => financeApi.payoutsMonth(before))
  useEffect(() => { const m = shiftMonth(month, -2); prefetch(['finance', 'payouts', m], () => financeApi.payoutsMonth(m)) }, [month])
  const [busy, setBusy] = useState<string | null>(null)
  const [paying, setPaying] = useState<Unit | null>(null)
  const [open, setOpen] = useState<Set<string>>(new Set())
  // One designer's customs report, opened from their row.
  const [customsFor, setCustomsFor] = useState<{ userId: string; name: string } | null>(null)

  const review = async (u: Unit, action: 'approve' | 'withdraw') => {
    const weeks = u.lines.filter(l => !l.paid && l.timesheetId && l.status === (action === 'approve' ? 'submitted' : 'approved'))
    if (!weeks.length) return
    setBusy(u.key)
    try {
      for (const w of weeks) await financeApi.review(w.timesheetId!, action)
      toast.success(action === 'approve' ? `Approved ${u.name}` : 'Approval taken back')
      await load()
    } catch (e) { toast.error((e as Error).message) } finally { setBusy(null) }
  }

  const header = (
    <div className="flex flex-wrap items-center gap-2">
      <button onClick={() => data && setMonth(data.previous)} disabled={!data} className={btnSecondary} aria-label="Previous month"><ChevronLeft className="w-4 h-4" /></button>
      <span className="min-w-[160px] text-center font-semibold text-off-black">{monthLabel(month)}</span>
      <button onClick={() => data?.next && setMonth(data.next)} disabled={!data?.next} className={btnSecondary} aria-label="Next month"><ChevronRight className="w-4 h-4" /></button>
      {month !== thisMonth && <button onClick={() => setMonth(thisMonth)} className={btnGhost}>This month</button>}
      <Updating on={updating} />
    </div>
  )
  if (error) return <div className="space-y-4">{header}<ErrorCard text={error} /></div>
  if (!data) return <div className="space-y-4">{header}<Spinner /></div>

  const units = unitsOf(data)
  const races = data.lines.filter(l => l.kind === 'race')
  // A race that earned nothing has nothing to pay; one whose sales are not pulled yet (no amount) still needs looking at.
  const raceDue = (r: MonthLine) => !r.paid && r.amountCents !== 0 && Boolean(r.dueDate && r.dueDate <= data.today)
  const dueUnits = units.filter(u => u.due && u.unpaidCents > 0)
  const dueRaces = races.filter(raceDue)
  const teamLines = data.lines.filter(l => l.kind !== 'race')
  const paidCents = sum(teamLines.filter(settled)) + sum(races.filter(r => r.paid))
  const owedCents = dueUnits.reduce((n, u) => n + u.unpaidCents, 0) + sum(dueRaces)
  const total = data.totals.totalCents
  const comingCents = Math.max(0, total - paidCents - owedCents)
  const teamCents = sum(teamLines), racesCents = sum(races)

  /** What a person does about one payment: approve, pay, follow a Wise transfer, or nothing. */
  const action = (u: Unit) => {
    if (u.wiseOpen && u.wise) return <WiseActions wise={u.wise} onChanged={load} />
    if (u.state === 'submitted') return <button onClick={() => review(u, 'approve')} disabled={busy !== null} className={btnPrimary}><Check className="w-3.5 h-3.5" /> Approve</button>
    if (u.state === 'in_progress') return <Link to="/finance/timesheets" className="text-[11px] text-blue-600 hover:underline">Timesheets</Link>
    if (u.state === 'approved') return (
      <span className="inline-flex items-center gap-1">
        {u.kind === 'hours' && <button onClick={() => review(u, 'withdraw')} disabled={busy !== null} className={btnGhost} title="Take the approval back"><Undo2 className="w-3.5 h-3.5" /></button>}
        {u.due && <button onClick={() => setPaying(u)} disabled={busy !== null} className={btnPrimary}><Send className="w-3.5 h-3.5" /> Pay {usd(u.unpaidCents)}</button>}
      </span>
    )
    return null
  }
  const note = (u: Unit) => (
    <>
      {u.state === 'paid' && u.paidRef && <span className="ml-1.5 text-[11px] text-off-black/50">{u.paidRef}</span>}
      {u.wiseOpen && u.wise?.failureReason && <span className="block text-[11px] text-rose-700">{u.wise.failureReason}</span>}
    </>
  )
  const unitRow = (u: Unit, name: React.ReactNode, sub = false) => (
    <Row key={u.key} sub={sub} name={name} cents={u.cents} chip={<><UnitChip u={u} />{note(u)}</>} action={action(u)}
      detail={u.kind === 'design' ? <>{u.detail}<button onClick={() => setCustomsFor({ userId: u.userId, name: u.name })} className="ml-2 inline-flex items-center gap-1 font-medium text-blue-600 hover:underline whitespace-nowrap"><FileText className="w-3.5 h-3.5" /> View custom report</button></> : u.detail} />
  )
  const raceRow = (r: MonthLine) => (
    <Row key={r.key} name={r.name} detail={r.detail} cents={r.amountCents}
      chip={r.paid ? <Chip tone="paid">Paid</Chip> : r.amountCents === 0 ? <Chip tone="later">Nothing to pay</Chip> : r.status === 'submitted' ? <Chip tone={raceDue(r) ? 'due' : 'sent'}>{raceDue(r) ? 'Due, report sent' : 'Report sent'}</Chip> : raceDue(r) ? <Chip tone="due">Due</Chip> : <Chip tone="later">{r.dueDate ? `Due ${dayLabel(r.dueDate)}` : 'Not due yet'}</Chip>}
      action={<Link to="/finance/payouts?tab=races" className="text-[11px] text-blue-600 hover:underline">Open in Races</Link>} />
  )

  // One Pay through Wise for everyone due on the same payday (a pay period's hours, or the design month).
  const wiseTargets: { key: string; title: string; target: { kind: 'period'; periodStart: string } | { kind: 'month'; month: string } }[] = []
  for (const u of dueUnits) {
    if (u.state !== 'approved' || u.wiseOpen) continue
    const t = u.kind === 'design' ? { key: 'month', title: `Design, ${data.label}`, target: { kind: 'month' as const, month } }
      : { key: u.period!.start, title: `Hours, ${dayLabel(u.period!.start)} to ${dayLabel(u.period!.end)}`, target: { kind: 'period' as const, periodStart: u.period!.start } }
    if (!wiseTargets.some(x => x.key === t.key)) wiseTargets.push(t)
  }

  // Team: people under their department, each with their payments for the month.
  const people = new Map<string, Unit[]>()
  for (const u of units) people.set(u.userId, [...(people.get(u.userId) || []), u])
  const byDept = new Map<string, Unit[][]>()
  for (const us of people.values()) { const d = departmentOf(us); byDept.set(d, [...(byDept.get(d) || []), us]) }

  return (
    <div className="space-y-4">
      {header}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Figure tone={owedCents ? 'due' : 'plain'} label="Owed now" cents={owedCents} note={owedCents ? `${dueUnits.length + dueRaces.length} payment${dueUnits.length + dueRaces.length === 1 ? '' : 's'} due and not paid` : 'Nothing is due'} />
        <Figure tone="plain" label="Coming up" cents={comingCents} note="Not due yet this month" />
        <Figure tone="paid" label="Paid" cents={paidCents} note={total ? `${Math.round((paidCents / total) * 100)}% of the month` : 'Nothing yet'} />
        <div className={`${card} p-4`}>
          <p className="text-xs text-off-black/50">Payouts in {data.label}</p>
          <p className="text-2xl font-semibold text-off-black tabular-nums mt-0.5">{usd(total)}</p>
          <p className="text-[11px] text-off-black/55 mt-0.5">Team {usd(teamCents)} · Races {usd(racesCents)}</p>
          {last && <p className="text-[11px] text-off-black/45">{last.label}: {usd(last.totals.totalCents)}{data.current ? ' (whole month)' : ''}</p>}
          {data.totals.unpriced > 0 && <p className="text-[11px] text-amber-700 mt-0.5">{data.totals.unpriced} line{data.totals.unpriced === 1 ? '' : 's'} not counted yet (no rate, or race sales not pulled)</p>}
        </div>
      </div>

      <Section title="To pay now" total={owedCents} blurb="Due and not paid, people and races together."
        right={wiseTargets.map(t => <span key={t.key} className="inline-flex items-center gap-1.5 text-[11px] text-off-black/55">{t.title}<WiseSendButton target={t.target} title={t.title} onSent={load} /></span>)}>
        {dueUnits.length + dueRaces.length === 0
          ? <p className="px-4 py-3 text-xs text-off-black/50">Nothing to pay right now.</p>
          : <>{dueUnits.map(u => unitRow(u, <>{u.name}<span className="block font-normal text-[11px] text-off-black/45">{u.label}</span></>))}{dueRaces.map(raceRow)}</>}
      </Section>

      <Section title="Team" total={teamCents} blurb="Each person's pay for the month. Designers are paid on its last day; hourly people the Monday after each two-week period.">
        {!units.length && <p className="px-4 py-3 text-xs text-off-black/50">No team pay in {data.label}.</p>}
        {DEPARTMENTS.filter(([k]) => byDept.has(k)).map(([k, label]) => {
          const group = byDept.get(k)!.sort((a, b) => a[0].name.localeCompare(b[0].name))
          return (
            <div key={k} className="border-b border-border-gray last:border-0">
              <div className="flex items-baseline justify-between px-4 py-1.5 bg-subtle-gray/60">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-off-black/55">{label}</span>
                <span className="inline-flex items-center gap-3">
                  <span className="text-xs font-semibold tabular-nums text-off-black/70">{usd(group.reduce((n, us) => n + us.reduce((m, u) => m + u.cents, 0), 0))}</span>
                </span>
              </div>
              {group.map(us => {
                if (us.length === 1) return unitRow(us[0], us[0].name)
                const id = us[0].userId
                const cents = us.reduce((n, u) => n + u.cents, 0), owed = us.filter(u => u.due).reduce((n, u) => n + u.unpaidCents, 0), unpaid = us.reduce((n, u) => n + u.unpaidCents, 0)
                const isOpen = open.has(id) || owed > 0
                return (
                  <div key={id}>
                    <Row name={<button onClick={() => setOpen(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })} className="inline-flex items-center gap-1 text-left font-medium">
                      {isOpen ? <ChevronDown className="w-3.5 h-3.5 text-off-black/40" /> : <ChevronRight className="w-3.5 h-3.5 text-off-black/40" />}{us[0].name}</button>}
                      detail={`${us.length} payments this month`} cents={cents}
                      chip={!unpaid ? <Chip tone="paid">Paid</Chip> : owed ? <Chip tone="due">{usd(owed)} due</Chip> : <Chip tone="later">{usd(unpaid)} coming up</Chip>} action={null} />
                    {isOpen && us.map(u => unitRow(u, u.label, true))}
                  </div>
                )
              })}
            </div>
          )
        })}
      </Section>

      <Section title="Races" total={racesCents} blurb="Partner races whose revenue share falls due this month.">
        {races.length ? races.map(raceRow) : <p className="px-4 py-3 text-xs text-off-black/50">{data.racesError ? `Race partner payouts are left out: ${data.racesError}` : `No race payouts fall due in ${data.label}.`}</p>}
      </Section>

      {customsFor && (
        <ActionModal icon={FileText} title={`${customsFor.name}'s customs`} sub={data.label} size="xl" onClose={() => setCustomsFor(null)}
          description="Every custom this month, new or repeat, with its rate. PDF downloads it to send to them."
          footer={<button onClick={() => setCustomsFor(null)} className={modalPrimary}>Done</button>}>
          <CustomCounter month={month} userId={customsFor.userId} onChanged={load} />
        </ActionModal>
      )}

      {paying && (() => {
        const u = paying
        const done = () => { setPaying(null); load() }
        return u.kind === 'design'
          ? <PayModal userId={u.userId} wiseTarget={{ kind: 'month', month }} onSent={done} name={u.name} sub={data.label} method={u.method} cents={u.unpaidCents}
              description={`For ${data.label}: ${u.detail}.${data.current ? ' Customs and the fee count through today; this amount is what is recorded.' : ''}`}
              onClose={() => setPaying(null)}
              onPay={async (method, ref) => { await financeApi.payoutAction({ action: 'pay_designer', userId: u.userId, month, method, paidRef: ref }); done() }} />
          : <PayModal userId={u.userId} wiseTarget={{ kind: 'period', periodStart: u.period!.start }} onSent={done} name={u.name} sub={`${dayLabel(u.period!.start)} to ${dayLabel(u.period!.end)}`} method={u.method} cents={u.unpaidCents}
              description={`For ${u.lines.filter(l => !l.paid).map(w => `${hm(w.minutes)} the week of ${dayLabel(w.weekStart || '')}`).join(' and ')}.`}
              onClose={() => setPaying(null)}
              onPay={async (method, ref) => { await financeApi.payoutAction({ action: 'pay_period', userId: u.userId, periodStart: u.period!.start, method, paidRef: ref }); done() }} />
      })()}
    </div>
  )
}

function Figure({ tone, label, cents, note }: { tone: 'due' | 'paid' | 'plain'; label: string; cents: number; note: string }) {
  const cls = tone === 'due' ? 'bg-amber-50 border-amber-300' : tone === 'paid' ? 'bg-emerald-50 border-emerald-200' : 'bg-white border-border-gray'
  const text = tone === 'due' ? 'text-amber-900' : tone === 'paid' ? 'text-emerald-900' : 'text-off-black'
  return (
    <div className={`rounded-lg border p-4 ${cls}`}>
      <p className={`text-xs font-semibold ${text}`}>{label}</p>
      <p className={`text-2xl font-semibold tabular-nums mt-0.5 ${text}`}>{usd(cents)}</p>
      <p className={`text-[11px] mt-0.5 ${text} opacity-70`}>{note}</p>
    </div>
  )
}

function Section({ title, total, blurb, right, children }: { title: string; total: number; blurb: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className={`${card} overflow-hidden`}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-4 py-3 border-b border-border-gray">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-off-black leading-tight">{title}</h2>
          <p className="text-[11px] text-off-black/45">{blurb}</p>
        </div>
        <span className="inline-flex flex-wrap items-center justify-end gap-3">
          {right}
          <span className="text-base font-semibold tabular-nums">{usd(total)}</span>
        </span>
      </div>
      {children}
    </div>
  )
}

/** One line of the page: who, what for, how much, where it stands, what to do. Wraps on a phone. */
function Row({ name, detail, cents, chip, action, sub = false }: { name: React.ReactNode; detail: React.ReactNode; cents: number | null | undefined; chip: React.ReactNode; action: React.ReactNode; sub?: boolean }) {
  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 border-b border-border-gray/60 last:border-0 text-xs ${sub ? 'bg-subtle-gray/30' : ''}`}>
      <span className={`w-44 shrink-0 ${sub ? 'pl-5 text-off-black/70' : 'font-medium'}`}>{name}</span>
      <span className="flex-1 min-w-[200px] text-off-black/65">{detail}</span>
      <span className="w-24 text-right tabular-nums font-semibold whitespace-nowrap">{cents == null ? <span className="font-normal text-amber-700">–</span> : usd(cents)}</span>
      <span className="w-52">{chip}</span>
      <span className="w-40 text-right whitespace-nowrap">{action}</span>
    </div>
  )
}
