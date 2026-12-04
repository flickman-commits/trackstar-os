/**
 * Bulk partner orders.
 *
 * A partner prepays for a run of prints, for one race or spread across
 * several (racesOf). The invoice is Shopify's (billing.js), the runner list comes from the partner (names and addresses
 * only; bibs and times are ours to find), each runner's print is rendered or
 * uploaded, and each goes to Artelo as its own order through the tool
 * (send.js), the way every other order does.
 *
 * Runners are ordinary Order rows of type "bulk" with the bulk order as their
 * parent, so research, weather, the filename convention and the order modal
 * all work on them without knowing anything about this module.
 */
import { fetchWithTimeout } from '../../lib/fetchWithTimeout.js'
import prisma from '../../../api/_lib/prisma.js'
import { getCanonicalRaceName, hasScraperForRace, getCoveredYears, getVerifiedRaceDates } from '../../scrapers/index.js'
import { Prisma } from '@prisma/client'
import { parseCsv } from '../../lib/csv.js'
import { ResearchService } from '../../services/ResearchService.js'

export const TURNAROUND_DAYS = 3

/** The Artelo catalog values we ship. Everything else on the sheet is fixed. */
export const FRAME_OPTIONS = ['Unframed', 'Natural Premium Oak', 'Black Premium Oak']
export const SIZE_OPTIONS = ['8x10', '12x18', '16x24']

/**
 * The races an order's prints are spread across, each with its year, print
 * count and events note. A charity buys a number of prints and spends them
 * over its races through the year; a line with no raceName is prints not
 * given to a race yet. An order from before `races` existed is its one race.
 */
export function racesOf(order) {
  if (Array.isArray(order?.races) && order.races.length) {
    return order.races.map(r => ({ raceName: r.raceName || null, raceYear: r.raceName ? Number(r.raceYear) : null, quantity: Number(r.quantity) || 0, events: r.events || null }))
  }
  return [{ raceName: order.raceName, raceYear: order.raceYear, quantity: order.quantity || 0, events: order.events || null }]
}
export const isMultiRace = order => Array.isArray(order?.races) && order.races.length > 1
/** A runner belongs to this line. */
export const onLine = (line, runner) => Boolean(line.raceName) && runner.raceName === line.raceName && Number(runner.raceYear) === Number(line.raceYear)
export const lineLabel = l => (l.raceName ? `${l.raceName} ${l.raceYear}` : 'Race to be decided')

/**
 * Each line's race date: the pinned, verified one, else the date on the race
 * row (Settings > Race Data). Null when nobody has one yet, which for a race
 * months out is usual.
 */
export async function withRaceDates(lines) {
  const named = lines.filter(l => l.raceName)
  const rows = named.length
    ? await prisma.race.findMany({ where: { OR: named.map(l => ({ raceName: getCanonicalRaceName(l.raceName) || l.raceName, year: l.raceYear })), raceDate: { not: null } }, select: { raceName: true, year: true, raceDate: true } })
    : []
  return lines.map(l => {
    if (!l.raceName) return { ...l, raceDate: null }
    const canonical = getCanonicalRaceName(l.raceName) || l.raceName
    return { ...l, raceDate: verifiedRaceDate(l.raceName, l.raceYear) || rows.find(r => r.raceName === canonical && r.year === l.raceYear)?.raceDate || null }
  })
}

export function nextNumber(last) {
  const n = last ? parseInt(String(last).replace(/\D/g, ''), 10) || 0 : 0
  return `BULK-${String(n + 1).padStart(4, '0')}`
}

export function dueDateFor(raceDate) {
  if (!raceDate) return null
  return new Date(new Date(raceDate).getTime() + TURNAROUND_DAYS * 86400000)
}

/** The pinned, verified date for a race year, or null. Never computed. */
export function verifiedRaceDate(raceName, year) {
  const canonical = getCanonicalRaceName(raceName) || raceName
  const pinned = getVerifiedRaceDates()[canonical]?.[year]
  return pinned ? new Date(`${pinned}T12:00:00Z`) : null
}

/**
 * Parse a runner list. Accepts CSV with a header row (any order, loose
 * names) or plain lines of "First Last". Returns rows and the problems that
 * would stop a row shipping, so the person can fix the list before it lands.
 */
export function parseRunnerList(text) {
  const raw = String(text || '').replace(/^\uFEFF/, '').trim()
  if (!raw) return { rows: [], problems: ['The list is empty'] }
  const hasCommas = raw.split('\n')[0].includes(',') || raw.split('\n')[0].includes('\t')
  const rows = []
  const problems = []
  if (hasCommas) {
    const parsed = parseCsv(raw.includes('\t') && !raw.includes(',') ? raw.replace(/\t/g, ',') : raw)
    const header = (parsed.headers || []).map(h => String(h || '').trim().toLowerCase())
    const body = parsed.rows || []
    const col = (...names) => header.findIndex(h => names.some(n => h === n || h.replace(/[^a-z0-9]/g, '') === n.replace(/[^a-z0-9]/g, '')))
    const iFirst = col('first name', 'first', 'firstname')
    const iLast = col('last name', 'last', 'lastname', 'surname')
    const iName = col('name', 'runner', 'runner name', 'full name')
    const iEmail = col('email', 'e-mail')
    const iL1 = col('address', 'address line 1', 'address 1', 'street', 'line1')
    const iL2 = col('address line 2', 'address 2', 'apt', 'line2', 'unit')
    const iCity = col('city', 'city/town', 'town')
    const iState = col('state', 'state/province/region', 'province', 'region')
    const iZip = col('zip', 'zip/postal code', 'postal code', 'postcode', 'zipcode')
    const iCountry = col('country')
    if (iFirst < 0 && iName < 0) return { rows: [], problems: ['Could not find a name column. Use "First Name" and "Last Name", or "Name".'] }
    for (let r = 0; r < body.length; r++) {
      const cells = body[r]
      if (!cells || cells.every(c => !String(c || '').trim())) continue
      const g = i => (i >= 0 ? String(cells[i] || '').trim() : '')
      const name = iFirst >= 0 ? `${g(iFirst)} ${g(iLast)}`.trim() : g(iName)
      if (!name) { problems.push(`Row ${r + 2}: no name`); continue }
      const row = {
        runnerName: name,
        email: g(iEmail) || null,
        address: {
          line1: g(iL1), line2: g(iL2), city: g(iCity), state: g(iState), zip: g(iZip),
          country: g(iCountry) || 'United States',
        },
      }
      row.address = normalizeZip(row.address)
      const zipProblem = row.address.zip ? usZipProblem(row.address) : null
      if (zipProblem) problems.push(`${name}: ${zipProblem}`)
      if (!row.address.line1 || !row.address.city || !row.address.zip) problems.push(`${name}: address is incomplete`)
      rows.push(row)
    }
  } else {
    for (const line of raw.split('\n')) {
      const name = line.trim()
      if (!name) continue
      rows.push({ runnerName: name, email: null, address: { line1: '', line2: '', city: '', state: '', zip: '', country: 'United States' } })
      problems.push(`${name}: no address yet`)
    }
  }
  return { rows, problems }
}

/**
 * Put back the leading zero a spreadsheet drops. Excel stores 06477 as the
 * number 6477, so a list typed or pasted from one arrives with 4-digit zips
 * for every state whose zips start with 0 (BULK-0001: 20 CT, MA and NJ
 * runners went to Artelo that way on Nov 6-7, 2026). Only for those states:
 * a short zip anywhere else is a typo a person has to fix, and usZipProblem
 * stops it at send.
 */
const ZERO_ZIP_STATES = new Set(['CT', 'MA', 'ME', 'NH', 'NJ', 'RI', 'VT', 'PR', 'VI', 'AE',
  'CONNECTICUT', 'MASSACHUSETTS', 'MAINE', 'NEW HAMPSHIRE', 'NEW JERSEY', 'RHODE ISLAND', 'VERMONT', 'PUERTO RICO'])
const isUs = c => ['', 'US', 'USA', 'UNITED STATES', 'UNITED STATES OF AMERICA'].includes(String(c || '').trim().toUpperCase())
export function normalizeZip(address) {
  if (!address || !isUs(address.country)) return address
  const zip = String(address.zip || '').trim()
  const m = zip.match(/^(\d{3,4})(-\d{4})?$/)
  if (!m || !ZERO_ZIP_STATES.has(String(address.state || '').trim().toUpperCase())) return address
  return { ...address, zip: m[1].padStart(5, '0') + (m[2] || '') }
}

/** Why a US address's zip cannot be right, or null. */
export function usZipProblem(address) {
  if (!address || !isUs(address.country)) return null
  const zip = String(address.zip || '').trim()
  return /^\d{5}(-\d{4})?$/.test(zip) ? null : `Zip "${zip}" is not a 5-digit US zip`
}

export function addressComplete(a) {
  return Boolean(a && a.line1 && a.city && a.zip)
}

/**
 * The address an order's prints go to when it ships everything to the
 * organization (billing.js), in the runner-address shape; null when each
 * runner gets their own.
 */
export async function orgShipTo(bulk) {
  const terms = 'shipping' in bulk ? bulk : await prisma.bulkOrder.findUnique({ where: { id: bulk.id }, select: { shipping: true, shipToAddress: true } })
  const a = terms?.shipping === 'organization' ? terms.shipToAddress : null
  return a ? { line1: a.address1 || '', line2: a.address2 || '', city: a.city || '', state: a.province || '', zip: a.zip || '', country: a.country === 'US' || !a.country ? 'United States' : a.country } : null
}

/**
 * The runner's print is in production once their order exists at Artelo (or
 * is being created there), or the runner was closed by hand. A rendered,
 * approved print that has not gone yet is not: removing or changing the
 * runner simply means it never goes.
 */
export function inProduction(o) {
  const a = o?.arteloOrderData || {}
  return Boolean(o?.status === 'completed' || o?.bulkSentAt || a.id || a.creatingAt)
}

/**
 * Create runner rows under a bulk order, for one of its races (`race`; left
 * out when the order has only one). Skips exact duplicate names already
 * present. Each runner carries the run's event, so research searches that
 * event; when the order ships to the organization, that is every runner's
 * address and the list needs names only.
 */
export async function addRunners(bulk, rows, race = null) {
  const shipTo = await orgShipTo(bulk)
  // Which race these runners ran: the one given, or the order's only race.
  const lines = racesOf(bulk).filter(l => l.raceName)
  const line = race ? lines.find(l => l.raceName === (getCanonicalRaceName(race.raceName) || race.raceName) && l.raceYear === Number(race.raceYear)) : lines.length === 1 ? lines[0] : null
  if (!line) throw Object.assign(new Error(race ? 'That race is not on this order' : 'Choose which race these runners ran'), { status: 400, expose: true })
  const [dated] = await withRaceDates([line])
  const dueDate = isMultiRace(bulk) ? dueDateFor(dated.raceDate) : bulk.dueDate
  const existing = await prisma.order.findMany({ where: { bulkOrderId: bulk.id }, select: { runnerName: true, lineItemIndex: true, raceName: true, raceYear: true } })
  // The same name twice is a duplicate, within a race: someone can run Tokyo and London for the same charity.
  const seen = new Set(existing.filter(e => onLine(line, e) || !isMultiRace(bulk)).map(e => e.runnerName.trim().toLowerCase()))
  let idx = existing.reduce((m, e) => Math.max(m, e.lineItemIndex), 0)
  const created = []
  for (const row of rows) {
    const key = row.runnerName.trim().toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    idx += 1
    const order = await prisma.order.create({
      data: {
        orderNumber: `${bulk.number}-${idx}`,
        parentOrderNumber: bulk.number,
        lineItemIndex: idx,
        source: 'bulk',
        arteloOrderData: {},
        raceName: line.raceName,
        raceYear: line.raceYear,
        runnerName: row.runnerName.trim(),
        productSize: bulk.productSize,
        frameType: bulk.frameType,
        trackstarOrderType: 'bulk',
        bulkOrderId: bulk.id,
        shippingAddress: shipTo || normalizeZip(row.address),
        customerEventType: bulk.eventType || null,
        customerEmail: row.email,
        customerName: row.runnerName.trim().split(/\s+/)[0],
        dueDate,
      },
    })
    created.push(order)
  }
  return created
}

/** What has to be true before the run can go. Each item is a light, not a gate, except paid. */
export async function readiness(bulk, runners) {
  const canonical = getCanonicalRaceName(bulk.raceName) || bulk.raceName
  const scraper = hasScraperForRace(bulk.raceName)
  const covered = scraper ? getCoveredYears(bulk.raceName) : null
  const yearOk = scraper && (covered === null || covered.includes(bulk.raceYear))
  const health = scraper ? await prisma.scraperHealth.findUnique({ where: { race_year: { race: canonical, year: bulk.raceYear } } }) : null
  const design = bulk.partnerOrderId
    ? await prisma.order.findUnique({ where: { id: bulk.partnerOrderId }, select: { designStatus: true, proofs: { where: { status: 'approved' }, select: { imageUrl: true }, take: 1 } } })
    : null
  const withAddress = runners.filter(r => addressComplete(r.shippingAddress)).length
  return {
    paid: Boolean(bulk.paidAt),
    raceDate: { ok: Boolean(bulk.raceDate), date: bulk.raceDate },
    scraper: {
      ok: scraper && yearOk && health?.status !== 'broken',
      configured: scraper,
      yearConfigured: yearOk,
      health: health ? { status: health.status, checkedAt: health.checkedAt, detail: health.detail } : null,
    },
    design: {
      ok: Boolean(design && ['approved_by_customer', 'final_pdf_uploaded', 'sent_to_production'].includes(design.designStatus)),
      status: design?.designStatus || null,
      approvedImageUrl: design?.proofs?.[0]?.imageUrl || null,
    },
    runners: { total: runners.length, withAddress, ok: runners.length > 0 && withAddress === runners.length },
  }
}

/**
 * Research every runner that has not been researched yet, in order, stopping
 * after `limit` so a 100-person list does not hold one request for minutes.
 * Returns what happened so the caller can show it and call again.
 */
// A runner looked up in the last six hours and not found is not tried again
// yet. "Not found" leaves researchedAt empty, so without this the first few
// runners were looked up over and over and everyone after them never was.
// Order.researchAttemptedAt marks each attempt (the research row keeps its
// first createdAt when a lookup is repeated, so it cannot tell).
const RETRY_AFTER_MS = 6 * 3600e3

export async function researchPending(bulk, { limit = 10, now = new Date() } = {}) {
  const due = { bulkOrderId: bulk.id, bulkDnfAt: null, researchedAt: null, OR: [{ researchAttemptedAt: null }, { researchAttemptedAt: { lt: new Date(now.getTime() - RETRY_AFTER_MS) } }] }
  // Spread over several races: only the runners whose race has been run
  // (half a day ago, so the timer has posted results).
  if (isMultiRace(bulk)) {
    const raced = (await withRaceDates(racesOf(bulk))).filter(l => l.raceDate && new Date(l.raceDate).getTime() <= now.getTime() - 12 * 3600e3)
    if (!raced.length) return { done: [], remaining: 0 }
    due.AND = [{ OR: raced.map(l => ({ raceName: l.raceName, raceYear: l.raceYear })) }]
  }
  const runners = await prisma.order.findMany({
    where: due,
    orderBy: { lineItemIndex: 'asc' },
    take: limit,
  })
  const service = new ResearchService()
  const results = []
  for (const r of runners) {
    await prisma.order.update({ where: { id: r.id }, data: { researchAttemptedAt: new Date() } })
    try {
      const out = await service.researchOrder(r.orderNumber)
      results.push({ orderNumber: r.orderNumber, runnerName: r.runnerName, status: out?.runnerResearch?.researchStatus || 'done' })
    } catch (err) {
      results.push({ orderNumber: r.orderNumber, runnerName: r.runnerName, status: 'error', error: err.message })
    }
  }
  const remaining = await prisma.order.count({ where: due })
  return { done: results, remaining }
}

/**
 * Pick the runner a dropped file belongs to. The tool names files
 * "<orderNumber>_<race>_<Last>.pdf", so the order number wins outright; a
 * file named by hand matches on last name when exactly one runner has it.
 */
export function matchFileToRunner(filename, runners) {
  const base = String(filename || '').replace(/\.[a-z0-9]+$/i, '')
  const byNumber = runners.find(r => base.toUpperCase().startsWith(r.orderNumber.toUpperCase()))
  if (byNumber) return { runner: byNumber, how: 'order number' }
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z]/g, '')
  const tokens = base.split(/[_\-\s.]+/).map(norm).filter(Boolean)
  const candidates = runners.filter(r => {
    const parts = r.runnerName.trim().split(/\s+/)
    const last = norm(parts[parts.length - 1])
    return last && tokens.includes(last)
  })
  if (candidates.length === 1) return { runner: candidates[0], how: 'last name' }
  if (candidates.length > 1) {
    // Try first name too.
    const both = candidates.filter(r => tokens.includes(norm(r.runnerName.trim().split(/\s+/)[0])))
    if (both.length === 1) return { runner: both[0], how: 'first and last name' }
    return { runner: null, how: 'ambiguous', candidates }
  }
  return { runner: null, how: 'no match' }
}

/**
 * Where a production file may live: our own storage (where api/_routes/bulk/files.js
 * puts uploads) or a Google Drive link. The URL is what Artelo prints and what
 * checkUrl fetches, so an arbitrary one is both a wrong print and a way to
 * make the server fetch any address.
 */
export function isAllowedFileUrl(value) {
  let u
  try { u = new URL(String(value)) } catch { return false }
  if (u.protocol !== 'https:' || (u.port && u.port !== '443')) return false
  const storage = String(process.env.SUPABASE_URL || '').replace(/\/$/, '')
  if (storage && String(value).startsWith(`${storage}/storage/v1/object/public/`)) return true
  return ['drive.google.com', 'docs.google.com', 'drive.usercontent.google.com'].includes(u.hostname)
}

/** Does Artelo's fetcher see the file? A plain unauthenticated GET, like theirs. */
export async function checkUrl(url) {
  if (!isAllowedFileUrl(url)) return { ok: false, status: 0, error: 'Not a storage or Google Drive link' }
  try {
    const res = await fetchWithTimeout(url, { method: 'GET', headers: { Range: 'bytes=0-0' }, redirect: 'follow' }, 10_000)
    const ok = res.status === 200 || res.status === 206
    return { ok, status: res.status, contentType: res.headers.get('content-type') }
  } catch (err) {
    return { ok: false, status: 0, error: err.message }
  }
}

/** The Artelo sheet rows, in the template's column order. */

/**
 * Every 10 minutes (orders/auto-import): research a few runners of paid runs
 * whose race is over, so names added while a run is still collecting are not
 * left for the morning pass (bulk/attention.js), which only gets through a
 * handful. Half a day after the start, so the timer has posted results.
 */
export async function researchRacedRunners({ limit = 10, now = new Date() } = {}) {
  const runs = await prisma.bulkOrder.findMany({
    where: { status: { not: 'submitted' }, paidAt: { not: null }, OR: [{ raceDate: { not: null, lte: new Date(now.getTime() - 12 * 3600e3) } }, { races: { not: Prisma.AnyNull } }], runners: { some: { bulkDnfAt: null, researchedAt: null, OR: [{ researchAttemptedAt: null }, { researchAttemptedAt: { lt: new Date(now.getTime() - RETRY_AFTER_MS) } }] } } },
    orderBy: { dueDate: 'asc' },
  })
  const out = { researched: 0, runs: [] }
  const cutoff = now.getTime() - 12 * 3600e3
  for (const run of runs) {
    // One race: only once it has been run. Several: researchPending takes the runners of the races that have.
    if (!isMultiRace(run) && !(run.raceDate && run.raceDate.getTime() <= cutoff)) continue
    if (out.researched >= limit) break
    const r = await researchPending(run, { limit: limit - out.researched })
    out.researched += r.done.length
    if (r.done.length) out.runs.push(`${run.number}: ${r.done.length} (${r.remaining} left)`)
  }
  return out
}
