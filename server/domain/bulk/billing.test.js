/** Shopify charges sales tax from the address on the draft, so the invoice needs a full one. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { taxAddressGap, provinceCode, draftInput, discountOverLimit } from './billing.js'
import { charityTier } from './charityTiers.js'

const addr = (o = {}) => ({ company: 'Club', name: 'Pat', address1: '1 Main St', address2: '', city: 'Duluth', province: 'MN', zip: '55802', country: 'US', phone: '', ...o })

test('prints to each runner: the billing address is the tax address', () => {
  assert.match(taxAddressGap({ shipping: 'runner', billingAddress: null }), /billing address/)
  assert.match(taxAddressGap({ shipping: 'runner', billingAddress: addr({ province: '' }) }), /state/)
  assert.equal(taxAddressGap({ shipping: 'runner', billingAddress: addr() }), null)
})

test('prints to the organization: the ship-to address is the tax address', () => {
  assert.match(taxAddressGap({ shipping: 'organization', billingAddress: addr(), shipToAddress: addr({ zip: '' }) }), /ship-to address/)
  assert.equal(taxAddressGap({ shipping: 'organization', billingAddress: null, shipToAddress: addr() }), null)
})

test('a state typed out becomes its code', () => {
  assert.equal(provinceCode(addr({ province: 'Minnesota' })), 'MN')
  assert.equal(provinceCode(addr({ province: 'new york' })), 'NY')
  assert.equal(provinceCode(addr({ province: 'ON', country: 'CA' })), 'ON')
  assert.equal(taxAddressGap({ shipping: 'runner', billingAddress: addr({ province: 'Minnesota' }) }), null)
})

test('the draft carries the address with the state code', () => {
  const order = { number: 'BULK-0009', partnerName: 'Club', contactName: 'Pat', shipping: 'runner', billingAddress: addr({ province: 'Minnesota' }), printKind: 'standard' }
  const input = draftInput({ order, lines: [{ variantId: 'gid://x', quantity: 3, raceName: 'R', raceYear: 2026, number: 'BULK-0009' }] })
  assert.equal(input.shippingAddress.provinceCode, 'MN')
  assert.equal(input.billingAddress.zip, '55802')
})

test('an order over several races: a line each, undecided prints named so, a price per print as one discount', () => {
  const order = { number: 'BULK-0009', partnerName: 'Club', contactName: 'Pat', printKind: 'cobranded', shipping: 'runner', billingAddress: addr(), discountKind: 'price', unitPriceCents: 11200 }
  const line = (raceName, quantity) => ({ number: order.number, raceName, raceYear: raceName ? 2027 : null, quantity, productSize: '12x18', frameType: 'Black Premium Oak', variantId: 'gid://v', unitCents: 15000 })
  const lines = [line('Tokyo Marathon', 9), line('London Marathon', 10), { ...line(null, 6), variantId: undefined, customLine: true, productTitle: 'Personalized Race Print, race to be decided' }]
  // 25 prints at $150, each brought down to $112.
  const input = draftInput({ order, lines, discountCents: 25 * 3800 })
  assert.equal(input.lineItems.length, 3)
  assert.deepEqual(input.lineItems.map(l => l.quantity), [9, 10, 6])
  assert.equal(input.lineItems[0].customAttributes[0].value, 'Tokyo Marathon 2027')
  assert.equal(input.lineItems[2].customAttributes[0].value, 'Race to be decided')
  assert.equal(input.lineItems[2].originalUnitPriceWithCurrency.amount, '150.00')
  assert.deepEqual(input.appliedDiscount, { valueType: 'FIXED_AMOUNT', value: 950, title: 'Bulk discount' })
})

test('how far a discount goes without an admin', () => {
  const q = (percentOff, order) => ({ percentOff, order })
  assert.equal(discountOverLimit(q(25, { discountKind: 'percent' })), null)
  assert.match(discountOverLimit(q(26, { discountKind: 'percent' })), /25% is as far/)
  // A price we quoted can land a little past 25%, with the reason written down.
  assert.match(discountOverLimit(q(25.3, { discountKind: 'price', discountNote: null })), /discount note/)
  assert.equal(discountOverLimit(q(25.3, { discountKind: 'price', discountNote: 'Quoted in October' })), null)
  assert.match(discountOverLimit(q(31, { discountKind: 'price', discountNote: 'Quoted in October' })), /30% is as far/)
})

test('a charity tier follows how many prints it buys', () => {
  assert.deepEqual([29, 30, 99, 100].map(n => charityTier(n).tier), [3, 2, 2, 1])
  assert.equal(charityTier(15).cobranded, false)
  assert.equal(charityTier(15).invoiceDays, 3)
  assert.equal(charityTier(45).discountPercent, 20)
  assert.equal(charityTier(100).discountPercent, 25)
})
