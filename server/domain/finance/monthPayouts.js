/**
 * Payouts, one month at a time: everything the business pays out for that
 * month, in three states, and the month's total.
 *
 *   Customs       per designer, from the custom counter. The design team is
 *                 paid on the last day of the month for the whole month:
 *                 In progress until then; Submitted from that day; Approved
 *                 when Matt approves it, or pays it (payDesigner).
 *   Designer fee  the head designer's share of the month (7.5% of
 *                 contribution margin from Nov 2026), from the scoreboard;
 *                 the same three states as customs.
 *   Hours         per person per week, grouped by two-week pay period
 *                 (periods.js payPeriodOf), in the month the period is paid
 *                 (the Monday after it ends), at the person's rate (frozen on
 *                 approval). The week's own state: In progress (being
 *                 filled in, or sent back), Submitted, Approved; then paid
 *                 with Pay (payouts.js payPeriod).
 *   Race payouts  partner races whose payout falls due in the month: In
 *                 progress until the report goes out, Submitted when it has,
 *                 Approved once paid (Payouts > Races).
 *
 * Approving customs or the fee freezes the amount as a PayoutLine on the
 * month's run (the same rows the earlier pay runs used, so months approved
 * there read as approved here). Approving hours is approving the week.
 */
import prisma from '../../db.js'
import { customCounter } from '../orders/customCounter.js'
import { summaryBetween } from './ledger.js'
import { loadRules } from './rules.js'
import { summarizeEntries, hoursText } from './timesheets.js'
import { listRacePayouts } from './racePayouts.js'
import { todayET, monthOf, lastOfMonth, monthLabel, isValidMonth, dayLabel, shiftMonth, addDays, payPeriodOf } from './periods.js'
import { PAYOUT_METHODS, METHOD_LABEL } from './payouts.js'

export class MonthPayoutError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; this.expose = true }
}

const name = u => [u?.firstName, u?.lastName].filter(Boolean).join(' ') || 'Someone'
const usdText = c => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 })}`

/** The month's run: where approved customs and fee lines are kept. */
async function monthRun(month, { create = false, actor = null } = {}) {
  const periodStart = `${month}-01`
  // Not a run sent through Wise: those hold only what they paid.
  const found = await prisma.payRun.findFirst({ where: { kind: 'monthly', periodStart, via: null }, orderBy: { createdAt: 'asc' } })
  if (found || !create) return found
  return prisma.payRun.create({ data: { kind: 'monthly', periodStart, periodEnd: lastOfMonth(periodStart), label: monthLabel(month), status: 'approved', approvedAt: new Date(), createdById: actor?.id || null } })
}

/** Everything due for a month (YYYY-MM), with each line's state and the totals. */
export async function monthPayouts(month, { today = todayET() } = {}) {
  if (!isValidMonth(month)) throw new MonthPayoutError('month must be YYYY-MM')
  const current = monthOf(today)
  if (month > current) throw new MonthPayoutError('That month has not started yet')
  const closed = month < current
  const first = `${month}-01`, last = lastOfMonth(first)
  // Design payday: the last day of the month, for the whole month.
  const payday = today >= last
  const prefixes = ['customs', 'fee'].map(k => `${k}:${month}:`)

  const [counter, rules, heads, approvedLines, sheets] = await Promise.all([
    customCounter(month),
    loadRules(),
    prisma.user.findMany({ where: { isActive: true, OR: [{ role: 'head_designer' }, { extraRoles: { has: 'head_designer' } }] }, select: { id: true, firstName: true, lastName: true } }),
    prisma.payoutLine.findMany({ where: { OR: prefixes.map(p => ({ sourceRef: { startsWith: p } })) }, select: { id: true, sourceRef: true, amountCents: true, paidAt: true, paidRef: true, wiseTransferId: true, wiseTransfer: { select: { id: true, status: true, failureReason: true, wiseTransferId: true } } } }),
    // Weeks of the pay periods paid this month: a period starts up to 13 days before the 1st.
    prisma.timesheet.findMany({ where: { weekStart: { gte: addDays(first, -13), lte: last } }, include: { user: { select: { id: true, firstName: true, lastName: true, role: true, hourlyRateCents: true, payoutMethod: true } }, entries: { select: { minutes: true, day: true, startedAt: true, endedAt: true } } }, orderBy: { weekStart: 'asc' } }),
  ])
  const paidLines = new Map((await prisma.payoutLine.findMany({ where: { id: { in: sheets.map(t => t.payoutLineId).filter(Boolean) } }, select: { id: true, paidAt: true, paidRef: true, wiseTransfer: { select: { id: true, status: true, failureReason: true, wiseTransferId: true } } } })).map(l => [l.id, l]))
  const approvedBy = new Map(approvedLines.map(l => [l.sourceRef, l]))
  const stateFor = ref => (approvedBy.has(ref) ? 'approved' : payday ? 'submitted' : 'in_progress')
  const designerIds = [...new Set([...counter.designers.map(d => d.userId), ...heads.map(h => h.id)].filter(Boolean))]
  const designers = await prisma.user.findMany({ where: { id: { in: designerIds } }, select: { id: true, payoutMethod: true, role: true } })
  const methodOf = new Map(designers.map(u => [u.id, u.payoutMethod]))
  // Each team line carries the person's role, so the page can group people by department.
  const roleOf = new Map(designers.map(u => [u.id, u.role]))
  // A line on a Wise payment is spoken for (paid, or on its way): never offered for Pay again.
  const wiseOf = l => (l?.wiseTransfer ? { id: l.wiseTransfer.id, status: l.wiseTransfer.status, failureReason: l.wiseTransfer.failureReason, wiseTransferId: l.wiseTransfer.wiseTransferId } : null)
  const paidBits = done => ({ paid: Boolean(done?.paidAt || done?.wiseTransferId), paidAt: done?.paidAt || null, paidRef: done?.paidRef || null, wise: wiseOf(done) })
  const lines = []

  for (const d of counter.designers) {
    if (!d.userId || !d.payoutCents) continue
    const ref = `customs:${month}:${d.userId}`
    const done = approvedBy.get(ref)
    lines.push({
      key: ref, kind: 'customs', userId: d.userId, name: d.name, status: stateFor(ref), ...paidBits(done), payoutMethod: methodOf.get(d.userId) || null, role: roleOf.get(d.userId) || 'designer',
      amountCents: done ? done.amountCents : d.payoutCents,
      detail: `${d.count} custom${d.count === 1 ? '' : 's'}${d.repeats ? ` (${d.repeats} repeat${d.repeats === 1 ? '' : 's'})` : ''}`,
    })
  }

  const s = await summaryBetween(first, last < today ? last : today, rules)
  for (const h of heads) {
    const ref = `fee:${month}:${h.id}`
    const done = approvedBy.get(ref)
    if (!done && !s.dayCount) continue
    const base = s.designerFeeBase === 'gp' ? 'gross profit' : 'contribution margin'
    lines.push({
      key: ref, kind: 'designer_fee', userId: h.id, name: name(h), status: stateFor(ref), ...paidBits(done), payoutMethod: methodOf.get(h.id) || null, role: roleOf.get(h.id) || 'head_designer',
      amountCents: done ? done.amountCents : s.designerFee,
      detail: `7.5% of ${base}${closed ? '' : `, ${s.dayCount} day${s.dayCount === 1 ? '' : 's'} so far`}`,
    })
  }

  for (const t of sheets) {
    const period = payPeriodOf(t.weekStart)
    if (period.payday < first || period.payday > last) continue
    if (t.user?.role === 'admin') continue // an admin testing the timer (Matt is not hourly) is never a payout line
    const minutes = summarizeEntries(t.entries).totalMinutes
    if (!minutes && t.status === 'draft') continue
    const rate = t.hourlyRateCents ?? t.user.hourlyRateCents ?? null
    const paidLine = t.payoutLineId ? paidLines.get(t.payoutLineId) : null
    lines.push({
      key: `timesheet:${t.id}`, kind: 'hours', userId: t.userId, name: name(t.user), timesheetId: t.id,
      role: t.user.role || null,
      status: t.status === 'submitted' ? 'submitted' : t.status === 'approved' ? 'approved' : 'in_progress',
      sentBack: t.status === 'rejected', paid: Boolean(t.payoutLineId),
      paidAt: paidLine?.paidAt || null, paidRef: paidLine?.paidRef || null, wise: wiseOf(paidLine),
      period, weekStart: t.weekStart, minutes, rateCents: rate, payoutMethod: t.user.payoutMethod || null,
      amountCents: rate == null ? null : Math.round((minutes * rate) / 60),
      detail: `Week of ${dayLabel(t.weekStart)}: ${hoursText(minutes)}${rate == null ? ', no rate set' : ` at ${usdText(rate)}/h`}`,
    })
  }

  // Partner races whose payout falls due this month. Attio may be off; the month still shows.
  let racesError = null
  try {
    const races = await listRacePayouts({ today })
    for (const r of races) {
      if (!r.dueDate || r.dueDate < first || r.dueDate > last) continue
      if (r.terms.structure === 'percent' && r.terms.pct === 0) continue // forgoes its share: nothing to pay
      lines.push({
        key: `race:${r.dealId}`, kind: 'race', dealId: r.dealId, name: r.name,
        dueDate: r.dueDate,
        status: r.status === 'paid' ? 'approved' : r.status === 'sent' ? 'submitted' : 'in_progress', paid: r.status === 'paid',
        amountCents: r.payoutCents,
        detail: `${r.terms.structure === 'per_order' ? `${usdText(r.terms.perOrderCents)} per order` : `${r.terms.pct}% of net sales`}, due ${dayLabel(r.dueDate)}${r.sales ? `: ${r.sales.unitsSold} units` : ', sales not pulled yet'}`,
      })
    }
  } catch (err) {
    racesError = err?.expose ? err.message : 'Could not read the race deals'
  }

  const KIND_ORDER = { customs: 0, designer_fee: 1, hours: 2, race: 3 }
  lines.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name) || a.key.localeCompare(b.key))
  const sum = list => list.reduce((n, l) => n + (l.amountCents || 0), 0)
  const byStatus = st => sum(lines.filter(l => l.status === st))
  const byKind = k => sum(lines.filter(l => l.kind === k))
  return {
    month, label: monthLabel(month), closed, current: month === current, today, designPayday: last,
    previous: shiftMonth(month, -1), next: month < current ? shiftMonth(month, 1) : null,
    lines,
    totals: {
      totalCents: sum(lines), inProgressCents: byStatus('in_progress'), submittedCents: byStatus('submitted'), approvedCents: byStatus('approved'),
      customsCents: byKind('customs'), designerFeeCents: byKind('designer_fee'), hoursCents: byKind('hours'), racesCents: byKind('race'),
      unpriced: lines.filter(l => l.amountCents == null).length,
    },
    racesError,
  }
}

/** Approve a month's customs or designer fee line: the amount is frozen on the month's run. */
export async function approveMonthLine(month, key, { actor = null, today = todayET() } = {}) {
  if (!/^(customs|fee):\d{4}-\d{2}:[A-Za-z0-9_-]+$/.test(String(key || '')) || !String(key).includes(`:${month}:`)) throw new MonthPayoutError('Only customs and the designer fee are approved here; hours are approved by the week')
  const view = await monthPayouts(month, { today })
  if (today < view.designPayday) throw new MonthPayoutError(`Design payday for ${view.label} is ${dayLabel(view.designPayday)}`)
  const line = view.lines.find(l => l.key === key)
  if (!line) throw new MonthPayoutError('Nothing to approve there')
  if (line.status === 'approved') return line
  const run = await monthRun(month, { create: true, actor })
  await prisma.payoutLine.create({ data: { payRunId: run.id, userId: line.userId, kind: line.kind, quantity: null, rateCents: null, amountCents: line.amountCents, sourceRef: key, note: `${line.detail}, ${view.label}` } })
  return { ...line, status: 'approved' }
}

/** Take back an approval of customs or the fee (not once it is paid). */
export async function unapproveMonthLine(month, key) {
  const l = await prisma.payoutLine.findUnique({ where: { sourceRef: String(key || '') } })
  if (!l || !String(key).includes(`:${month}:`)) throw new MonthPayoutError('That line is not approved')
  if (l.paidAt) throw new MonthPayoutError('That one is marked paid')
  await prisma.payoutLine.delete({ where: { id: l.id } })
  return { key, status: 'submitted' }
}

/**
 * Pay one designer for a month, on or after its last day: their customs and,
 * for the head designer, the fee, as one payment made in Wise or Payoneer
 * (nothing moves money here). Lines not approved yet are approved at
 * today's amount and marked paid together; their way of paying is
 * remembered. The month's run is marked paid once every line on it is.
 */
export async function payDesigner({ month, userId, method, paidRef = '', actor = null, today = todayET() }) {
  if (!PAYOUT_METHODS.includes(method)) throw new MonthPayoutError('Pick how you paid: Wise, Payoneer or other')
  const view = await monthPayouts(month, { today })
  if (today < view.designPayday) throw new MonthPayoutError(`Design payday for ${view.label} is ${dayLabel(view.designPayday)}`)
  const mine = view.lines.filter(l => (l.kind === 'customs' || l.kind === 'designer_fee') && l.userId === userId && !l.paid && l.amountCents)
  if (!mine.length) throw new MonthPayoutError('Nothing left to pay them for that month')
  const at = new Date()
  const ref = [METHOD_LABEL[method], String(paidRef || '').trim().slice(0, 100)].filter(Boolean).join(': ')
  const run = await monthRun(month, { create: true, actor })
  await prisma.$transaction(async tx => {
    for (const l of mine) {
      if (l.status === 'approved') await tx.payoutLine.update({ where: { sourceRef: l.key }, data: { paidAt: at, paidRef: ref } })
      else await tx.payoutLine.create({ data: { payRunId: run.id, userId: l.userId, kind: l.kind, quantity: null, rateCents: null, amountCents: l.amountCents, sourceRef: l.key, note: `${l.detail}, ${view.label}`, paidAt: at, paidRef: ref } })
    }
    await tx.user.update({ where: { id: userId }, data: { payoutMethod: method } })
    const left = await tx.payoutLine.count({ where: { payRunId: run.id, paidAt: null } })
    if (!left) await tx.payRun.update({ where: { id: run.id }, data: { status: 'paid', paidAt: at } })
  })
  return { name: mine[0].name, month, label: view.label, amountCents: mine.reduce((n, l) => n + l.amountCents, 0), lines: mine.map(l => l.key) }
}
