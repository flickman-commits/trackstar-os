import test from 'node:test'
import assert from 'node:assert/strict'
import { parseFee, feeOnLines, timelineFrom, feeAt, designFeeFor } from './designFee.js'

const batches = [
  { createdAt: '2026-10-19T02:35:00Z', undoneAt: null, filters: { kind: 'custom_fee', feeBefore: 125, feeAfter: 200, feeSaved: true } },
  { createdAt: '2026-10-20T19:16:00Z', undoneAt: null, filters: { kind: 'custom_fee', feeBefore: 200, feeAfter: 125, feeSaved: true } },
  { createdAt: '2026-10-29T14:55:00Z', undoneAt: null, filters: { kind: 'custom_fee', feeBefore: 125, feeAfter: 150, feeSaved: true } },
  { createdAt: '2026-11-16T15:15:00Z', undoneAt: null, filters: { kind: 'custom_fee', feeBefore: 150, feeAfter: 200, feeSaved: true } },
  { createdAt: '2026-11-01T00:00:00Z', undoneAt: null, filters: { kind: 'custom_fee', feeBefore: 150, feeAfter: 999, feeSaved: false } },
]

test('parseFee reads what the wizard writes', () => {
  assert.equal(parseFee('$200'), 200)
  assert.equal(parseFee('1,250.00'), 1250)
  assert.equal(parseFee(''), null)
  assert.equal(parseFee('free'), null)
})

test('the fee written on the order wins, in REST or GraphQL shape', () => {
  assert.equal(feeOnLines([{ properties: [{ name: 'Race Name', value: 'X' }, { name: '_Design fee', value: '$175' }] }]), 175)
  assert.equal(feeOnLines([{ customAttributes: [{ key: '_Design fee', value: '$150' }] }]), 150)
  assert.equal(feeOnLines([{ properties: [] }]), null)
  const tl = timelineFrom(batches)
  assert.deepEqual(designFeeFor({ lineItems: [{ properties: [{ name: '_Design fee', value: '$175' }] }], orderedAt: '2026-11-20' }, tl), { dollars: 175, from: 'order' })
})

test('an older order reads the fee in force that day', () => {
  const tl = timelineFrom(batches)
  assert.equal(feeAt(tl, '2026-09-01'), 125)            // before any change: the default
  assert.equal(feeAt(tl, '2026-10-19T12:00:00Z'), 200)
  assert.equal(feeAt(tl, '2026-10-25'), 125)
  assert.equal(feeAt(tl, '2026-11-05'), 150)             // the unsaved 999 never counted
  assert.equal(feeAt(tl, '2026-11-30'), 200)
  assert.deepEqual(designFeeFor({ lineItems: [], orderedAt: '2026-11-05' }, tl), { dollars: 150, from: 'history' })
})

test('an undone change puts the old fee back from the undo on', () => {
  const tl = timelineFrom([{ createdAt: '2026-11-01T00:00:00Z', undoneAt: '2026-11-03T00:00:00Z', filters: { kind: 'custom_fee', feeBefore: 125, feeAfter: 300, feeSaved: true } }])
  assert.equal(feeAt(tl, '2026-11-02'), 300)
  assert.equal(feeAt(tl, '2026-11-04'), 125)
})
