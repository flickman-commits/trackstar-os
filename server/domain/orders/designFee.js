/**
 * The custom design fee a customer paid: the fee on the site when they
 * ordered, which is not today's fee (Settings > Pricing moves it with the
 * custom queue).
 *
 * Since 2026-12-01 the storefront's custom wizard writes it on the print as
 * the hidden line item property "_Design fee" ("$200"). The leading
 * underscore keeps it out of the cart, checkout and the customer's emails.
 * An order from before that is read off the fee's own history: every save of
 * the fee is a ProductEditBatch of kind custom_fee (api/_routes/products/
 * custom-fee.js), and an undo puts the old fee back at its undoneAt.
 *
 * For Support, never for designers: the caller decides who sees it.
 */
import prisma from '../../db.js'
import { DEFAULT_FEE } from '../../services/customPricing.js'

export const DESIGN_FEE_PROP = '_Design fee'

/** "$200", "200", "$1,250.00" -> whole dollars; anything else -> null. */
export function parseFee(value) {
  const s = String(value ?? '').replace(/[$,\s]/g, '')
  if (!/^\d+(\.\d+)?$/.test(s)) return null
  return Math.round(Number(s))
}

/**
 * The fee written on the order, from Shopify line items in either shape:
 * REST (properties [{ name, value }]) or GraphQL (customAttributes [{ key, value }]).
 */
export function feeOnLines(lineItems) {
  for (const li of lineItems || []) {
    for (const p of [...(li?.properties || []), ...(li?.customAttributes || [])]) {
      if ((p?.name ?? p?.key) === DESIGN_FEE_PROP) {
        const fee = parseFee(p.value)
        if (fee != null) return fee
      }
    }
  }
  return null
}

/** Each change to the fee, oldest first: [{ at: Date, fee }]. */
export function timelineFrom(batches) {
  const events = []
  for (const b of batches || []) {
    const f = b.filters || {}
    if (f.kind !== 'custom_fee' || !f.feeSaved || !Number.isInteger(f.feeAfter)) continue
    events.push({ at: new Date(b.createdAt), fee: f.feeAfter })
    if (b.undoneAt && Number.isInteger(f.feeBefore)) events.push({ at: new Date(b.undoneAt), fee: f.feeBefore })
  }
  return events.sort((a, b) => a.at - b.at)
}

/** The fee in force at `at`: the last change before it, else the fee before any change was saved. */
export function feeAt(timeline, at) {
  const t = new Date(at)
  if (Number.isNaN(t.getTime())) return null
  let fee = DEFAULT_FEE
  for (const e of timeline) {
    if (e.at > t) break
    fee = e.fee
  }
  return fee
}

let cache = null
/** The fee's history, read at most once a minute. */
export async function feeTimeline() {
  if (cache && Date.now() - cache.at < 60_000) return cache.value
  const batches = await prisma.productEditBatch.findMany({
    where: { filters: { path: ['kind'], equals: 'custom_fee' } },
    select: { createdAt: true, undoneAt: true, filters: true },
  })
  const value = timelineFrom(batches)
  cache = { at: Date.now(), value }
  return value
}

/**
 * What a custom order paid for its design: { dollars, from }, where from is
 * 'order' (written on it at checkout) or 'history' (the fee the site showed
 * that day). Null when it cannot be said.
 */
export function designFeeFor({ lineItems, orderedAt }, timeline) {
  const written = feeOnLines(lineItems)
  if (written != null) return { dollars: written, from: 'order' }
  const fee = timeline ? feeAt(timeline, orderedAt) : null
  return fee == null ? null : { dollars: fee, from: 'history' }
}
