import { test } from 'node:test'
import assert from 'node:assert/strict'
import { templateFor } from './spec.js'

// Rocky Run has no main design: each distance prints from its own file (configs/rockyRun.js everyEventOwnFile).
const order = { shopifyOrderData: { line_items: [{ title: 'Rocky Run' }] }, lineItemIndex: 0 }

test('every Rocky Run distance has its own file, the 13.1 challenge as the Half Marathon', () => {
  assert.equal(templateFor(order, 'Rocky Run', 'Half Marathon'), 'Rocky Run / Half Marathon')
  assert.equal(templateFor(order, 'Rocky Run', '10 Mile'), 'Rocky Run / 10 Miler')
  assert.equal(templateFor(order, 'Rocky Run', '5K'), 'Rocky Run / 5K')
})

test('a race with a main event still prints it from the race file', () => {
  assert.equal(templateFor(order, 'Philadelphia Marathon', 'Marathon'), 'Philadelphia Marathon')
  assert.equal(templateFor(order, 'Philadelphia Marathon', 'Half Marathon'), 'Philadelphia Marathon / Half Marathon')
})
