import '../../services/mcp/testOffline.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifyDiscount, emailFamilies, cleanSiteOffer, siteOfferState, offersText } from './offers.js'

// Shapes as Shopify returned them on 2026-12-04.
const bogo = { id: 'a1', discount: { __typename: 'DiscountAutomaticBxgy', title: 'COLLECTION-25', status: 'ACTIVE', startsAt: '2026-12-01T05:00:00Z', endsAt: null, summary: 'Buy 1 item, get 1 item at 25% off' } }
const race = { id: 'c1', discount: { __typename: 'DiscountCodeBasic', title: 'MISSISSIPPI', status: 'ACTIVE', startsAt: '2026-11-20T23:00:00Z', endsAt: '2026-12-07T07:59:00Z', summary: '15% off Mississippi Gulf Coast Marathon Personalized Race Print (9 variants) • One use per customer', usageLimit: null, codesCount: { count: 1 }, codes: { nodes: [{ code: 'MISSISSIPPI' }] }, customerGets: { items: { __typename: 'DiscountProducts' } } } }
const partner = { id: 'c2', discount: { __typename: 'DiscountCodeBasic', title: 'GOTR-15', summary: '15% off entire order', usageLimit: 100, codesCount: { count: 1 }, codes: { nodes: [{ code: 'GOTR-15' }] }, customerGets: { items: { __typename: 'AllDiscountItems' } } } }
const storeWide = { id: 'c5', discount: { __typename: 'DiscountCodeBasic', title: 'COLLECTION20', summary: '20% off 2 collections • One use per customer', usageLimit: null, codesCount: { count: 1 }, codes: { nodes: [{ code: 'COLLECTION20' }] }, customerGets: { items: { __typename: 'DiscountCollections' } } } }
const personal = { id: 'c3', discount: { __typename: 'DiscountCodeBasic', title: 'SHARON-20', summary: '20% off entire order • One use per customer', usageLimit: 1, codesCount: { count: 1 }, codes: { nodes: [{ code: 'SHARON-20' }] } } }
const gift = { id: 'c4', discount: { __typename: 'DiscountCodeBasic', title: 'TRISHA', summary: '100% off entire order', usageLimit: 5, codesCount: { count: 1 }, codes: { nodes: [{ code: 'TRISHA' }] } } }
const welcome = (start, end, id) => ({ id, discount: { __typename: 'DiscountCodeBasic', title: `WELCOME (${start.slice(0, 10)} 02:20)`, startsAt: start, endsAt: end, summary: '10% off entire order • One use per customer', usageLimit: 1, codesCount: { count: 600 } } })

test('an automatic discount is an offer everyone gets at checkout', () => {
  const x = classifyDiscount(bogo)
  assert.equal(x.kind, 'automatic')
  assert.equal(x.summary, 'Buy 1 item, get 1 item at 25% off')
})

test('only a store-wide code, no use limit and not tied to products, is listed', () => {
  assert.deepEqual([classifyDiscount(storeWide).kind, classifyDiscount(storeWide).code], ['code', 'COLLECTION20'])
  assert.equal(classifyDiscount(storeWide).summary, '20% off 2 collections · One use per customer')
})

test("a race's, partner's, gift or personal code is made for one group and never listed", () => {
  for (const d of [race, partner, personal, gift]) assert.equal(classifyDiscount(d).kind, 'group', d.discount.title)
})

test("Klaviyo's batches are one line per kind, with how long a code lasts", () => {
  const items = [welcome('2026-12-03T02:16:16Z', '2026-12-11T02:16:16Z', 'w1'), welcome('2026-12-04T02:20:24Z', '2026-12-12T02:20:24Z', 'w2')].map(classifyDiscount)
  assert.ok(items.every(i => i.kind === 'email' && i.family === 'WELCOME'))
  assert.deepEqual(emailFamilies(items), [{ family: 'WELCOME', summary: '10% off entire order · One use per customer', lastsDays: 8 }])
})

test('a site offer is live between its days, in Eastern time', () => {
  const bf = cleanSiteOffer({ title: 'Black Friday — 2 free prints', detail: 'Orders of $150+', startsOn: '2026-11-26', endsOn: '2026-11-30', junk: 1 })
  assert.deepEqual(bf, { title: 'Black Friday, 2 free prints', detail: 'Orders of $150+', startsOn: '2026-11-26', endsOn: '2026-11-30' })
  assert.equal(siteOfferState(bf, Date.parse('2026-11-25T12:00:00Z')), 'upcoming')
  assert.equal(siteOfferState(bf, Date.parse('2026-12-01T03:00:00Z')), 'live') // 10pm Nov 30 in New York
  assert.equal(siteOfferState(bf, Date.parse('2026-12-01T06:00:00Z')), 'ended')
  assert.equal(siteOfferState(cleanSiteOffer({ title: 'Free US shipping over $100' })), 'live')
  assert.equal(cleanSiteOffer({ title: 'x', startsOn: 'Dec 1' }).startsOn, null)
})

test('Ask reads the live offers, and what ended, in plain lines', () => {
  const text = offersText({
    automatic: [classifyDiscount(bogo)], codes: [classifyDiscount(storeWide)], email: [],
    site: [{ title: 'Free US shipping', detail: 'Orders of $100 or more', state: 'live' }, { title: 'Black Friday gift', detail: '2 free prints over $150', endsOn: '2026-11-30', state: 'ended' }],
    ended: [],
  })
  assert.match(text, /^ON THE SITE NOW:\n- COLLECTION-25: Buy 1 item, get 1 item at 25% off\. Applied at checkout, no code\. No end date set\./)
  assert.match(text, /- Code COLLECTION20: 20% off 2 collections/)
  assert.match(text, /- Free US shipping: Orders of \$100 or more\./)
  assert.match(text, /ENDED IN THE LAST 14 DAYS:\n- Black Friday gift: 2 free prints over \$150\. Ended Nov 30\./)
  assert.equal(offersText({ automatic: [], codes: [], site: [], ended: [] }), '')
})
