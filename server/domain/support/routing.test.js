import test from 'node:test'
import assert from 'node:assert/strict'
import { handOffTarget } from './routing.js'

const rules = {
  email: { mode: 'person', people: [{ userId: 'carolina', weight: 1 }] },
  instagram: { mode: 'split', people: [{ userId: 'matt', weight: 1 }, { userId: 'eli', weight: 1 }] },
}
const peopleBy = { email: rules.email.people, instagram: rules.instagram.people }

test('an email conversation from someone who left goes to the email rule', () => {
  assert.equal(handOffTarget({ channel: 'email', filtered: false, lastInboundAt: new Date() }, rules, peopleBy), 'carolina')
})

test('a split hands it to whoever is furthest below their share', () => {
  const t = { channel: 'instagram', filtered: false, lastInboundAt: new Date() }
  assert.equal(handOffTarget(t, rules, peopleBy, { matt: 5, eli: 2 }), 'eli')
})

test('filtered mail and automation-only Instagram threads go to nobody', () => {
  assert.equal(handOffTarget({ channel: 'email', filtered: true, lastInboundAt: new Date() }, rules, peopleBy), null)
  assert.equal(handOffTarget({ channel: 'instagram', filtered: false, lastInboundAt: null }, rules, peopleBy), null)
})

test('a channel with no rule, or nobody left on it, goes to nobody', () => {
  const t = { channel: 'email', filtered: false, lastInboundAt: new Date() }
  assert.equal(handOffTarget(t, { ...rules, email: { mode: 'none', people: [] } }, { ...peopleBy, email: [] }), null)
  assert.equal(handOffTarget(t, rules, { ...peopleBy, email: [] }), null)
})
