/**
 * Support > Help > Offers: what is on the site right now, so a rep answering
 * "is there a sale?" or "did I get the BOGO?" does not have to ask Matt
 * (Matt's support team, 2026-12-04). Three kinds:
 *
 *   automatic   Shopify automatic discounts (buy one get one 25% off):
 *               what checkout applies with no code. Read live.
 *   codes       Shopify codes that work store-wide for anyone: no use limit
 *               and not tied to particular products. Read live. Codes made
 *               for one group are left out (Matt, 2026-12-04): a race's code
 *               (MISSISSIPPI), a partner's or charity's (ZEROCANCER-15), a
 *               giveaway winner's, a rep's personal code (JANE-15). Klaviyo's
 *               batches are listed once per kind (WELCOME, FRIEND, CELEBRATE).
 *   site        offers only the theme runs (free US shipping over $100, a
 *               gift with purchase like Black Friday's): not discounts in
 *               Shopify, so an admin lists them here, with dates.
 *
 * Offers that ended in the last 14 days are listed apart, for "I missed the
 * sale". Ask and Claude's drafts read the same list (offersText).
 */
import prisma from '../../db.js'
import { shopifyGraphQL } from '../../services/shopifyAuth.js'
import { UserError } from './errors.js'

const SITE_KEY = 'support_site_offers'
const ENDED_DAYS = 14
const CACHE_MS = 5 * 60 * 1000

const FIELDS = `
  __typename
  ... on DiscountAutomaticBasic { title status startsAt endsAt summary }
  ... on DiscountAutomaticBxgy { title status startsAt endsAt summary }
  ... on DiscountAutomaticFreeShipping { title status startsAt endsAt summary }
  ... on DiscountAutomaticApp { title status startsAt endsAt }
  ... on DiscountCodeBasic { title status startsAt endsAt summary usageLimit appliesOncePerCustomer codesCount { count } codes(first: 1) { nodes { code } } customerGets { items { __typename } } }
  ... on DiscountCodeBxgy { title status startsAt endsAt summary usageLimit appliesOncePerCustomer codesCount { count } codes(first: 1) { nodes { code } } customerGets { items { __typename } } }
  ... on DiscountCodeFreeShipping { title status startsAt endsAt summary usageLimit appliesOncePerCustomer codesCount { count } codes(first: 1) { nodes { code } } }
  ... on DiscountCodeApp { title status startsAt endsAt usageLimit appliesOncePerCustomer codesCount { count } codes(first: 1) { nodes { code } } }`

const QUERY = `
  query($q: String!, $after: String) {
    discountNodes(first: 100, query: $q, after: $after, sortKey: CREATED_AT, reverse: true) {
      nodes { id discount { ${FIELDS} } }
      pageInfo { hasNextPage endCursor }
    }
  }`

/** Klaviyo's unique-code batches are named "<KIND> (2026-12-04 02:20)". */
const KLAVIYO = /^(.+?)\s*\(\d{4}-\d{2}-\d{2}[^)]*\)\s*$/

const clean = s => String(s || '').replace(/\s*•\s*/g, ' · ').trim()

/**
 * One Shopify discount, sorted into what the Offers tab shows. Pure.
 *   { kind: 'automatic' | 'code' | 'email' | 'group', ... }
 * code: store-wide, for anyone (no use limit, not tied to particular products).
 * group: made for one race, partner, charity, winner or person; never listed.
 */
export function classifyDiscount(node) {
  const d = node?.discount || node || {}
  const automatic = String(d.__typename || '').startsWith('DiscountAutomatic')
  const base = { id: node?.id || null, title: String(d.title || '').trim(), summary: clean(d.summary), status: d.status || null, startsAt: d.startsAt || null, endsAt: d.endsAt || null }
  if (automatic) return { ...base, kind: 'automatic' }
  const batch = KLAVIYO.exec(base.title)
  const count = d.codesCount?.count ?? 1
  if (batch || count > 1) return { ...base, kind: 'email', family: (batch ? batch[1] : base.title).trim().toUpperCase() }
  const code = d.codes?.nodes?.[0]?.code || base.title
  const forProducts = d.customerGets?.items?.__typename === 'DiscountProducts'
  if (d.usageLimit == null && !forProducts) return { ...base, kind: 'code', code }
  return { ...base, kind: 'group', code }
}

/**
 * Klaviyo's batches as one line per kind: the newest batch's terms and how
 * long each emailed code lasts. Pure.
 */
export function emailFamilies(items) {
  const by = new Map()
  for (const it of items.filter(i => i.kind === 'email')) {
    const had = by.get(it.family)
    if (!had || String(it.startsAt) > String(had.startsAt)) by.set(it.family, it)
  }
  return [...by.values()].map(it => {
    const days = it.startsAt && it.endsAt ? Math.round((new Date(it.endsAt) - new Date(it.startsAt)) / 86400000) : null
    return { family: it.family, summary: it.summary, lastsDays: days }
  }).sort((a, b) => a.family.localeCompare(b.family))
}

/** An admin's site-only offer, cleaned. Pure. */
export function cleanSiteOffer(o) {
  const title = String(o?.title || '').replace(/\s*[—–]\s*/g, ', ').trim().slice(0, 120)
  const detail = String(o?.detail || '').replace(/\s*[—–]\s*/g, ', ').trim().slice(0, 400)
  const day = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim()) ? String(v).trim() : null)
  return { title, detail, startsOn: day(o?.startsOn), endsOn: day(o?.endsOn) }
}

/** Where a site offer stands on `now`, read in Eastern time: 'live', 'upcoming' or 'ended'. Pure. */
export function siteOfferState(o, now = Date.now()) {
  const today = new Date(now).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
  if (o.startsOn && today < o.startsOn) return 'upcoming'
  if (o.endsOn && today > o.endsOn) return 'ended'
  return 'live'
}

export async function getSiteOffers() {
  const row = await prisma.systemConfig.findUnique({ where: { key: SITE_KEY } }).catch(() => null)
  try {
    const v = JSON.parse(row?.value || '[]')
    return (Array.isArray(v) ? v : []).map(cleanSiteOffer).filter(o => o.title)
  } catch { return [] }
}

export async function saveSiteOffers(list) {
  if (!Array.isArray(list)) throw new UserError('Send the list of offers.')
  const offers = list.map(cleanSiteOffer).filter(o => o.title)
  if (offers.length > 20) throw new UserError('Keep it to 20 site offers.')
  for (const o of offers) {
    if (o.startsOn && o.endsOn && o.endsOn < o.startsOn) throw new UserError(`"${o.title}" ends before it starts.`)
  }
  const value = JSON.stringify(offers)
  await prisma.systemConfig.upsert({ where: { key: SITE_KEY }, update: { value }, create: { key: SITE_KEY, value } })
  cache = null
  return getSiteOffers()
}

async function allDiscounts(q, maxPages) {
  const out = []
  let after = null
  for (let page = 0; page < maxPages; page++) {
    const data = await shopifyGraphQL(QUERY, { q, after })
    const conn = data?.discountNodes
    out.push(...(conn?.nodes || []))
    if (!conn?.pageInfo?.hasNextPage) break
    after = conn.pageInfo.endCursor
  }
  return out
}

let cache = null

/**
 * Everything the Offers tab shows. Shopify read at most every 5 minutes;
 * when Shopify cannot be reached the site offers still show, with
 * shopifyError saying so. Never throws for Shopify.
 */
export async function liveOffers({ now = Date.now(), fresh = false } = {}) {
  if (!fresh && cache && now - cache.at < CACHE_MS) return cache.value
  const site = await getSiteOffers()
  let shopify = { automatic: [], codes: [], upcoming: [], email: [], ended: [] }
  let shopifyError = null
  try {
    const since = new Date(now - ENDED_DAYS * 86400000).toISOString().slice(0, 10)
    const [active, scheduled, expired] = await Promise.all([
      allDiscounts('status:active', 5),
      allDiscounts('status:scheduled', 1),
      allDiscounts(`status:expired ends_at:>${since}`, 3),
    ])
    const a = active.map(classifyDiscount)
    const listed = x => x.kind === 'automatic' || x.kind === 'code'
    shopify = {
      automatic: a.filter(x => x.kind === 'automatic'),
      codes: a.filter(x => x.kind === 'code'),
      upcoming: scheduled.map(classifyDiscount).filter(listed),
      email: emailFamilies(a),
      ended: expired.map(classifyDiscount).filter(listed).sort((x, y) => String(y.endsAt).localeCompare(String(x.endsAt))),
    }
  } catch (err) {
    console.warn(`[support.offers] Shopify: ${err.message}`)
    shopifyError = /switched off|not connected|disabled/i.test(err.message) ? 'Shopify is switched off here, so only the site offers show.' : 'Shopify did not answer, so only the site offers show. Try again in a minute.'
  }
  const value = {
    ...shopify,
    site: site.map(o => ({ ...o, state: siteOfferState(o, now) })),
    checkedAt: new Date(now).toISOString(),
    shopifyError,
  }
  if (!shopifyError) cache = { at: now, value }
  return value
}

const day = iso => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })
const dayOf = ymd => day(`${ymd}T12:00:00Z`)

/** The offers as plain lines for Ask and the drafts: what a customer can get today. Pure. */
export function offersText(o) {
  if (!o) return ''
  const lines = []
  for (const x of o.automatic || []) lines.push(`- ${x.title}: ${x.summary || 'automatic discount'}. Applied at checkout, no code.${x.endsAt ? ` Ends ${day(x.endsAt)}.` : ' No end date set.'}`)
  for (const x of o.codes || []) lines.push(`- Code ${x.code}: ${x.summary || x.title}.${x.endsAt ? ` Ends ${day(x.endsAt)}.` : ''}`)
  for (const x of (o.site || []).filter(s => s.state === 'live')) lines.push(`- ${x.title}${x.detail ? `: ${x.detail}` : ''}.${x.endsOn ? ` Ends ${dayOf(x.endsOn)}.` : ''}`)
  const ended = [
    ...(o.ended || []).map(x => `- ${x.kind === 'code' ? `Code ${x.code}` : x.title}: ${x.summary || x.title}. Ended ${day(x.endsAt)}.`),
    ...(o.site || []).filter(s => s.state === 'ended').map(x => `- ${x.title}${x.detail ? `: ${x.detail}` : ''}. Ended ${dayOf(x.endsOn)}.`),
  ]
  if (!lines.length && !ended.length) return ''
  return [
    lines.length ? `ON THE SITE NOW:\n${lines.join('\n')}` : 'ON THE SITE NOW: no sale or public code.',
    ended.length ? `ENDED IN THE LAST ${ENDED_DAYS} DAYS:\n${ended.join('\n')}` : '',
  ].filter(Boolean).join('\n\n')
}

/** For Ask and the drafts: the offers as text, or '' when they cannot be read. Never throws. */
export async function offersForPrompt() {
  try { return offersText(await liveOffers()) } catch (err) { console.warn(`[support.offers] ${err.message}`); return '' }
}
