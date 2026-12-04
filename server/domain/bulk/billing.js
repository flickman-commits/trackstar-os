/**
 * A bulk order's billing: who is paying, what we agreed, and its Shopify
 * invoice. All of it lives on the BulkOrder row itself; there is no separate
 * deal record. An order is for one race, or a number of prints spread across
 * several (a charity buys 45 and spends them over its races through the
 * year): `races` holds each race's count, and prints not given to a race yet.
 *
 * The order holds the organization and contact, standard prints (our race
 * design, rendered by the worker) or co-branded (their design, from its own
 * production file), the discount, and where the prints ship. The invoice is a
 * Shopify draft order with a line per race, built from the race's real product
 * in the order's size and frame, with the discount applied, shipping free, and
 * tags "bulk" plus the order number. Once they pay, the draft becomes an
 * order carrying those tags, and shopifyBulk.js marks the bulk order paid by
 * its number (never by partner name). Prices are Shopify's, read live; money
 * here is integer cents (CLAUDE.md).
 */
import { fetchArteloCost } from '../../services/arteloCosts.js'
import { SHOPIFY_FEE_PERCENT, SHOPIFY_FEE_FIXED } from '../../services/pricing.js'
import { templateKey, uploadTemplateUrl, saveUploadedTemplate, templateDownloadUrl } from '../render/templates.js'
import prisma from '../../db.js'
import { Prisma } from '@prisma/client'
import { shopifyAdminUrl, shopifyDraftAdminUrl } from '../../lib/links.js'
import { shopifyGraphQL } from '../../services/shopifyAuth.js'
import { eventFiles } from './eventFiles.js'
import { eventPart } from '../render/spec.js'
import { getCanonicalRaceName } from '../../scrapers/index.js'
import { nextNumber, dueDateFor, verifiedRaceDate, racesOf, isMultiRace, onLine, lineLabel, withRaceDates, FRAME_OPTIONS, SIZE_OPTIONS } from './bulkOrders.js'
import { charityTier, MAX_DISCOUNT_PERCENT, MAX_QUOTED_PERCENT } from './charityTiers.js'
import { defaultAssigneeFor } from '../orders/assignment.js'
import { createRacePartnerOrder } from '../orders/racePartner.js'

export class BulkError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; this.expose = true }
}

export const EVENT_OPTIONS = ['Marathon', 'Half Marathon', '10 Miler', '10K', '8K', '5K']
export const PRINT_KINDS = ['standard', 'cobranded']
/** Who is buying: a race (for its runners, sometimes before we have its design), a charity team, or a company. */
export const PARTNER_TYPES = ['race', 'charity', 'corporate']

/** Our frame value -> the Frame option on the storefront products. */
const SHOP_FRAME = { 'Unframed': 'Unframed', 'Natural Premium Oak': 'Natural Oak', 'Black Premium Oak': 'Black Oak' }
/** Products name the frame either way ("Black Oak", "Black Premium Oak"); compare without "premium". */
const frameKey = v => String(v || '').toLowerCase().replace(/\bpremium\s+/g, '').trim()

const OUR_FRAME = Object.fromEntries(Object.entries(SHOP_FRAME).map(([ours, shop]) => [frameKey(shop), ours]))
let framesCache = null
/**
 * The frames we sell, read from the storefront's race prints so the form
 * offers what the store offers today: [{ value (ours, what Artelo makes), label (the store's word) }].
 * A frame the store has that we cannot make yet is left out; if Shopify
 * cannot be read, the three we have always had.
 */
export async function frameOptions() {
  if (framesCache && Date.now() - framesCache.at < 10 * 60_000) return framesCache.value
  const fallback = FRAME_OPTIONS.map(v => ({ value: v, label: SHOP_FRAME[v] || v }))
  try {
    const products = (await prisma.shopifyProduct.findMany({ where: { status: 'ACTIVE', raceCanonical: { not: null } }, orderBy: { syncedAt: 'desc' }, select: { productId: true, title: true }, take: 60 }))
      .filter(p => !/world majors|custom|bulk/i.test(p.title)).slice(0, 5)
    if (!products.length) return fallback
    const d = await shopifyGraphQL(`query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { variants(first: 50) { nodes { selectedOptions { name value } } } } } }`, { ids: products.map(p => `gid://shopify/Product/${p.productId}`) })
    const seen = []
    for (const p of (d.data || d)?.nodes || []) for (const v of p?.variants?.nodes || []) {
      const frame = (v.selectedOptions || []).find(o => o.name.toLowerCase() === 'frame')?.value
      if (frame && !seen.includes(frame)) seen.push(frame)
    }
    const value = seen.map(label => ({ value: OUR_FRAME[frameKey(label)], label })).filter(f => {
      if (!f.value) console.warn(`[bulk] The store sells a "${f.label}" frame the bulk tool cannot make yet`)
      return Boolean(f.value)
    })
    if (!value.length) return fallback
    framesCache = { at: Date.now(), value }
    return value
  } catch (e) {
    console.warn('[bulk] could not read frames from Shopify:', e.message)
    return fallback
  }
}

const cleanAddress = a => {
  if (!a || typeof a !== 'object') return null
  const out = {}
  for (const k of ['company', 'name', 'address1', 'address2', 'city', 'province', 'zip', 'country', 'phone']) out[k] = String(a[k] || '').trim()
  return out.address1 || out.city ? out : null
}

/** One race on the order: its name, year, how many prints, and which events were sold (a note for us; the lookup finds which race each runner ran). */
function cleanRace(l) {
  const raceName = String(l?.raceName || '').trim()
  const raceYear = Number(l?.raceYear)
  const quantity = parseInt(l?.quantity, 10)
  if (!raceName) throw new BulkError('Which race is it for?')
  if (!Number.isInteger(raceYear) || raceYear < 2000 || raceYear > 2100) throw new BulkError(`${raceName}: the year does not look right`)
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 5000) throw new BulkError(`${raceName}: how many prints?`)
  const events = String(l?.eventNote ?? l?.events ?? '').trim().slice(0, 300) || null
  return { raceName: getCanonicalRaceName(raceName) || raceName, raceYear, quantity, events }
}

/**
 * The order's races from the form: `lines` (each a race, or `tbd: true` for
 * prints not given to a race yet), or one race flat on the body. One size
 * and frame for the whole order, from the body or the first line.
 */
function cleanRaces(input, { keepNames = false } = {}) {
  const raw = Array.isArray(input?.lines) ? input.lines : input?.raceName ? [input] : []
  const lines = []
  let undecided = 0
  for (const l of raw) {
    if (l?.tbd) {
      const q = parseInt(l.quantity, 10)
      if (!Number.isInteger(q) || q < 0 || q > 5000) throw new BulkError('How many prints are still to be decided?')
      undecided += q
      continue
    }
    const r = cleanRace(l)
    if (keepNames) r.raceName = String(l.raceName).trim()
    if (lines.some(x => x.raceName === r.raceName && x.raceYear === r.raceYear)) throw new BulkError(`${r.raceName} ${r.raceYear} is on the order twice`)
    lines.push(r)
  }
  if (!lines.length) throw new BulkError('Which race is it for?')
  if (lines.length > 40) throw new BulkError('That is more races than one order holds')
  if (undecided) lines.push({ raceName: null, raceYear: null, quantity: undecided, events: null })
  const first = raw[0] || {}
  const frame = input?.frameType ?? first.frameType
  const size = input?.productSize ?? first.productSize
  return {
    lines,
    frameType: FRAME_OPTIONS.includes(frame) ? frame : 'Unframed',
    productSize: SIZE_OPTIONS.includes(size) ? size : '8x10',
  }
}

/** The columns a set of races fills: the list itself, and its first race and total where one race used to be. */
function raceColumns({ lines, frameType, productSize }) {
  const first = lines[0]
  return {
    races: lines, raceName: first.raceName, raceYear: first.raceYear,
    quantity: lines.reduce((n, l) => n + l.quantity, 0),
    events: lines.length === 1 ? first.events : null,
    frameType, productSize,
  }
}

/** The soonest race date we have for these races, pinned ones only (no lookup). */
const firstRaceDate = lines => lines.map(l => (l.raceName ? verifiedRaceDate(l.raceName, l.raceYear) : null)).filter(Boolean).sort((a, b) => a - b)[0] || null

/** Runners already on the order have to fit the new races: every runner's race still there, with room. */
async function runnersFit(orderId, lines) {
  const runners = await prisma.order.findMany({ where: { bulkOrderId: orderId, bulkDnfAt: null }, select: { raceName: true, raceYear: true } })
  for (const l of lines.filter(x => x.raceName)) {
    const n = runners.filter(r => onLine(l, r)).length
    if (n > l.quantity) throw new BulkError(`${lineLabel(l)} has ${n} runners entered, so it needs at least ${n} prints`)
  }
  const off = runners.filter(r => !lines.some(l => onLine(l, r)))
  if (off.length) throw new BulkError(`${off.length} runner${off.length === 1 ? ' is' : 's are'} entered for ${off[0].raceName} ${off[0].raceYear}. Move or remove them before taking that race off`)
}

function termFields(input) {
  const partnerName = String(input?.partnerName || '').trim()
  if (!partnerName) throw new BulkError('Which organization is this for?')
  const kind = ['percent', 'amount', 'price'].includes(input?.discountKind) ? input.discountKind : null
  const pct = kind === 'percent' ? Math.round(Number(input.discountPercent)) : null
  const cents = kind === 'amount' ? Math.round(Number(input.discountDollars) * 100) : null
  // A price per print: what we quoted them, whatever the list price is now.
  const unitPriceCents = kind === 'price' ? Math.round(Number(input.unitPriceDollars) * 100) : null
  if (kind === 'percent' && !(pct > 0 && pct <= 100)) throw new BulkError('The discount percent should be between 1 and 100')
  if (kind === 'amount' && !(cents > 0)) throw new BulkError('The discount amount should be more than $0')
  if (kind === 'price' && !(unitPriceCents > 0)) throw new BulkError('The price per print should be more than $0')
  const shipping = input?.shipping === 'organization' ? 'organization' : 'runner'
  const shipToAddress = shipping === 'organization' ? cleanAddress(input.shipToAddress) : null
  if (shipping === 'organization' && !(shipToAddress?.address1 && shipToAddress?.city && shipToAddress?.zip)) throw new BulkError('Give the address the prints ship to')
  return {
    partnerName,
    contactName: String(input?.contactName || '').trim() || null,
    contactEmail: String(input?.contactEmail || '').trim().toLowerCase() || null,
    contactPhone: String(input?.contactPhone || '').trim() || null,
    billingAddress: cleanAddress(input?.billingAddress),
    printKind: PRINT_KINDS.includes(input?.printKind) ? input.printKind : 'standard',
    partnerType: PARTNER_TYPES.includes(input?.partnerType) ? input.partnerType : null,
    discountKind: kind, discountPercent: pct, discountCents: cents, unitPriceCents,
    discountNote: String(input?.discountNote || '').trim() || null,
    shipping, shipToAddress,
    notes: String(input?.notes || '').trim() || null,
  }
}

// Prisma wants JSON columns cleared with DbNull, not null.
const json = v => v ?? Prisma.DbNull

/**
 * A ship date typed in by us, for an order that does not ship after its race:
 * Christmas gifts months later (Grandma's sponsors). Left empty, each race's
 * prints ship after that race. "YYYY-MM-DD" -> noon UTC, so it reads as that
 * day anywhere.
 */
function fulfillmentDate(raw, { required = false } = {}) {
  const v = String(raw || '').trim()
  if (!v) { if (required) throw new BulkError('When should the prints ship? Set the fulfillment date'); return null }
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
  const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)) : new Date(v)
  if (Number.isNaN(d.getTime())) throw new BulkError('The fulfillment date does not look right')
  return d
}

/** Co-branding starts at 30 prints for a charity (charityTiers.js); an admin can make an exception. */
function checkCharity(fields, quantity, admin) {
  if (admin || fields.partnerType !== 'charity' || fields.printKind !== 'cobranded') return
  const tier = charityTier(quantity)
  if (!tier.cobranded) throw new BulkError(`Co-branded prints start at ${tier.cobrandedFrom} for a charity. Under that it is our standard print at the same discount`)
}

/** A new bulk order: the organization, the terms, and its races. */
export async function createBulkOrder(input, actor, { admin = false } = {}) {
  const fields = termFields(input)
  // A new race keeps the name as typed: matching it to a race we know could fold it into another one.
  const set = cleanRaces(input, { keepNames: Boolean(input?.newDesign) })
  const cols = raceColumns(set)
  checkCharity(fields, cols.quantity, admin)
  const due = fulfillmentDate(input?.fulfillmentDate)
  const last = await prisma.bulkOrder.findFirst({ orderBy: { createdAt: 'desc' }, select: { number: true } })
  const raceDate = firstRaceDate(set.lines)
  // A race partner we have no design for yet: the design is made in Partners
  // (a new design order, or one already started), and the prints wait on its approval.
  let partnerOrderId = null
  if (fields.partnerType === 'race' && input?.newDesign) {
    if (set.lines.length > 1) throw new BulkError('A new design is for one race. Make an order for each')
    if (input.partnerOrderId) {
      const d = await prisma.order.findFirst({ where: { id: String(input.partnerOrderId), trackstarOrderType: 'race_partner' }, select: { id: true } })
      if (!d) throw new BulkError('That design order is gone. Choose another or start a new one')
      partnerOrderId = d.id
    } else {
      partnerOrderId = (await createRacePartnerOrder({ partnerName: cols.raceName, raceYear: cols.raceYear, contactName: fields.contactName, contactEmail: fields.contactEmail })).id
    }
  }
  const order = await prisma.bulkOrder.create({
    data: {
      ...fields, billingAddress: json(fields.billingAddress), shipToAddress: json(fields.shipToAddress), partnerOrderId,
      ...cols, number: nextNumber(last?.number), raceDate, dueDate: due || dueDateFor(raceDate),
      assigneeId: await defaultAssigneeFor('bulk'), createdById: actor?.id || null,
    },
  })
  return loadBilling(order.id)
}

/**
 * Edit the order after intake: the terms and the races. Only until the invoice
 * goes out; after that the customer has a price, and a change is a new
 * conversation with them. What still moves then: the ship date, the notes,
 * and which races the prints go to (the same number of prints, so the price
 * stands): a charity deciding later where its undecided prints go.
 */
export async function updateBulkOrder(id, input, { admin = false } = {}) {
  const order = await prisma.bulkOrder.findUnique({ where: { id: String(id || '') } })
  if (!order) throw new BulkError('Bulk order not found', 404)
  const due = fulfillmentDate(input?.fulfillmentDate)
  const hasLines = Array.isArray(input?.lines) || Boolean(input?.raceName)
  if (order.paidAt || order.invoiceSentAt) {
    const data = { ...(due ? { dueDate: due } : {}), ...(input?.notes !== undefined ? { notes: String(input.notes || '').trim() || null } : {}) }
    if (Array.isArray(input?.lines)) {
      const set = cleanRaces({ ...input, frameType: order.frameType, productSize: order.productSize })
      const cols = raceColumns(set)
      if (cols.quantity !== order.quantity) throw new BulkError(`The invoice is for ${order.quantity} prints, and these add up to ${cols.quantity}. Move prints between races; the total stays`)
      await runnersFit(order.id, set.lines)
      Object.assign(data, { races: cols.races, raceName: cols.raceName, raceYear: cols.raceYear, events: cols.events, raceDate: firstRaceDate(set.lines) || order.raceDate })
    }
    await prisma.bulkOrder.update({ where: { id: order.id }, data })
    return loadBilling(order.id)
  }
  const fields = termFields({ ...order, discountDollars: order.discountCents != null ? order.discountCents / 100 : undefined, unitPriceDollars: order.unitPriceCents != null ? order.unitPriceCents / 100 : undefined, ...input })
  const set = hasLines ? cleanRaces(input) : null
  const cols = set ? raceColumns(set) : null
  checkCharity(fields, cols ? cols.quantity : order.quantity, admin)
  if (set) {
    const before = racesOf(order)
    // One race swapped for another: its runners go with it. Otherwise they have to fit.
    const swapped = before.length === 1 && set.lines.length === 1 && before[0].raceName && !onLine(set.lines[0], before[0])
    if (swapped) await prisma.order.updateMany({ where: { bulkOrderId: order.id }, data: { raceName: cols.raceName, raceYear: cols.raceYear } })
    else await runnersFit(order.id, set.lines)
    await prisma.order.updateMany({ where: { bulkOrderId: order.id }, data: { frameType: cols.frameType, productSize: cols.productSize } })
  }
  const moved = cols && (cols.raceName !== order.raceName || cols.raceYear !== order.raceYear || isMultiRace(cols) || isMultiRace(order))
  await prisma.bulkOrder.update({
    where: { id: order.id },
    data: {
      ...fields, billingAddress: json(fields.billingAddress), shipToAddress: json(fields.shipToAddress),
      ...(cols || {}), ...(moved ? { raceDate: firstRaceDate(set.lines) } : {}),
      ...(due ? { dueDate: due } : {}),
    },
  })
  return loadBilling(order.id)
}

/** Runner names are due this long before race day. */
export const NAMES_DUE_DAYS = 14

const BILLING_SELECT = {
  id: true, number: true, partnerName: true, raceName: true, raceYear: true, races: true, events: true, quantity: true, productSize: true, frameType: true,
  dueDate: true, raceDate: true, status: true, notes: true,
  contactName: true, contactEmail: true, contactPhone: true, billingAddress: true, printKind: true, partnerType: true, partnerOrderId: true,
  discountKind: true, discountPercent: true, discountCents: true, unitPriceCents: true, currency: true, discountNote: true, shipping: true, shipToAddress: true,
  shopifyDraftId: true, shopifyDraftName: true, invoiceUrl: true, invoiceSentAt: true, shopifyOrderId: true, shopifyOrderName: true, paidAt: true,
  _count: { select: { runners: true } },
}

/** The order's terms and invoice, and a co-branded order's production file and its check. */
export async function loadBilling(id) {
  const order = await prisma.bulkOrder.findUnique({ where: { id: String(id || '') }, select: BILLING_SELECT })
  if (!order) throw new BulkError('Bulk order not found', 404)
  // Where to see the invoice ourselves: the draft (or the paid order) in Shopify admin. invoiceUrl is the customer's checkout.
  order.adminUrl = order.shopifyOrderId ? shopifyAdminUrl(String(order.shopifyOrderId).split('/').pop()) : shopifyDraftAdminUrl(order.shopifyDraftId)
  // Each race with its date, when its runner names are due (two weeks before), and how many runners are in.
  const runners = await prisma.order.findMany({ where: { bulkOrderId: order.id, bulkDnfAt: null }, select: { raceName: true, raceYear: true } })
  const multi = isMultiRace(order)
  order.lines = (await withRaceDates(racesOf(order))).map(l => ({
    ...l, raceDate: l.raceDate ? new Date(l.raceDate).toISOString() : null,
    namesDue: l.raceDate ? new Date(new Date(l.raceDate).getTime() - NAMES_DUE_DAYS * 864e5).toISOString() : null,
    entered: !l.raceName ? 0 : multi ? runners.filter(r => onLine(l, r)).length : runners.length,
  }))
  if (order.partnerType === 'charity') order.tier = charityTier(order.quantity)
  if (order.printKind !== 'cobranded') return order
  // A co-branded order needs its production file for every race (and each distance run there).
  const named = order.lines.filter(l => l.raceName)
  const raceFiles = []
  for (const l of named) raceFiles.push({ raceName: l.raceName, raceYear: l.raceYear, files: await eventFiles({ ...order, raceName: l.raceName, raceYear: l.raceYear, events: l.events }, { byRace: multi }) })
  return { ...order, raceFiles, files: raceFiles[0]?.files || [] }
}

/**
 * Earlier bulk orders' details, newest per organization, to start a new one
 * from: contact, billing, shipping, print kind and (for admins) the discount.
 */
export async function pastDetails() {
  const orders = await prisma.bulkOrder.findMany({ orderBy: { createdAt: 'desc' }, take: 200 })
  const seen = new Set()
  const out = []
  for (const d of orders) {
    const k = d.partnerName.trim().toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    out.push({
      partnerName: d.partnerName, contactName: d.contactName, contactEmail: d.contactEmail, contactPhone: d.contactPhone,
      billingAddress: d.billingAddress, printKind: d.printKind, shipping: d.shipping, shipToAddress: d.shipToAddress, partnerType: d.partnerType,
      discountKind: d.discountKind, discountPercent: d.discountPercent, discountCents: d.discountCents, discountNote: d.discountNote,
    })
  }
  return out
}

/** A co-branded order's production file: a signed upload link, then record it as the order's template. */
export async function productionFileUpload(id, fileName) {
  const order = await prisma.bulkOrder.findUnique({ where: { id: String(id || '') }, select: { number: true, printKind: true } })
  if (!order) throw new BulkError('Bulk order not found', 404)
  if (order.printKind !== 'cobranded') throw new BulkError('Only a co-branded order takes its own production file')
  if (!/\.ai$/i.test(String(fileName || ''))) throw new BulkError('Upload the Illustrator file (.ai)')
  return uploadTemplateUrl(order.number, fileName)
}

/** An event's file label as the keys spell it, or null for the main event. */
function fileEvent(raceName, event) {
  const e = String(event || '').trim()
  if (!e) return null
  if (e.length > 40 || !/^[A-Za-z0-9 .&'-]+$/.test(e)) throw new BulkError('That is not a distance')
  return eventPart(raceName, e)
}

/** Which of the order's races a production file is for: the one named, or its first. */
function fileRace(order, race) {
  const name = String(race || '').trim()
  if (!name) return order.raceName
  const line = racesOf(order).find(l => l.raceName === name)
  if (!line) throw new BulkError('That race is not on this order')
  return line.raceName
}

export async function productionFileSaved(id, path, event = null, race = null) {
  const order = await prisma.bulkOrder.findUnique({ where: { id: String(id || '') }, select: { number: true, raceName: true, raceYear: true, quantity: true, races: true } })
  if (!order) throw new BulkError('Bulk order not found', 404)
  if (!String(path || '').startsWith(`cobranded/${order.number}/`)) throw new BulkError('That upload is not for this order')
  const raceName = fileRace(order, race)
  return saveUploadedTemplate({ raceName, runNumber: order.number, event: fileEvent(raceName, event), path })
}

/** A five-minute link that downloads the order's uploaded production file, named for the order. */
export async function productionFileDownload(id, event = null, race = null) {
  const order = await prisma.bulkOrder.findUnique({ where: { id: String(id || '') }, select: { number: true, raceName: true, raceYear: true, quantity: true, races: true } })
  if (!order) throw new BulkError('Bulk order not found', 404)
  const raceName = fileRace(order, race)
  const raceYear = racesOf(order).find(l => l.raceName === raceName)?.raceYear || order.raceYear
  const ev = fileEvent(raceName, event)
  const t = await prisma.printTemplate.findUnique({ where: { key: templateKey(raceName, [order.number, ev].filter(Boolean).join(' / ')) }, select: { storagePath: true } })
  if (!t?.storagePath) throw new BulkError('This order has no uploaded production file', 404)
  const name = `${raceName} ${raceYear} ${order.number}${ev ? ` ${ev}` : ''}.ai`.replace(/[^A-Za-z0-9 .-]/g, '')
  const url = await templateDownloadUrl(t.storagePath, { ttl: 300, downloadAs: name })
  if (!url) throw new BulkError('Could not make a download link for the file', 502)
  return { url }
}

/** The race's storefront product, and the variant for a size and frame. */
export async function variantFor(raceName, productSize, frameType) {
  const canonical = getCanonicalRaceName(raceName) || raceName
  const products = await prisma.shopifyProduct.findMany({ where: { raceCanonical: canonical, status: 'ACTIVE' }, select: { productId: true, title: true } })
  // The plain race print, not a World Majors or other edition sold beside it.
  const product = products.find(p => !/world majors|custom|bulk/i.test(p.title)) || products[0]
  if (!product) return standardPrice(canonical, productSize, frameType)
  const d = await shopifyGraphQL(`query($id: ID!) { product(id: $id) { title variants(first: 50) { nodes { id price selectedOptions { name value } } } } }`, { id: `gid://shopify/Product/${product.productId}` })
  const p = (d.data || d).product
  const want = { size: productSize, frame: SHOP_FRAME[frameType] || frameType }
  const v = p?.variants?.nodes?.find(x => {
    const o = Object.fromEntries((x.selectedOptions || []).map(s => [s.name.toLowerCase(), s.value]))
    return o.size === want.size && frameKey(o.frame) === frameKey(want.frame)
  })
  if (!v) return { missing: `${p?.title || canonical} has no ${productSize} ${want.frame} variant` }
  return { productTitle: p.title, variantId: v.id, unitCents: Math.round(Number(v.price) * 100) }
}

/**
 * A race with no storefront product yet (a new race partner, design still to
 * make): priced like our standard print in that size and frame, the price most
 * race products carry (they are the same across races; one on sale should not
 * set it). The invoice gets a custom line in place of a product.
 */
async function standardPrice(raceName, productSize, frameType) {
  const products = (await prisma.shopifyProduct.findMany({ where: { status: 'ACTIVE', raceCanonical: { not: null } }, orderBy: { syncedAt: 'desc' }, select: { productId: true, title: true }, take: 60 }))
    .filter(p => !/world majors|custom|bulk/i.test(p.title)).slice(0, 7)
  if (!products.length) return { missing: `No storefront product for ${raceName}, and no other print to price it from` }
  const ids = products.map(p => `gid://shopify/Product/${p.productId}`)
  const d = await shopifyGraphQL(`query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { variants(first: 50) { nodes { price selectedOptions { name value } } } } } }`, { ids })
  const want = { size: productSize, frame: SHOP_FRAME[frameType] || frameType }
  const counts = new Map()
  for (const p of (d.data || d)?.nodes || []) {
    const v = p?.variants?.nodes?.find(x => {
      const o = Object.fromEntries((x.selectedOptions || []).map(s => [s.name.toLowerCase(), s.value]))
      return o.size === want.size && frameKey(o.frame) === frameKey(want.frame)
    })
    if (v) { const c = Math.round(Number(v.price) * 100); counts.set(c, (counts.get(c) || 0) + 1) }
  }
  if (!counts.size) return { missing: `No ${productSize} ${want.frame} print to price ${raceName} from` }
  const unitCents = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0]
  return { productTitle: `${raceName} Personalized Race Print`, customLine: true, unitCents, priceNote: `No product for ${raceName} yet, so priced like our standard ${productSize} ${want.frame} print` }
}

/**
 * What one print costs us to make and ship, in cents. Every runner's print is
 * its own Artelo order to its own door, so it is the single-print price:
 * production, shipping and the package branding. Kept for an hour. Null when
 * Artelo does not answer: the invoice does not wait on it.
 */
const unitCosts = new Map()
async function unitCostCents(productSize, frameType) {
  const key = `${productSize} ${frameType === 'Unframed' ? 'Unframed' : 'Framed'}`
  const hit = unitCosts.get(key)
  if (hit && Date.now() - hit.at < 3600e3) return hit.cents
  try {
    const c = await fetchArteloCost({ size: `x${productSize}`, frameStyle: frameType === 'Unframed' ? 'Unframed' : 'PremiumOak' })
    const cents = Math.round(c.totalCost * 100)
    unitCosts.set(key, { cents, at: Date.now() })
    return cents
  } catch (err) {
    console.error('[bulk] Artelo cost lookup failed:', err.message)
    return null
  }
}

/** What we keep on the order: the total, less making and shipping every print, less the card fee. */
async function keepOn(order, totalCents) {
  if (!(totalCents > 0)) return null
  const unit = await unitCostCents(order.productSize, order.frameType)
  if (unit == null) return null
  const costCents = unit * order.quantity
  const feeCents = Math.round(totalCents * SHOPIFY_FEE_PERCENT + SHOPIFY_FEE_FIXED * 100)
  const keepCents = totalCents - costCents - feeCents
  return { unitCostCents: unit, costCents, feeCents, keepCents, marginPercent: Math.round(keepCents / totalCents * 1000) / 10 }
}

/** What the invoice will say: a line per race priced from Shopify, the discount, the total. */
export async function quote(id) {
  const order = await loadBilling(id)
  const lines = await Promise.all(racesOf(order).map(async (r, i) => {
    // Prints not given to a race yet: our standard print in that size and frame, as a line of its own.
    const v = r.raceName
      ? await variantFor(r.raceName, order.productSize, order.frameType)
      : { ...(await standardPrice('a race to be decided', order.productSize, order.frameType)), productTitle: 'Personalized Race Print, race to be decided', priceNote: null }
    return {
      key: `${order.number}-${i}`, number: order.number, raceName: r.raceName, raceYear: r.raceYear, events: r.events,
      quantity: r.quantity, productSize: order.productSize, frameType: order.frameType,
      ...v, subtotalCents: v.unitCents ? v.unitCents * r.quantity : null,
    }
  }))
  const subtotalCents = lines.reduce((n, l) => n + (l.subtotalCents || 0), 0)
  const missing = lines.map(l => l.missing).filter(Boolean)
  let discountCents = 0
  if (order.discountKind === 'percent') discountCents = Math.round(subtotalCents * order.discountPercent / 100)
  else if (order.discountKind === 'amount') discountCents = Math.min(order.discountCents, subtotalCents)
  else if (order.discountKind === 'price') {
    // A price per print: the discount is whatever brings each print down to it.
    const above = lines.find(l => l.unitCents && l.unitCents < order.unitPriceCents)
    if (above) missing.push(`The price per print ($${(order.unitPriceCents / 100).toFixed(2)}) is above the list price ($${(above.unitCents / 100).toFixed(2)})`)
    else discountCents = lines.reduce((n, l) => n + (l.unitCents ? (l.unitCents - order.unitPriceCents) * l.quantity : 0), 0)
  }
  const gap = taxAddressGap(order)
  if (gap) missing.push(gap)
  const percentOff = subtotalCents ? Math.round(discountCents / subtotalCents * 1000) / 10 : 0
  const totalCents = subtotalCents - discountCents
  const keep = lines.some(l => l.missing) ? null : await keepOn(order, totalCents)
  return { order, lines, subtotalCents, discountCents, percentOff, totalCents, keep, currency: order.currency, missing }
}

/**
 * How far a discount may go without an admin: the program's top discount, or
 * a little past it for a price we quoted before the list price moved, which
 * needs its reason written down. Null when it is fine.
 */
export function discountOverLimit(q) {
  const quoted = q.order.discountKind === 'price'
  const max = quoted ? MAX_QUOTED_PERCENT : MAX_DISCOUNT_PERCENT
  if (q.percentOff > max) return `That is ${q.percentOff}% off, and ${max}% is as far as this goes${quoted ? ' for a price we quoted' : ''}. Ask Matt to build this one`
  if (quoted && q.percentOff > MAX_DISCOUNT_PERCENT && !q.order.discountNote) return `That is ${q.percentOff}% off, past our ${MAX_DISCOUNT_PERCENT}%. Add a discount note saying why (an old quote we are honoring)`
  return null
}

const US_STATES = { alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY', 'puerto rico': 'PR' }
const countryCode = a => { const c = String(a?.country || 'US').trim(); return c.length === 2 ? c.toUpperCase() : 'US' }
/** "Minnesota", "mn", "Minn" -> "MN" for a US address; anything else as typed, upper-cased. */
export function provinceCode(a) {
  const v = String(a?.province || '').trim()
  if (!v) return ''
  if (countryCode(a) === 'US') return US_STATES[v.toLowerCase().replace(/\./g, '')] || v.toUpperCase()
  return v.toUpperCase()
}

/**
 * Shopify charges sales tax by where the order goes: the ship-to address, or
 * the billing address when the prints go to each runner (the address the
 * draft carries). With no full address on it, Shopify charges no tax at all,
 * so the invoice is not built until there is one.
 */
export function taxAddressGap(order) {
  const toOrg = order.shipping === 'organization'
  const a = toOrg ? order.shipToAddress : order.billingAddress
  const which = toOrg ? 'ship-to address' : 'billing address'
  const why = 'Shopify works out sales tax from it'
  if (!a?.address1 || !a?.city || !a?.zip) return `Add the ${which} (street, city, zip): ${why}`
  if (countryCode(a) === 'US' && !/^[A-Z]{2}$/.test(provinceCode(a))) return `Add the state to the ${which}: ${why}`
  return null
}

function shopifyAddress(a, fallbackName) {
  if (!a) return undefined
  return {
    company: a.company || undefined, firstName: undefined, lastName: a.name || fallbackName || undefined,
    address1: a.address1 || undefined, address2: a.address2 || undefined, city: a.city || undefined,
    provinceCode: provinceCode(a) || undefined, zip: a.zip || undefined, countryCode: countryCode(a),
    phone: a.phone || undefined,
  }
}

export function draftInput(q) {
  const { order, lines } = q
  const kindLabel = order.printKind === 'cobranded' ? 'Co-branded' : 'Standard'
  const input = {
    email: order.contactEmail || undefined,
    // The discount note is ours: it stays in the tool, never on anything Shopify holds.
    note: [`Bulk order ${order.number} for ${order.partnerName}.`, order.notes].filter(Boolean).join(' '),
    tags: ['bulk', order.number],
    lineItems: lines.map(l => ({
      // A race with no product yet: a custom line at the standard price (standardPrice).
      ...(l.customLine
        ? { title: `${l.productTitle} (${l.productSize}, ${l.frameType})`, originalUnitPriceWithCurrency: { amount: (l.unitCents / 100).toFixed(2), currencyCode: 'USD' }, requiresShipping: true, taxable: true }
        : { variantId: l.variantId }),
      quantity: l.quantity,
      customAttributes: [
        { key: 'Event', value: l.raceName ? `${l.raceName} ${l.raceYear}` : 'Race to be decided' },
        { key: 'Prints', value: kindLabel },
        { key: 'Bulk order', value: l.number },
      ],
    })),
    shippingLine: { title: 'Free shipping', price: '0.00' },
    billingAddress: shopifyAddress(order.billingAddress, order.contactName),
    shippingAddress: shopifyAddress(order.shipping === 'organization' ? order.shipToAddress : order.billingAddress, order.contactName),
  }
  if (order.discountKind === 'percent') input.appliedDiscount = { valueType: 'PERCENTAGE', value: order.discountPercent, title: 'Bulk discount' }
  if (order.discountKind === 'amount') input.appliedDiscount = { valueType: 'FIXED_AMOUNT', value: order.discountCents / 100, title: 'Bulk discount' }
  if (order.discountKind === 'price' && q.discountCents > 0) input.appliedDiscount = { valueType: 'FIXED_AMOUNT', value: q.discountCents / 100, title: 'Bulk discount' }
  return input
}

/**
 * Build (or rebuild) the order's Shopify draft order and keep its invoice link.
 * A paid order is left alone.
 */
export async function buildInvoice(id, { admin = false } = {}) {
  const q = await quote(id)
  if (q.missing.length) throw new BulkError(`Cannot invoice yet: ${q.missing.join('; ')}`)
  const over = admin ? null : discountOverLimit(q)
  if (over) throw new BulkError(over, 403)
  if (q.order.paidAt) throw new BulkError('This order is paid; its invoice is final')
  const input = draftInput(q)
  const fields = 'draftOrder { id name invoiceUrl status totalPriceSet { shopMoney { amount } } } userErrors { field message }'
  const d = q.order.shopifyDraftId
    ? await shopifyGraphQL(`mutation($id: ID!, $input: DraftOrderInput!) { draftOrderUpdate(id: $id, input: $input) { ${fields} } }`, { id: q.order.shopifyDraftId, input })
    : await shopifyGraphQL(`mutation($input: DraftOrderInput!) { draftOrderCreate(input: $input) { ${fields} } }`, { input })
  const out = (d.data || d)[q.order.shopifyDraftId ? 'draftOrderUpdate' : 'draftOrderCreate']
  if (out?.userErrors?.length) throw new BulkError(`Shopify: ${out.userErrors.map(e => e.message).join('; ')}`)
  const draft = out?.draftOrder
  if (!draft?.id) throw new BulkError('Shopify did not return the draft order')
  await prisma.bulkOrder.update({ where: { id: q.order.id }, data: { shopifyDraftId: draft.id, shopifyDraftName: draft.name, invoiceUrl: draft.invoiceUrl } })
  return { draftName: draft.name, invoiceUrl: draft.invoiceUrl, totalShopify: draft.totalPriceSet?.shopMoney?.amount, quote: q }
}

/** Shopify emails the invoice to the contact. */
export async function sendInvoice(id, { message } = {}) {
  const order = await loadBilling(id)
  if (!order.shopifyDraftId) throw new BulkError('Build the invoice first')
  if (!order.contactEmail) throw new BulkError('Add the contact email first')
  const d = await shopifyGraphQL(`mutation($id: ID!, $email: EmailInput) { draftOrderInvoiceSend(id: $id, email: $email) { draftOrder { id } userErrors { field message } } }`, {
    id: order.shopifyDraftId,
    email: { to: order.contactEmail, subject: `Invoice from Trackstar: ${order.partnerName}`, customMessage: String(message || '').trim() || undefined },
  })
  const out = (d.data || d).draftOrderInvoiceSend
  if (out?.userErrors?.length) throw new BulkError(`Shopify: ${out.userErrors.map(e => e.message).join('; ')}`)
  await prisma.bulkOrder.update({ where: { id: order.id }, data: { invoiceSentAt: new Date() } })
  return { sentTo: order.contactEmail }
}

/**
 * An order that fell through: its runners, their research, the order and its
 * unpaid Shopify draft go. A paid order is refused: set it back to not paid
 * first, so a paid order cannot vanish by a misclick.
 */
export async function deleteRun(id) {
  const order = await prisma.bulkOrder.findUnique({ where: { id: String(id || '') } })
  if (!order) throw new BulkError('Bulk order not found', 404)
  if (order.paidAt) throw new BulkError('This order is marked paid. Set it back to not paid first if it really is off.')
  const runners = await prisma.order.findMany({ where: { bulkOrderId: order.id }, select: { id: true } })
  await prisma.runnerResearch.deleteMany({ where: { orderId: { in: runners.map(r => r.id) } } })
  await prisma.order.deleteMany({ where: { bulkOrderId: order.id } })
  await prisma.bulkOrder.delete({ where: { id: order.id } })

  const out = { number: order.number, partnerName: order.partnerName, runners: runners.length, draftDeleted: null, draftLeft: null }
  if (order.shopifyDraftId) {
    try {
      const d = await shopifyGraphQL('mutation($input: DraftOrderDeleteInput!) { draftOrderDelete(input: $input) { deletedId userErrors { message } } }', { input: { id: order.shopifyDraftId } })
      if ((d.data || d).draftOrderDelete?.deletedId) out.draftDeleted = order.shopifyDraftName
      else out.draftLeft = order.shopifyDraftName
    } catch (e) {
      console.warn('[bulk] draft delete failed:', e.message)
      out.draftLeft = order.shopifyDraftName
    }
  }
  return out
}

/**
 * Where the invoice stands: not_sent (no invoice out yet), sent (emailed,
 * waiting on them), paid.
 */
export function paymentStatus(order) {
  if (order?.paidAt) return 'paid'
  return order?.invoiceSentAt ? 'sent' : 'not_sent'
}

/**
 * Read the draft order back from Shopify so the status follows it: emailed
 * from Shopify itself counts as sent, and a paid order marks the bulk order
 * paid without waiting for the import. Quiet on any Shopify error.
 */
export async function syncDraftStatus(id) {
  const order = await prisma.bulkOrder.findUnique({ where: { id: String(id || '') }, select: { id: true, number: true, shopifyDraftId: true, paidAt: true, invoiceSentAt: true } })
  if (!order?.shopifyDraftId || order.paidAt) return
  try {
    const d = await shopifyGraphQL(`query($id: ID!) { draftOrder(id: $id) { status invoiceSentAt order { legacyResourceId name displayFinancialStatus } } }`, { id: order.shopifyDraftId })
    const draft = (d.data || d).draftOrder
    if (!draft) return
    if (draft.invoiceSentAt && !order.invoiceSentAt) await prisma.bulkOrder.update({ where: { id: order.id }, data: { invoiceSentAt: new Date(draft.invoiceSentAt) } })
    const paid = draft.order
    if (paid && ['PAID', 'PARTIALLY_REFUNDED'].includes(paid.displayFinancialStatus)) {
      await markPaid(order.number, { shopifyOrderId: String(paid.legacyResourceId), shopifyOrderName: paid.name })
    }
  } catch (e) { console.warn('[bulk] draft status sync failed:', e.message) }
}

/**
 * Set by hand (the status pill): not sent clears the sent date and paid,
 * sent marks it emailed, paid marks it paid.
 */
export async function setPaymentStatus(id, status) {
  const order = await prisma.bulkOrder.findUnique({ where: { id: String(id || '') } })
  if (!order) throw new BulkError('Bulk order not found', 404)
  const now = new Date()
  if (status === 'paid') {
    await prisma.bulkOrder.update({ where: { id: order.id }, data: { paidAt: order.paidAt || now, invoiceSentAt: order.invoiceSentAt || now } })
  } else if (status === 'sent' || status === 'not_sent') {
    await prisma.bulkOrder.update({ where: { id: order.id }, data: { paidAt: null, invoiceSentAt: status === 'sent' ? (order.invoiceSentAt || now) : null } })
  } else throw new BulkError('Pick not sent, sent or paid')
}

/** Shopify says the order's invoice is paid (found by its number tag). */
export async function markPaid(number, { shopifyOrderId, shopifyOrderName }) {
  const order = await prisma.bulkOrder.findUnique({ where: { number } })
  if (!order) return null
  const taken = shopifyOrderId && await prisma.bulkOrder.findFirst({ where: { shopifyOrderId, NOT: { id: order.id } }, select: { id: true } })
  await prisma.bulkOrder.update({
    where: { id: order.id },
    data: { paidAt: order.paidAt || new Date(), shopifyOrderName, ...(taken ? {} : { shopifyOrderId }) },
  })
  return order
}
