/**
 * Bulk runs that need someone, so they are not forgotten on the Bulk tab.
 *
 * A run counts from a week before its race until it is submitted to Artelo.
 * Each comes with what is still in the way (runners missing, the design not
 * approved, no co-branded file, research not done or not found), shown at
 * the top of the Standard orders view and posted to Slack each morning
 * (api/_routes/cron/bulk-runs.js), which also researches the runners once the race
 * has been run.
 */
import prisma from '../../db.js'
import { Prisma } from '@prisma/client'
import { addressComplete, orgShipTo, researchPending, racesOf, isMultiRace, onLine, withRaceDates, dueDateFor } from './bulkOrders.js'
import { eventFiles } from './eventFiles.js'
import { slackTo, slackText } from '../../lib/slack.js'

const DAY = 864e5
const LEAD_DAYS = 7
const APPROVED = ['approved_by_customer', 'final_pdf_uploaded', 'sent_to_production']
const TZ = 'America/New_York'
const day = d => new Date(d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: TZ })

/**
 * An order spread over several races comes up once for each race, as that
 * race comes round: its own date, its own runners, its own file. A race is
 * dropped once all its prints have gone, or a month after it was run.
 * @returns {Promise<object[]>} open runs near or past race day, soonest due first
 */
export async function bulkNeedingAttention(now = new Date()) {
  const soon = new Date(now.getTime() + LEAD_DAYS * DAY)
  const found = await prisma.bulkOrder.findMany({
    where: { status: { not: 'submitted' }, OR: [{ raceDate: { not: null, lte: soon } }, { races: { not: Prisma.AnyNull } }] },
    orderBy: [{ dueDate: 'asc' }, { raceDate: 'asc' }],
    include: { assignee: { select: { id: true, firstName: true, lastName: true } } },
  })
  // One row per race that is near or past: the order itself when it has one race.
  const runs = []
  for (const run of found) {
    if (!isMultiRace(run)) { if (run.raceDate && run.raceDate <= soon) runs.push({ run, line: null }); continue }
    for (const line of await withRaceDates(racesOf(run))) {
      if (line.raceName && line.raceDate && new Date(line.raceDate) <= soon) runs.push({ run, line: { ...line, raceDate: new Date(line.raceDate) } })
    }
  }
  if (!runs.length) return []
  const ids = [...new Set(runs.map(r => r.run.id))]
  const runners = await prisma.order.findMany({
    where: { bulkOrderId: { in: ids }, bulkDnfAt: null },
    select: { bulkOrderId: true, raceName: true, raceYear: true, shippingAddress: true, researchedAt: true, productionFileUrl: true, status: true, bulkSentAt: true, renderJobs: { where: { review: 'approved' }, select: { id: true }, take: 1 }, runnerResearch: { select: { researchStatus: true }, take: 1, orderBy: { createdAt: 'desc' } } },
  })
  const designs = await prisma.order.findMany({ where: { id: { in: runs.map(r => r.run.partnerOrderId).filter(Boolean) } }, select: { id: true, designStatus: true } })

  const out = []
  for (const { run, line } of runs) {
    const rs = runners.filter(r => r.bulkOrderId === run.id && (!line || onLine(line, r)))
    const raceDate = line ? line.raceDate : run.raceDate
    const dueDate = line ? dueDateFor(raceDate) : run.dueDate
    const quantity = line ? line.quantity : run.quantity
    const raced = raceDate.getTime() <= now.getTime()
    const namesOnly = Boolean(await orgShipTo(run))
    const researched = rs.filter(r => r.researchedAt).length
    const found = rs.filter(r => r.runnerResearch[0]?.researchStatus === 'found').length
    // A print is made when its render is approved, or a file was uploaded for it by hand.
    const files = rs.filter(r => r.productionFileUrl || r.renderJobs?.length || r.bulkSentAt || r.status === 'completed').length
    const sent = rs.filter(r => r.bulkSentAt || r.status === 'completed').length
    // One race of several is finished when its runners' prints have all gone, or it was run a month ago.
    if (line && ((rs.length && sent === rs.length && raced) || raceDate.getTime() < now.getTime() - 30 * DAY)) continue
    const blockers = []
    if (!run.paidAt) blockers.push('not paid')
    if (rs.length < quantity) blockers.push(`${rs.length} of ${quantity} runners entered`)
    const noAddress = namesOnly ? 0 : rs.filter(r => !addressComplete(r.shippingAddress)).length
    if (noAddress) blockers.push(`${noAddress} without an address`)
    if (run.partnerOrderId) {
      const d = designs.find(x => x.id === run.partnerOrderId)
      if (!d || !APPROVED.includes(d.designStatus)) blockers.push(d?.designStatus === 'in_revision' ? 'design in revision' : 'design not approved')
    }
    if (run.printKind === 'cobranded') {
      const need = await eventFiles(line ? { ...run, raceName: line.raceName, raceYear: line.raceYear, events: line.events } : run, { byRace: Boolean(line) })
      const none = need.filter(f => !f.file), bad = need.filter(f => f.file?.ok === false)
      if (none.length) blockers.push(need.length === 1 ? 'no co-branded production file' : `no co-branded file for ${none.map(f => f.label).join(', ')}`)
      if (bad.length) blockers.push(`production file failed its check${need.length > 1 ? ` (${bad.map(f => f.label).join(', ')})` : ''}`)
    }
    if (raced) {
      if (researched < rs.length) blockers.push(`${rs.length - researched} not researched yet`)
      if (researched - found > 0) blockers.push(`${researched - found} not found`)
      if (found && files < rs.length) blockers.push(`${files} of ${rs.length} prints approved`)
    }
    out.push({
      id: run.id, number: run.number, partnerName: run.partnerName, race: line ? `${line.raceName} ${line.raceYear}` : `${run.raceName} ${run.raceYear}`,
      raceDate: raceDate.toISOString(), dueDate: dueDate?.toISOString() || null, raced,
      // A run made after its due date (gifts for a race long past) is not overdue by that date.
      overdue: Boolean(dueDate && dueDate.getTime() < now.getTime() && run.createdAt < dueDate),
      quantity, entered: rs.length, researched, found, files,
      // Prints gone to production at Artelo (bulk/send.js), for the progress bar.
      sent,
      assignee: run.assignee ? { id: run.assignee.id, firstName: run.assignee.firstName, lastName: run.assignee.lastName } : null,
      owner: run.assignee?.firstName || null, blockers,
    })
  }
  return out.sort((a, b) => new Date(a.dueDate || a.raceDate) - new Date(b.dueDate || b.raceDate))
}

/**
 * The morning pass: research runners for every run whose race is over, then
 * post one Slack message listing every run that needs attention.
 */
export async function bulkMorning({ budgetMs = 240_000, now = new Date() } = {}) {
  const started = Date.now()
  const researched = {}
  // Half a day after the start, so the timer has posted results.
  // One race: once it has been run. Several: researchPending takes the runners of the races that have.
  const raced = (await prisma.bulkOrder.findMany({ where: { status: { not: 'submitted' }, OR: [{ raceDate: { not: null, lte: new Date(now.getTime() - DAY / 2) } }, { races: { not: Prisma.AnyNull } }] }, orderBy: { dueDate: 'asc' } }))
    .filter(run => isMultiRace(run) || (run.raceDate && run.raceDate.getTime() <= now.getTime() - DAY / 2))
  for (const run of raced) {
    while (Date.now() - started < budgetMs) {
      const out = await researchPending(run, { limit: 5 })
      researched[run.number] = (researched[run.number] || 0) + out.done.length
      if (!out.done.length || !out.remaining) break
    }
  }
  const runs = await bulkNeedingAttention(now)
  if (runs.length) {
    const lines = runs.map(r => {
      const when = r.raced ? `due ${r.dueDate ? day(r.dueDate) : 'unset'}${r.overdue ? ' (OVERDUE)' : ''}` : `race ${day(r.raceDate)}`
      const did = researched[r.number] ? ` Researched ${researched[r.number]} this morning.` : ''
      return `• *${slackText(r.number)} ${slackText(r.partnerName)}*, ${slackText(r.race)}, ${when}${r.owner ? `, ${slackText(r.owner)}` : ''}: ${r.blockers.length ? slackText(r.blockers.join(', ')) : 'ready to submit to Artelo'}.${did}`
    })
    await slackTo('reports', `:package: *Bulk orders this week* (Fulfillment > Bulk):\n${lines.join('\n')}`)
  }
  return { researched, runs: runs.map(r => ({ number: r.number, blockers: r.blockers })) }
}
