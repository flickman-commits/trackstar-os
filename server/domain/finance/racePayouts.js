/**
 * Race payouts: what each partnered race is owed from its prints.
 *
 * Attio is the source of truth for the deal: the race date, the terms
 * (rev_share_pct, default 15; or payout_per_order for a flat fee), the
 * contact, the contract. The window is the race's own purchase cycle, 15
 * days before race day to 30 days after, and the payout is due 30 days
 * after the race (the race-payouts runbook). Sales come from Shopify: every
 * order in the window, the line items that are that race's products, net of
 * discounts and refunds.
 *
 * While a race's window is open the payout keeps accruing: refreshLive()
 * pulls sales again (cron hourly in the morning, and whenever the Races tab
 * opens on numbers older than half an hour), so the figure is what we owe
 * so far, before the payout is due.
 *
 * Postgres keeps machinery only, in SystemConfig under race_payout:<dealId>:
 * the last computed sales and the status (pending -> sent -> paid). Nothing
 * here duplicates an Attio field.
 *
 * The sales also keep a split by the day each order was placed (sales.byDay,
 * Eastern), so the scoreboard can take each race's payout out of contribution
 * margin on the days the sales happened (accruedByDay), not on the day the
 * payout is due.
 */
import prisma from '../../db.js'
import { loadDeals, getDeal, patchDeal, isAttioConfigured } from '../sales/attio.js'
import { kept, putKept } from '../../lib/kept.js'
import { shopifyFetch } from '../../services/shopifyAuth.js'
import { getCanonicalRaceName } from '../../scrapers/index.js'
import { addDays, daysBetween, isValidDay, todayET, dayLabel } from './periods.js'
import { sendMessage, textToHtml } from '../sales/gmail.js'

export class RacePayoutError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; this.expose = true }
}

export const DAYS_BEFORE = 15
export const DAYS_AFTER = 30
export const DUE_DAYS = 30
export const DEFAULT_PCT = 15
const KEY = id => `race_payout:${id}`
const TZ = 'America/New_York'

/** Midnight at the start of a day, Eastern, as an instant. */
function etStart(day) {
  const guess = new Date(`${day}T05:00:00Z`)
  const tzName = new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'short' }).formatToParts(guess).find(p => p.type === 'timeZoneName')?.value
  return new Date(`${day}T${tzName === 'EDT' ? '04' : '05'}:00:00Z`)
}

function raceDay(d) {
  if (!d) return null
  const s = String(d).slice(0, 10)
  return isValidDay(s) ? s : null
}

/** The terms, from the deal. Flat fee wins when the workspace has one set. */
export function termsFor(deal) {
  const per = Number(deal.payoutPerOrder)
  if (deal.payoutPerOrder != null && Number.isFinite(per) && per > 0) return { structure: 'per_order', perOrderCents: Math.round(per * 100), pct: null, assumed: false }
  // 0 is a real answer: some races forgo their share. Only an empty field falls back to the default.
  const pct = Number(deal.revSharePct)
  if (deal.revSharePct != null && deal.revSharePct !== '' && Number.isFinite(pct) && pct >= 0) return { structure: 'percent', pct, perOrderCents: null, assumed: false }
  return { structure: 'percent', pct: DEFAULT_PCT, perOrderCents: null, assumed: true }
}

export function payoutCents(terms, { netSalesCents, unitsSold }) {
  return terms.structure === 'per_order' ? unitsSold * terms.perOrderCents : Math.round(netSalesCents * (terms.pct / 100))
}

async function loadState(dealIds) {
  const rows = await prisma.systemConfig.findMany({ where: { key: { in: dealIds.map(KEY) } } })
  const out = {}
  for (const r of rows) { try { out[r.key.slice('race_payout:'.length)] = JSON.parse(r.value) } catch { /* skip */ } }
  return out
}
async function saveState(dealId, state) {
  const value = JSON.stringify(state)
  await prisma.systemConfig.upsert({ where: { key: KEY(dealId) }, update: { value }, create: { key: KEY(dealId), value } })
  return state
}

function view(deal, state, today) {
  const date = raceDay(deal.raceDate)
  const terms = termsFor(deal)
  const poc = deal.people?.[0] || null
  const window = date ? { start: addDays(date, -DAYS_BEFORE), end: addDays(date, DAYS_AFTER) } : null
  const dueDate = date ? addDays(date, DUE_DAYS) : null
  const sales = state?.sales || null
  return {
    dealId: deal.id, name: deal.name, stage: deal.stage, raceDate: date, window, dueDate,
    daysToDue: dueDate ? daysBetween(today, dueDate) : null,
    windowClosed: window ? window.end < today : false,
    windowOpen: window ? window.start <= today && today <= window.end : false,
    final: !!(sales && window && isFinal(sales, window)),
    terms, poc: poc ? { name: [poc.firstName, poc.lastName].filter(Boolean).join(' ') || poc.name || null, email: poc.email || null } : null,
    contractUrl: deal.contractUrl || null, webUrl: deal.webUrl || null, runners: deal.runners || null,
    status: state?.status || 'pending', sales, payoutCents: sales ? payoutCents(state.termsUsed || terms, sales) : null, termsUsed: state?.termsUsed || null,
    sentAt: state?.sentAt || null, emailedTo: state?.emailedTo || null, paidAt: state?.paidAt || null, paidRef: state?.paidRef || null, note: state?.note || null,
  }
}

/**
 * The won race deals. Attio takes about 20 seconds to read cold (every deal,
 * company and person in the workspace), and Payouts used to wait on it each
 * time it opened. The list is kept ready instead (server/lib/kept.js): a
 * page gets the stored list at once, and one older than ten minutes is read
 * again behind the response. The hourly finance cron reads it fresh. What
 * changes minute to minute (sales, sent, paid) is our own state, read live.
 */
const DEALS_KEPT = 'finance_race_deals'
const readWonDeals = async () => (await loadDeals()).filter(d => d.motion === 'Race' && d.stage === 'Won')
export const wonRaceDeals = ({ fresh = false } = {}) => kept(DEALS_KEPT, 10 * 60_000, readWonDeals, { fresh })
/** A deal just read from Attio after a save: put it in the kept list so the page shows the change at once. */
async function rememberDeal(deal) {
  if (!deal?.id) return
  try {
    const list = await wonRaceDeals()
    const won = deal.motion === 'Race' && deal.stage === 'Won'
    const next = list.filter(d => d.id !== deal.id)
    if (won) next.push(deal)
    await putKept(DEALS_KEPT, next)
  } catch (err) { console.warn('[race payouts] could not update the kept deals:', err?.message) }
}

/** Every won race deal, soonest due first, with its state. */
export async function listRacePayouts({ today = todayET() } = {}) {
  if (!isAttioConfigured()) throw new RacePayoutError('Attio is not connected, and the deals live there.', 503)
  const deals = await wonRaceDeals()
  const state = await loadState(deals.map(d => d.id))
  const rows = deals.map(d => view(d, state[d.id], today))
  const order = r => (r.status === 'paid' ? 3 : r.status === 'sent' ? 2 : r.dueDate ? (r.dueDate <= today ? 0 : 1) : 1)
  rows.sort((a, b) => order(a) - order(b) || String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999')))
  return rows
}

/** The Shopify products that are this race's prints. */
async function productsFor(deal) {
  const canonical = getCanonicalRaceName(deal.name)
  let products = canonical ? await prisma.shopifyProduct.findMany({ where: { raceCanonical: canonical }, select: { productId: true, title: true } }) : []
  if (!products.length) {
    // No scraper config for this race: match the product titles on the deal's words.
    const words = String(deal.name).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter(w => w.length > 2 && !['the', 'marathon', 'half', 'race', 'run', 'and'].includes(w))
    const all = await prisma.shopifyProduct.findMany({ select: { productId: true, title: true } })
    products = all.filter(p => { const t = p.title.toLowerCase(); return words.length && words.every(w => t.includes(w)) })
  }
  return { canonical, products }
}

/** Every order in the window, with line items and refunds, following the Link header page by page. */
export async function ordersIn(window) {
  const since = etStart(window.start), until = etStart(addDays(window.end, 1))
  const fields = 'id,name,created_at,cancelled_at,test,line_items,refunds,financial_status'
  let endpoint = `/orders.json?status=any&limit=250&fields=${fields}&created_at_min=${since.toISOString()}&created_at_max=${until.toISOString()}`
  const all = []
  for (let page = 0; page < 60 && endpoint; page++) {
    const { data, next } = await shopifyFetch(endpoint, { withLink: true })
    all.push(...(data.orders || []))
    endpoint = next
  }
  return all.filter(o => !o.cancelled_at && !o.test)
}

/** The Eastern day an instant falls on, YYYY-MM-DD. */
export function etDay(instant) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(instant))
}

/**
 * A race's sales in a set of Shopify orders: its own products' lines, net of
 * discounts and refunds. byDay splits the same numbers by the day the order
 * was placed; a refund counts against the order's day, so the days add up to
 * the total.
 */
export function tally(productIds, orders) {
  // The catalog stores the GraphQL id (gid://shopify/Product/123); a REST line item carries the number.
  const ids = new Set(productIds.map(id => String(id).split('/').pop()))
  let grossCents = 0, discountCents = 0, refundCents = 0, units = 0, refundedUnits = 0
  const orderIds = new Set()
  const byDay = {}
  for (const o of orders) {
    const mine = (o.line_items || []).filter(li => ids.has(String(li.product_id)))
    if (!mine.length) continue
    orderIds.add(o.id)
    let net = 0, sold = 0
    for (const li of mine) {
      const gross = Math.round(Number(li.price || 0) * 100) * Number(li.quantity || 0)
      const discount = Math.round(Number(li.total_discount || 0) * 100)
      grossCents += gross
      discountCents += discount
      units += Number(li.quantity || 0)
      net += gross - discount
      sold += Number(li.quantity || 0)
    }
    const mineIds = new Set(mine.map(li => li.id))
    for (const r of o.refunds || []) for (const rli of r.refund_line_items || []) {
      if (!mineIds.has(rli.line_item_id)) continue
      const refund = Math.round(Number(rli.subtotal || 0) * 100)
      refundCents += refund
      refundedUnits += Number(rli.quantity || 0)
      net -= refund
      sold -= Number(rli.quantity || 0)
    }
    const day = etDay(o.created_at)
    const slot = byDay[day] || (byDay[day] = { netSalesCents: 0, unitsSold: 0 })
    slot.netSalesCents += net
    slot.unitsSold += sold
  }
  return { grossCents, discountCents, refundCents, netSalesCents: grossCents - discountCents - refundCents, unitsSold: units - refundedUnits, orders: orderIds.size, byDay }
}

const inWindow = (orders, window) => {
  const since = etStart(window.start).getTime(), until = etStart(addDays(window.end, 1)).getTime()
  return orders.filter(o => { const t = new Date(o.created_at).getTime(); return t >= since && t < until })
}

async function saveSales(deal, { canonical, products }, orders, { daysOnly = false } = {}) {
  const sales = { ...tally(products.map(p => p.productId), orders), computedAt: new Date().toISOString(), products: products.map(p => p.title), canonical }
  const prev = (await loadState([deal.id]))[deal.id] || {}
  // Sales pulled before byDay existed, on a race already final, sent or paid:
  // add the split by day and leave the figures it was reported and paid on alone.
  if (daysOnly && prev.sales) return saveState(deal.id, { ...prev, name: deal.name, sales: { ...prev.sales, byDay: sales.byDay } })
  return saveState(deal.id, { ...prev, name: deal.name, status: prev.status || 'pending', sales, termsUsed: termsFor(deal) })
}

/**
 * What the partnered races earn on each day from first to last: each race's
 * sales that day priced at its terms. The scoreboard takes this out of
 * contribution margin on the day of the sale (ledger.js rowsBetween).
 */
export async function accruedByDay(first, last) {
  const detail = await accruedDetail(first, last)
  return Object.fromEntries(Object.entries(detail).map(([day, d]) => [day, d.cents]))
}

/** The same, with each race's part: { day: { cents, races: [{ name, cents }] } }, biggest race first. */
export async function accruedDetail(first, last) {
  const rows = await prisma.systemConfig.findMany({ where: { key: { startsWith: 'race_payout:' } }, select: { value: true } })
  const out = {}
  for (const r of rows) {
    let st
    try { st = JSON.parse(r.value) } catch { continue }
    const byDay = st?.sales?.byDay
    if (!byDay) continue
    const terms = st.termsUsed || { structure: 'percent', pct: DEFAULT_PCT }
    const name = st.name || st.sales.canonical || 'A partner race'
    for (const [day, sales] of Object.entries(byDay)) {
      if (day < first || day > last) continue
      const cents = payoutCents(terms, sales)
      if (!cents) continue
      const d = out[day] || (out[day] = { cents: 0, races: [] })
      d.cents += cents
      d.races.push({ name, cents })
    }
  }
  for (const d of Object.values(out)) d.races.sort((a, b) => b.cents - a.cents)
  return out
}

/** Pull the race's sales from Shopify and keep them. */
export async function computeRacePayout(dealId, { today = todayET() } = {}) {
  const deal = await getDeal(dealId, { fresh: true })
  if (!deal) throw new RacePayoutError('No such deal in Attio', 404)
  const date = raceDay(deal.raceDate)
  if (!date) throw new RacePayoutError(`${deal.name} has no race date in Attio. Set race_date on the deal first.`)
  const found = await productsFor(deal)
  if (!found.products.length) throw new RacePayoutError(`No Shopify product matches "${deal.name}". Sync the catalog, or check the product title against the deal name.`)
  const window = { start: addDays(date, -DAYS_BEFORE), end: addDays(date, DAYS_AFTER) }
  const state = await saveSales(deal, found, await ordersIn(window))
  return view(deal, state, today)
}

/** Sales pulled after the window closed are final; nothing more will land in them. */
const isFinal = (sales, window) => !!sales?.computedAt && new Date(sales.computedAt).getTime() >= etStart(addDays(window.end, 1)).getTime()

/**
 * Keep what each race is owed current while it is still selling: every
 * pending race whose window has opened and whose sales are not yet final,
 * pulled again when the last pull is older than maxAgeMinutes. Races whose
 * windows overlap share one read of Shopify's orders, so a busy race season
 * costs one pass, not one per race. Runs from the finance-sync cron and when
 * the Races tab opens on stale numbers.
 */
export async function refreshLive({ today = todayET(), maxAgeMinutes = 30, freshDeals = false } = {}) {
  if (!isAttioConfigured()) return { refreshed: 0, failed: [], skipped: 'Attio is not connected' }
  // The cron's hourly pass is the one that reads Attio fresh; a person's Refresh uses the kept list.
  const deals = await wonRaceDeals({ fresh: freshDeals })
  const state = await loadState(deals.map(d => d.id))
  const cutoff = Date.now() - maxAgeMinutes * 60_000
  const due = []
  for (const deal of deals) {
    const date = raceDay(deal.raceDate)
    const st = state[deal.id]
    if (!date) continue
    const window = { start: addDays(date, -DAYS_BEFORE), end: addDays(date, DAYS_AFTER) }
    if (window.start > today) continue
    // Sales pulled before they were split by day: pull once more for the split.
    const needsDays = Boolean(st?.sales && !st.sales.byDay)
    const settled = (st?.status && st.status !== 'pending') || isFinal(st?.sales, window)
    if (settled && !needsDays) continue
    if (!needsDays && st?.sales?.computedAt && new Date(st.sales.computedAt).getTime() > cutoff) continue
    due.push({ deal, window, daysOnly: settled })
  }
  if (!due.length) return { refreshed: 0, failed: [] }
  // Overlapping windows become one read: sort by start, merge while they touch.
  due.sort((a, b) => a.window.start.localeCompare(b.window.start))
  const clusters = []
  for (const d of due) {
    const last = clusters[clusters.length - 1]
    if (last && d.window.start <= addDays(last.end, 1)) { last.items.push(d); if (d.window.end > last.end) last.end = d.window.end }
    else clusters.push({ start: d.window.start, end: d.window.end, items: [d] })
  }
  let refreshed = 0
  const failed = []
  for (const c of clusters) {
    const end = c.end < today ? c.end : today
    let orders
    try { orders = await ordersIn({ start: c.start, end }) }
    catch (err) { for (const { deal } of c.items) failed.push({ name: deal.name, error: 'Could not read Shopify orders' }); console.warn('[race-payouts] Shopify read failed:', err?.message); continue }
    for (const { deal, window, daysOnly } of c.items) {
      try {
        const found = await productsFor(deal)
        if (!found.products.length) { failed.push({ name: deal.name, error: 'No Shopify product matches the deal name' }); continue }
        await saveSales(deal, found, inWindow(orders, window), { daysOnly })
        refreshed++
      } catch (err) { failed.push({ name: deal.name, error: err?.expose ? err.message : 'Could not tally sales' }) }
    }
  }
  return { refreshed, failed }
}

/** Pull sales for every race whose payout is due and not yet sent. */
export async function computeDue({ today = todayET() } = {}) {
  const rows = await listRacePayouts({ today })
  const due = rows.filter(r => r.status === 'pending' && r.dueDate && r.dueDate <= today)
  const out = [], failed = []
  for (const r of due) {
    try { out.push(await computeRacePayout(r.dealId, { today })) } catch (err) { failed.push({ name: r.name, error: err.expose ? err.message : 'Could not pull sales' }) }
  }
  return { computed: out.length, failed }
}

/** Report sent, paid (with how), or back to pending. Paid writes units and value to the deal, as the runbook does. */
export async function setRacePayoutStatus(dealId, action, { paidRef = '', note = '', today = todayET() } = {}) {
  const deal = await getDeal(dealId, { fresh: true })
  if (!deal) throw new RacePayoutError('No such deal in Attio', 404)
  const prev = (await loadState([dealId]))[dealId] || {}
  if ((action === 'sent' || action === 'paid') && !prev.sales) throw new RacePayoutError('Pull the sales first')
  const n = String(note || '').trim().slice(0, 300) || prev.note || null
  let state
  if (action === 'sent') state = { ...prev, status: 'sent', sentAt: new Date().toISOString(), note: n }
  else if (action === 'paid') state = { ...prev, status: 'paid', paidAt: new Date().toISOString(), paidRef: String(paidRef || '').trim().slice(0, 120) || null, note: n }
  else if (action === 'reopen') state = { ...prev, status: 'pending', sentAt: null, paidAt: null, paidRef: null, note: n }
  else throw new RacePayoutError('action must be sent, paid or reopen')
  await saveState(dealId, state)
  let attio = null
  if (action === 'paid') {
    try { await patchDeal(dealId, { units: state.sales.unitsSold, value: Math.round(state.sales.netSalesCents) / 100 }); attio = 'units and value written to the deal' }
    catch (err) { console.warn('[race-payouts] Attio write failed:', err?.message); attio = 'the Attio write failed; set units and value on the deal by hand' }
  }
  return { ...view(deal, state, today), attio }
}

const usd = c => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** The locked report block and email from the runbook. */
export function reportFor(r) {
  if (!r.sales) return null
  const t = r.termsUsed || r.terms
  const line = t.structure === 'per_order' ? `Race Payout (${usd(t.perOrderCents)}/order × ${r.sales.unitsSold}): ${usd(r.payoutCents)}` : `Race Payout (${t.pct}%): ${usd(r.payoutCents)}`
  const owesNothing = r.payoutCents === 0
  const report = [`${r.name} Trackstar Sales Report`, `Units Sold: ${r.sales.unitsSold.toLocaleString('en-US')}`, `Net Sales: ${usd(r.sales.netSalesCents)}`, ...(owesNothing ? [] : [line])].join('\n')
  const first = (r.poc?.name || '').split(' ')[0] || 'there'
  // The runbook's email, plus the gift: every partner is offered a free print for someone in their community who ran, or for themselves.
  const email = [
    `Hey ${first},`, '',
    `Had a great time working with you guys. Here's our sales report for the ${r.name} prints:`, '',
    report, '',
    ...(owesNothing ? [] : [`What's the easiest way to get you guys paid? Do you want a check or do you want to send me an invoice?`, '']),
    `As a thank you, we'd love to gift a free print to someone in your community who ran, or to you. Just send me their name and address and we'll get it made.`, '',
    `${owesNothing ? 'Would' : 'Additionally, would'} love to hop on a quick post-mortem call and see what we can improve and talk about ideas for next year!`, '',
    'Thanks,', 'Matt',
  ].join('\n')
  return { report, subject: owesNothing ? `${r.name} Sales Report | Trackstar` : `${r.name} Sales Report + Payout | Trackstar`, to: r.poc?.email || null, email, window: `${dayLabel(r.window.start, 'long')} to ${dayLabel(r.window.end, 'long')}` }
}

/**
 * Type the terms here and they land on the Attio deal (rev_share_pct, or
 * payout_per_order for a flat fee), so Attio stays the one place terms live.
 * Sales already pulled are re-priced at the new terms.
 */
export async function setRaceTerms(dealId, { structure, pct, perOrder }, { today = todayET() } = {}) {
  const deal = await getDeal(dealId, { fresh: true })
  if (!deal) throw new RacePayoutError('No such deal in Attio', 404)
  let values
  if (structure === 'percent') {
    const n = Number(pct)
    if (pct === '' || pct == null || !Number.isFinite(n) || n < 0 || n > 100) throw new RacePayoutError('The share must be from 0 to 100 percent (0 when the race forgoes it)')
    values = { rev_share_pct: n, ...(deal.payoutPerOrder != null ? { payout_per_order: null } : {}) }
  } else if (structure === 'per_order') {
    const n = Number(perOrder)
    if (!Number.isFinite(n) || n <= 0 || n > 1000) throw new RacePayoutError('The amount per order must be between $0 and $1,000')
    values = { payout_per_order: Math.round(n * 100) / 100 }
  } else throw new RacePayoutError('structure must be percent or per_order')
  try {
    await patchDeal(dealId, values)
  } catch (err) {
    const msg = String(err?.message || '')
    if (/payout_per_order/.test(msg) || err?.status === 400) throw new RacePayoutError(`Attio refused the write${/payout_per_order/.test(msg) || structure === 'per_order' ? ': add a "payout_per_order" number attribute to deals in Attio first' : ''}.`)
    throw err
  }
  const fresh = await getDeal(dealId, { fresh: true })
  await rememberDeal(fresh)
  const prev = (await loadState([dealId]))[dealId]
  const state = prev?.sales ? await saveState(dealId, { ...prev, termsUsed: termsFor(fresh) }) : prev
  return view(fresh, state, today)
}

/**
 * Email the race partner their report, from the sender's own Gmail (the
 * mailbox synced to Attio, so it logs on the deal), and mark the report sent.
 * Only once the window has closed and a pull after the close has made the
 * numbers final, and never a report with no sales (the runbook's rule).
 */
export async function emailRacePartner(dealId, { to, subject, text, userId }, { today = todayET() } = {}) {
  const deal = await getDeal(dealId, { fresh: true })
  if (!deal) throw new RacePayoutError('No such deal in Attio', 404)
  const prev = (await loadState([dealId]))[dealId] || {}
  const r = view(deal, prev, today)
  if (!r.sales) throw new RacePayoutError('Pull the sales first')
  if (!r.final) throw new RacePayoutError(r.windowClosed ? 'These numbers were pulled before the window closed. Pull again, then email.' : `The window is still open until ${dayLabel(r.window.end, 'long')}; the numbers are not final yet.`)
  if (!r.sales.unitsSold) throw new RacePayoutError('No sales to report. Check the products matched before emailing a race.')
  const addr = String(to || '').trim()
  if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(addr)) throw new RacePayoutError('Enter one email address to send to')
  const subj = String(subject || '').trim().slice(0, 200)
  const body = String(text || '').trim()
  if (!subj || !body) throw new RacePayoutError('The email needs a subject and a message')
  const sent = await sendMessage({ userId, to: addr, subject: subj, html: textToHtml(body) })
  const state = await saveState(dealId, { ...prev, status: prev.status === 'paid' ? 'paid' : 'sent', sentAt: new Date().toISOString(), emailedTo: addr, gmailThreadId: sent.threadId || null })
  return view(deal, state, today)
}
