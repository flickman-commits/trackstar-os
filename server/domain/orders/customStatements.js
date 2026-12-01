/**
 * The month-end custom statement: at 10am Eastern on the last day of the month,
 * Matt gets each designer's statement in his Slack DM, to forward: the customs
 * the counter has for them (customCounter.js), the rate for each, and the
 * total, written to the designer. Once per month (SystemConfig records it).
 *
 * Why Matt and not the designer: they are guests from another workspace, so
 * the bot can neither find them by email nor DM them (Oct and Nov 2026 never
 * arrived). Each statement is its own message, so it forwards whole.
 */
import prisma from '../../db.js'
import { customCounter } from './customCounter.js'
import { slackTo, slackText } from '../../lib/slack.js'

const TZ = 'America/New_York'
const usd = cents => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`
const etParts = d => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).map(p => [p.type, p.value]))

/**
 * 10am Eastern or later. The cron runs at 14, 15 and 16 UTC on the 28th-31st
 * (10am is 14 UTC in summer, 15 in winter), so a run Vercel skips is made up
 * the next hour; the sent stamp keeps it to one statement.
 */
export function isTenAmOrLaterEastern(now = new Date()) {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(now)) >= 10
}

/** True on the last calendar day of the month, Eastern. */
export function isLastDayOfMonth(now = new Date()) {
  const today = etParts(now)
  const tomorrow = etParts(new Date(now.getTime() + 24 * 3600e3))
  return today.month !== tomorrow.month
}

export function statementText(designer, monthLabel) {
  const first = designer.name.split(' ')[0]
  const lines = designer.orders.map(o => {
    const day = new Date(o.completedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: TZ })
    return `• ${day} · ${slackText(o.display)}${o.item > 1 ? ` (item ${o.item})` : ''} · ${slackText(o.race)}${o.runnerName ? ` · ${slackText(o.runnerName)}` : ''} · ${usd(o.rateCents)}${o.repeat ? ' (repeat)' : ''}`
  })
  const fresh = designer.count - designer.repeats
  return [
    `Hey ${slackText(first)}! Here's what we've got for your customs for ${monthLabel}:`,
    '',
    ...lines,
    '',
    `*${designer.count} design${designer.count === 1 ? '' : 's'}*: ${fresh} new at ${usd(designer.rateCents)}${designer.repeats ? ` and ${designer.repeats} repeat${designer.repeats === 1 ? '' : 's'} at ${usd(designer.repeatRateCents)}` : ''}. *Total ${usd(designer.payoutCents)}*`,
    '',
    `Can you look it over and make sure everything looks good? If anything's missing or off, just reply here. You'll receive payment from Matt.`,
  ].join('\n')
}

/**
 * Send this month's statements. `force` sends even if not the last day (or
 * already sent), for a test or a resend.
 * @returns {Promise<{ month: string, sent: string[], failed: string[], skipped?: string }>}
 */
export async function sendCustomStatements({ now = new Date(), force = false } = {}) {
  const p = etParts(now)
  const month = `${p.year}-${p.month}`
  if (!force && !isLastDayOfMonth(now)) return { month, sent: [], failed: [], skipped: 'not the last day of the month' }
  if (!force && !isTenAmOrLaterEastern(now)) return { month, sent: [], failed: [], skipped: 'not 10am Eastern yet' }
  const key = `custom_statements_sent:${month}`
  if (!force && await prisma.systemConfig.findUnique({ where: { key } })) return { month, sent: [], failed: [], skipped: 'already sent' }

  const monthLabel = new Date(`${month}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' })
  const data = await customCounter(month)
  const sent = []
  const failed = []
  for (const d of data.designers) {
    if (!d.userId || !d.rateCents || !d.count) continue
    // A heading, then the statement on its own, so the second forwards as is.
    const ok = await slackTo('matt', `:page_facing_up: ${monthLabel} custom statement for *${slackText(d.name)}* (${usd(d.payoutCents)}). Forward the next message to them.`)
      && await slackTo('matt', statementText(d, monthLabel))
    ;(ok ? sent : failed).push(d.name)
  }
  if (failed.length) {
    await slackTo('admin', `The ${monthLabel} custom statements for ${failed.join(', ')} could not be posted to Matt's DM. Settings > Custom Counter has their totals.`)
  }
  const value = JSON.stringify({ sent, failed, to: 'matt', at: new Date().toISOString() })
  await prisma.systemConfig.upsert({ where: { key }, update: { value }, create: { key, value } })
  return { month, sent, failed }
}
