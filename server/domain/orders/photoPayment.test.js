import test from 'node:test'
import assert from 'node:assert/strict'
import { strayPhotoAddons } from './photoPayment.js'

const print = photo => ({ title: 'New York City Personalized Race Print', quantity: 1, properties: [{ name: '_photo_path', value: photo }] })
const addon = (photo, extra = {}) => ({ title: 'Photo Add-On', quantity: 1, price: '20.00', properties: [{ name: '_photo_path', value: photo }, { name: '_addon_for', value: 'New York City Personalized Race Print' }], ...extra })
const bonus = { title: 'Bonus Art: Runner', quantity: 1, price: '0.00', properties: [{ name: '_bf_gift', value: '1' }] }

test('12352: an add-on for a photo no print carries is stray', () => {
  assert.deepEqual(strayPhotoAddons([print('ec79'), addon('ec79'), bonus, addon('9db8')]), [{ photo: '9db8', units: 1, price: '20.00' }])
})

test('once the stray add-on is refunded out of the order, nothing is flagged', () => {
  assert.deepEqual(strayPhotoAddons([print('ec79'), addon('ec79'), addon('9db8', { current_quantity: 0 })]), [])
})

test('one add-on per photo on a print is not stray, two prints with two photos pay twice', () => {
  assert.deepEqual(strayPhotoAddons([print('a'), addon('a')]), [])
  assert.deepEqual(strayPhotoAddons([print('a'), print('b'), addon('a'), addon('b')]), [])
})

test('a second charge for the same photo is stray, on one line or two', () => {
  assert.deepEqual(strayPhotoAddons([print('a'), addon('a', { quantity: 2 })]), [{ photo: 'a', units: 1, price: '20.00' }])
  assert.deepEqual(strayPhotoAddons([print('a'), addon('a'), addon('a')]), [{ photo: 'a', units: 1, price: '20.00' }])
})

test('an add-on with no photo key (added by hand in an order edit) is left alone', () => {
  assert.deepEqual(strayPhotoAddons([print('a'), { title: 'Photo Add-On', quantity: 1, properties: [] }]), [])
})

test('photo after the race pairs on _photo_later', () => {
  const later = { title: 'Print', quantity: 1, properties: [{ name: '_photo_later', value: 'L1' }] }
  const charge = { title: 'Photo Add-On', quantity: 1, properties: [{ name: '_photo_later', value: 'L1' }, { name: '_addon_for', value: 'Print' }] }
  assert.deepEqual(strayPhotoAddons([later, charge]), [])
})
