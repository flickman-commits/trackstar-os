import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildTimeline } from './timeline.js'

test('a custom order reads start to finish, oldest first, with who did what', () => {
  const ev = buildTimeline({
    order: { orderPlacedAt: '2026-10-16T14:00:00Z', createdAt: '2026-10-16T14:05:00Z', designCompletedAt: '2026-11-23T19:00:00Z' },
    audits: [
      { action: 'order.assign', summary: 'Assigned 4947-2 to Dan', createdAt: '2026-10-17T10:00:00Z', user: { firstName: 'Matt' } },
      { action: 'proof.send', detail: { proofs: 3 }, createdAt: '2026-11-07T17:00:00Z', user: { firstName: 'Dan' } },
      { action: 'proof.send', detail: { proofs: 3 }, createdAt: '2026-11-09T17:00:00Z', user: { firstName: 'Dan' } },
      { action: 'proof.send', detail: { proofs: 1 }, createdAt: '2026-11-22T10:06:00Z', user: { firstName: 'Dan' } },
      { action: 'order.final-pdf', createdAt: '2026-11-23T14:14:00Z', user: { firstName: 'Dan' } },
    ],
    proofs: [
      { version: 1, batch: 1, status: 'rejected', createdAt: '2026-11-07T16:00:00Z', updatedAt: '2026-11-10T03:00:00Z' },
      { version: 2, batch: 1, status: 'revision_requested', customerFeedback: 'Darker street', createdAt: '2026-11-07T16:01:00Z', updatedAt: '2026-11-10T03:12:00Z' },
      { version: 4, batch: 2, status: 'approved', customerFeedback: null, createdAt: '2026-11-22T10:00:00Z', updatedAt: '2026-11-22T20:00:00Z' },
    ],
    finals: [{ createdAt: '2026-11-23T14:14:00Z', arteloSentAt: '2026-11-23T19:00:00Z', requester: { firstName: 'Dan' } }],
    tracking: [{ shippedAt: '2026-11-26T12:00:00Z', company: 'USPS', url: 'https://t.example/1', deliveredAt: null }],
  })
  assert.deepEqual(ev.map(e => e.label), [
    'Ordered',
    'Assigned to Dan',
    'Round 1: 2 proofs made',
    'Emailed round 1 to the customer',
    'Emailed the proofs again',
    'Customer asked for changes on v2',
    'Round 2: 1 proof made',
    'Emailed round 2 to the customer',
    'Customer approved v4',
    'Final PDF uploaded',
    'Sent to Artelo production',
    'Shipped, USPS',
  ])
  assert.equal(ev.find(e => e.label.startsWith('Customer asked')).quote, 'Darker street')
  assert.equal(ev.find(e => e.label === 'Final PDF uploaded').by, 'Dan')
  // The final PDF is listed once: the audit log has it, so the render job does not add it again.
  assert.equal(ev.filter(e => e.label === 'Final PDF uploaded').length, 1)
})

test('an order sent by hand, before the audit log, still says when it went', () => {
  const ev = buildTimeline({ order: { createdAt: '2026-01-02T00:00:00Z', designCompletedAt: '2026-01-20T00:00:00Z', designCompletedBy: { firstName: 'Matt' } }, finals: [{ createdAt: '2026-01-19T00:00:00Z', requester: { firstName: 'Dan' } }] })
  assert.deepEqual(ev.map(e => e.label), ['Ordered', 'Final PDF uploaded', 'Marked sent to production'])
})

test('a standard order: each render and its review, Drive, Artelo, then shipping', () => {
  const ev = buildTimeline({
    order: { orderPlacedAt: '2026-11-01T14:00:00Z', createdAt: '2026-11-01T14:05:00Z' },
    renders: [
      { version: 1, status: 'done', createdAt: '2026-11-02T10:00:00Z', finishedAt: '2026-11-02T10:01:00Z', review: 'rejected', reviewNote: 'Name too long', reviewedAt: '2026-11-02T12:00:00Z', reviewer: { firstName: 'Elí' }, requester: null },
      { version: 2, status: 'done', createdAt: '2026-11-02T12:05:00Z', finishedAt: '2026-11-02T12:06:00Z', review: 'approved', reviewedAt: '2026-11-02T13:00:00Z', reviewer: { firstName: 'Elí' }, deliveredAt: '2026-11-02T13:01:00Z', deliveredPath: 'https://drive.example/f', arteloSentAt: '2026-11-02T13:06:00Z' },
    ],
    completions: [{ detail: { via: 'approve' }, createdAt: '2026-11-02T13:00:00Z', user: { firstName: 'Elí' } }],
    tracking: [{ shippedAt: '2026-11-04T12:00:00Z', company: 'USPS', deliveredAt: '2026-11-07T18:00:00Z' }],
  })
  assert.deepEqual(ev.map(e => e.label), [
    'Ordered', 'Render v1 made', 'Rejected v1', 'Render v2 made', 'Approved v2', 'Saved to Drive', 'Sent to Artelo production', 'Shipped, USPS', 'Delivered',
  ])
  assert.equal(ev.find(e => e.label === 'Rejected v1').quote, 'Name too long')
  assert.equal(ev.find(e => e.label === 'Approved v2').by, 'Elí')
  assert.equal(ev.find(e => e.label === 'Saved to Drive').url, 'https://drive.example/f')
})

test('a standard order completed without an approve says how, and a custom order never does', () => {
  const byHand = buildTimeline({
    order: { createdAt: '2026-11-01T14:05:00Z' },
    completions: [{ detail: { via: 'manual' }, createdAt: '2026-11-03T10:00:00Z', user: { firstName: 'Matt' } }],
  })
  assert.deepEqual(byHand.map(e => [e.label, e.by || null, e.kind || null]), [['Ordered', null, null], ['Marked completed', 'Matt', 'sent']])
  const artelo = buildTimeline({ order: { createdAt: '2026-11-01T14:05:00Z' }, completions: [{ detail: { via: 'artelo' }, createdAt: '2026-11-03T10:00:00Z' }] })
  assert.equal(artelo[1].label, 'Fulfilled in Artelo')
  const closed = buildTimeline({ order: { createdAt: '2026-11-01T14:05:00Z' }, completions: [{ detail: { via: 'manual', override: true }, createdAt: '2026-11-03T10:00:00Z' }] })
  assert.equal(closed[1].label, 'Closed by hand')
  const custom = buildTimeline({ order: { createdAt: '2026-11-01T14:05:00Z', designCompletedAt: '2026-11-03T10:00:00Z' }, completions: [{ detail: { via: 'manual' }, createdAt: '2026-11-03T10:00:00Z' }] })
  assert.deepEqual(custom.map(e => e.label), ['Ordered', 'Marked sent to production'])
})
