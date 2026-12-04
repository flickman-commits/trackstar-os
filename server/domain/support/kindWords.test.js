import '../../services/mcp/testOffline.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shortName, suggestQuote, cleanQuote } from './kindWords.js'

test('the strip signs a quote with the first name and last initial', () => {
  assert.equal(shortName('Mary Kay Jones'), 'Mary J.')
  assert.equal(shortName('mary'), 'Mary')
  assert.equal(shortName('JOHN SMITH'), 'John S.')
  assert.equal(shortName('jane@example.com'), '')
  assert.equal(shortName(''), '')
})

test('the box opens with their own words, not the quoted reply under them', () => {
  const body = 'I love it! Thank you so much.\n\nOn Tue, Dec 1, 2026 at 9:00 AM Trackstar <fast@trackstar.art> wrote:\n> Here is your design'
  assert.equal(suggestQuote(body), 'I love it! Thank you so much.')
  assert.equal(suggestQuote('Beautiful.\nSent from my iPhone'), 'Beautiful.')
  const long = `${'The print came out better than I imagined. '.repeat(10)}`
  assert.ok(suggestQuote(long).length <= 300)
  assert.match(suggestQuote(long), /imagined\.$/)
})

test('a quote as typed is one line with no wrapping quote marks', () => {
  assert.equal(cleanQuote('  "I love it!\n So much."  '), 'I love it! So much.')
  assert.equal(cleanQuote('x'.repeat(400)).length, 300)
})
