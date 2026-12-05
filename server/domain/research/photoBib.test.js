import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanBib, sureBibs } from './photoBib.js'

test('a bib is 1 to 6 digits, leading zeros dropped', () => {
  assert.equal(cleanBib('3906'), '3906')
  assert.equal(cleanBib(' 0347 '), '347')
  assert.equal(cleanBib('0'), '0')
  assert.equal(cleanBib('39O6'), null)
  assert.equal(cleanBib('1234567'), null)
  assert.equal(cleanBib('A123'), null)
  assert.equal(cleanBib(null), null)
})

test('only bibs the model is sure of, the main runner first, at most two', () => {
  assert.deepEqual(sureBibs([
    { number: '1200', sure: true, main: false },
    { number: '3906', sure: true, main: true },
    { number: '88', sure: false, main: false },
    { number: '450', sure: true },
  ]), ['3906', '1200'])
  assert.deepEqual(sureBibs([{ number: '3906', sure: false, main: true }]), [])
  assert.deepEqual(sureBibs([{ number: '3906', sure: 'yes', main: true }]), [])
  assert.deepEqual(sureBibs([{ number: '3906', sure: true }, { number: '03906', sure: true }]), ['3906'])
  assert.deepEqual(sureBibs(null), [])
})
