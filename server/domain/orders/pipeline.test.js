import { test } from 'node:test'
import assert from 'node:assert/strict'
import { raceRun, pipelineFor } from './pipeline.js'

test('a race counts as run unless it is clearly ahead', () => {
  const now = new Date('2026-11-12T12:00:00Z')
  // No date: only a later year waits.
  assert.equal(raceRun(null, 2026, now), true)
  assert.equal(raceRun(null, 2025, now), true)
  assert.equal(raceRun(null, 2027, now), false)
  // A date ahead in this year waits; behind does not.
  assert.equal(raceRun({ raceDate: new Date('2026-11-22') }, 2026, now), false)
  assert.equal(raceRun({ raceDate: new Date('2026-11-02') }, 2026, now), true)
  // A date that disagrees with an earlier year (a bad date): run.
  assert.equal(raceRun({ raceDate: new Date('2026-12-01') }, 2025, now), true)
})

test('an order marked complete but held in Artelo is in Action, not Done', () => {
  // Matt, 2026-12-03: completed here, held in Artelo for payment, read as Done.
  const p = pipelineFor({ order: { status: 'completed', arteloHold: 'Customer Unpaid' } })
  assert.equal(p.stage, 'action')
  assert.equal(p.reason, 'Artelo: waiting on payment')
  assert.equal(pipelineFor({ order: { status: 'completed', arteloHold: null } }).stage, 'done')
})
