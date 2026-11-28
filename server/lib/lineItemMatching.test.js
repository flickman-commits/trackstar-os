import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildShopifyMatchMap, carryEditedProperties, isFreeLineItem, isRemovedLineItem } from './lineItemMatching.js'
import { reconcileEditedOrder } from '../processOrders.js'

// Order #4084: an 8x10 unframed print was swapped for 8x10 Black Oak after
// purchase. Shopify keeps the removed line at current_quantity 0 with the
// customer's answers; the added line is bare.
const PRODUCT = 10155040145691
const props = [
  { name: 'Runner Name (First & Last)', value: 'Arya Davachi' },
  { name: 'Race Year', value: '2026' },
  { name: '_lookup_verified', value: 'true' },
]
const lines = [
  { id: 1001, product_id: PRODUCT, title: 'St. George Marathon Personalized Race Print', variant_title: '8x10 / Unframed', sku: 'sgm-s1p-8x10-unf-am', current_quantity: 0, properties: props },
  { id: 1002, product_id: 1, title: 'Photo Add-On', variant_title: null, sku: null, current_quantity: 1, properties: [{ name: '_addon_for', value: 'x' }] },
  { id: 1003, product_id: PRODUCT, title: 'St. George Marathon Personalized Race Print', variant_title: '8x10 / Black Oak', sku: 'sgm-s1p-8x10-bl-pok-am', current_quantity: 1, properties: [] },
]
const before = [
  { orderItemId: '1001', product: { size: 'x8x10', frameColor: 'Unframed' } },
  { orderItemId: '1002', product: null },
]
const after = [
  { orderItemId: '1002', product: null },
  { orderItemId: '1003', product: { size: 'x8x10', frameColor: 'BlackPremiumOak' } },
]

test('a removed line is never matched; the Artelo id pairs exactly', () => {
  assert.equal(isRemovedLineItem(lines[0]), true)
  assert.deepEqual(buildShopifyMatchMap(after, lines), [-1, 2])
})

test('the added line takes the removed line\'s personalization', () => {
  const out = carryEditedProperties(lines)
  assert.equal(out[2].properties.find(p => p.name === 'Runner Name (First & Last)').value, 'Arya Davachi')
  assert.equal(out[2].properties.find(p => p.name === '_carried_from').value, '1001')
  assert.equal(out[0], lines[0])
  assert.equal(out[1], lines[1])
})

test('a free bonus print never takes the runner\'s personalization', () => {
  // Black Friday: a $0.00 bonus print sits bare in the cart. An edit that
  // swaps the paid print must carry to the new paid line, not the gift.
  const gift = { id: 1004, product_id: 999, title: 'Bonus Print', variant_title: '8x10 / Unframed', price: '0.00', current_quantity: 1, properties: [] }
  const withGift = [lines[0], gift, { ...lines[2], price: '150.00' }]
  const out = carryEditedProperties(withGift)
  assert.equal(out[1], gift)
  assert.equal(out[2].properties.find(p => p.name === '_carried_from').value, '1001')
  // Gift before the paid line, or the gift alone: still never the gift.
  assert.equal(carryEditedProperties([lines[0], gift])[1], gift)
  assert.equal(isFreeLineItem(gift), true)
  assert.equal(isFreeLineItem({ price: '150.00' }), false)
  assert.equal(isFreeLineItem({}), false)
})

test('an unedited order is left as it is', () => {
  const plain = [{ ...lines[0], current_quantity: 1 }, lines[1]]
  assert.equal(carryEditedProperties(plain), plain)
  assert.deepEqual(buildShopifyMatchMap(before, plain), [0, -1])
})

function fakePrisma(rows) {
  const comments = []
  return {
    comments,
    rows,
    order: {
      findMany: async () => rows,
      update: async ({ where, data }) => Object.assign(rows.find(r => r.id === where.id), data),
    },
    orderComment: { create: async ({ data }) => { comments.push(data); return data } },
  }
}

test('the old row moves onto the new item and keeps its work', async () => {
  const db = fakePrisma([{ id: 'r0', lineItemIndex: 0, status: 'ready', runnerName: 'Arya Davachi', productSize: '8x10', frameType: 'Unframed', arteloOrderData: { orderItems: before } }])
  const out = await reconcileEditedOrder(db, { orderId: '4084', orderItems: after }, { shopifyOrderData: { line_items: lines } })
  assert.deepEqual(out, { moved: 1, flagged: 0, reordered: 0 })
  const r = db.rows[0]
  assert.equal(r.lineItemIndex, 1)
  assert.equal(r.orderNumber, '4084-1')
  assert.equal(r.frameType, 'BlackPremiumOak')
  assert.equal(r.runnerName, 'Arya Davachi')
  assert.equal(r.status, 'ready')
  assert.match(db.comments[0].text, /8x10 \/ Unframed became 8x10 \/ Black Oak/)
})

test('an edited row never moves onto a free bonus print', async () => {
  // The print was swapped for another product and the gift comes first among
  // the open items: the row goes to the paid print, not the $0.00 gift.
  const giftLine = { id: 1005, product_id: 999, title: 'Bonus Print', variant_title: '8x10 / Unframed', price: '0.00', current_quantity: 1, properties: [] }
  const otherPrint = { ...lines[2], product_id: 777, price: '150.00' }
  const items = [{ orderItemId: '1005', product: { size: 'x8x10', frameColor: 'Unframed' } }, after[1]]
  const db = fakePrisma([{ id: 'r0', lineItemIndex: 0, status: 'ready', productSize: '8x10', frameType: 'Unframed', arteloOrderData: { orderItems: before } }])
  const out = await reconcileEditedOrder(db, { orderId: '4084', orderItems: items }, { shopifyOrderData: { line_items: [lines[0], giftLine, otherPrint] } })
  assert.deepEqual(out, { moved: 1, flagged: 0, reordered: 0 })
  assert.equal(db.rows[0].lineItemIndex, 1)
})

test('a print removed with nothing in its place is flagged, not deleted', async () => {
  const db = fakePrisma([{ id: 'r0', lineItemIndex: 0, status: 'pending', productSize: '8x10', frameType: 'Unframed', arteloOrderData: { orderItems: before } }])
  const out = await reconcileEditedOrder(db, { orderId: '4084', orderItems: [after[0]] }, { shopifyOrderData: { line_items: lines.slice(0, 2) } })
  assert.deepEqual(out, { moved: 0, flagged: 1, reordered: 0 })
  assert.equal(db.rows[0].status, 'flagged')
})

test('a replacement that already has its own row is not flagged as removed', async () => {
  const db = fakePrisma([
    { id: 'r0', lineItemIndex: 0, status: 'ready', productSize: '8x10', frameType: 'Unframed', arteloOrderData: { orderItems: before } },
    { id: 'r1', lineItemIndex: 1, status: 'missing_year', runnerName: 'Unknown Runner', arteloOrderData: { orderItems: after } },
  ])
  const out = await reconcileEditedOrder(db, { orderId: '4084', orderItems: after }, { shopifyOrderData: { line_items: lines } })
  assert.deepEqual(out, { moved: 0, flagged: 0, reordered: 0 })
  assert.equal(db.rows[0].status, 'ready')
})

// Order 11908, as Artelo listed it at import and again after the customer
// changed the ship-to: nothing edited, but Tommy's print (…575899) went from
// position 4 to 3 and a photo add-on took 4.
const P = { size: 'x12x18', frameColor: 'BlackPremiumOak' }
const items11908 = [
  { orderItemId: '444827', product: { size: 'x8x10', frameColor: 'Unframed' } },
  { orderItemId: '477595', product: { size: 'x8x10', frameColor: 'Unframed' } },
  { orderItemId: '510363', product: P }, // Millie
  { orderItemId: '543131', product: null }, // photo add-on
  { orderItemId: '575899', product: P }, // Tommy
  { orderItemId: '608667', product: null }, // photo add-on
]
const shuffled11908 = [items11908[0], items11908[1], items11908[2], items11908[4], items11908[5], items11908[3]]
const lines11908 = items11908.map(i => ({ id: Number(i.orderItemId), current_quantity: 1, product_id: i.product ? 5 : 1 }))

test('a row follows its print when Artelo reorders the items (order 11908)', async () => {
  const db = fakePrisma([
    { id: 'millie', lineItemIndex: 2, status: 'ready', runnerName: 'Millie Guadano', arteloOrderData: { orderItems: items11908 } },
    { id: 'tommy', lineItemIndex: 4, status: 'ready', runnerName: 'Tommy Dalessio', arteloOrderData: { orderItems: items11908 } },
  ])
  const out = await reconcileEditedOrder(db, { orderId: '11908', orderItems: shuffled11908 }, { shopifyOrderData: { line_items: lines11908 } })
  assert.deepEqual(out, { moved: 0, flagged: 0, reordered: 1 })
  const tommy = db.rows.find(r => r.id === 'tommy')
  assert.equal(tommy.lineItemIndex, 3)
  assert.equal(tommy.orderNumber, '11908-3')
  assert.equal(tommy.runnerName, 'Tommy Dalessio')
  assert.equal(db.rows.find(r => r.id === 'millie').lineItemIndex, 2)
  assert.equal(db.comments.length, 0)
  // The next run finds every row in place and moves nothing.
  assert.equal((await reconcileEditedOrder(db, { orderId: '11908', orderItems: shuffled11908 }, { shopifyOrderData: { line_items: lines11908 } })).reordered, 0)
})

test('two rows trading places both move', async () => {
  const swapped = [items11908[4], items11908[1], items11908[2], items11908[3], items11908[0], items11908[5]]
  const db = fakePrisma([
    { id: 'gift', lineItemIndex: 0, status: 'ready', arteloOrderData: { orderItems: items11908 } },
    { id: 'tommy', lineItemIndex: 4, status: 'ready', arteloOrderData: { orderItems: items11908 } },
  ])
  const out = await reconcileEditedOrder(db, { orderId: '11908', orderItems: swapped }, { shopifyOrderData: { line_items: lines11908 } })
  assert.equal(out.reordered, 2)
  assert.equal(db.rows.find(r => r.id === 'tommy').lineItemIndex, 0)
  assert.equal(db.rows.find(r => r.id === 'gift').lineItemIndex, 4)
})

test('a row never moves onto a position another row holds (a duplicate made before the fix)', async () => {
  const db = fakePrisma([
    { id: 'tommy', lineItemIndex: 4, status: 'ready', arteloOrderData: { orderItems: items11908 } },
    { id: 'copy', lineItemIndex: 3, status: 'ready', arteloOrderData: { orderItems: shuffled11908 } },
  ])
  const out = await reconcileEditedOrder(db, { orderId: '11908', orderItems: shuffled11908 }, { shopifyOrderData: { line_items: lines11908 } })
  assert.equal(out.reordered, 0)
  assert.equal(db.rows.find(r => r.id === 'tommy').lineItemIndex, 4)
  assert.equal(db.rows.find(r => r.id === 'copy').lineItemIndex, 3)
})

test('an item listed twice (quantity 2) keeps a row per copy', async () => {
  const twice = [{ orderItemId: '9', product: P }, { orderItemId: '9', product: P }]
  const db = fakePrisma([
    { id: 'a', lineItemIndex: 0, status: 'ready', arteloOrderData: { orderItems: twice } },
    { id: 'b', lineItemIndex: 1, status: 'ready', arteloOrderData: { orderItems: twice } },
  ])
  const moved = [{ orderItemId: '1', product: null }, ...twice]
  const out = await reconcileEditedOrder(db, { orderId: '7', orderItems: moved }, { shopifyOrderData: { line_items: [{ id: 1 }, { id: 9, current_quantity: 2 }] } })
  assert.equal(out.reordered, 1)
  assert.deepEqual(db.rows.map(r => r.lineItemIndex).sort(), [1, 2])
})

test('a photo that is only on the add-on lands on the print it names (order 4053)', async () => {
  const { withAddonPhotos } = await import('./lineItemMatching.js')
  const print = { id: 1, product_id: 5, title: 'Berlin Marathon Personalized Race Print', current_quantity: 1, properties: [{ name: 'Runner Name (First & Last)', value: 'Charles Bunge' }] }
  const addon = { id: 2, product_id: 10329625723163, title: 'Photo Add-On', current_quantity: 1, properties: [{ name: '_photo_path', value: '2026-10-05/x.jpg' }, { name: '_addon_for', value: 'Berlin Marathon Personalized Race Print' }] }
  const out = withAddonPhotos([print, addon])
  assert.equal(out[0].properties.find(p => p.name === '_photo_path').value, '2026-10-05/x.jpg')
  assert.equal(withAddonPhotos([{ ...print, properties: [...print.properties, { name: '_photo_path', value: 'own.jpg' }] }, addon])[0].properties.find(p => p.name === '_photo_path').value, 'own.jpg')
})

test('one photo add-on never lands on a second print of the same race (9878)', async () => {
  const { withAddonPhotos } = await import('./lineItemMatching.js')
  const title = 'Indianapolis Monumental Marathon Personalized Race Print'
  const half = { id: 1, product_id: 5, title, current_quantity: 1, properties: [{ name: 'Runner Name (First & Last)', value: 'Tess Lilly' }] }
  const full = { id: 2, product_id: 5, title, current_quantity: 1, properties: [{ name: 'Runner Name (First & Last)', value: 'Jayden All' }, { name: '_photo_path', value: '2026-11-14/j.jpg' }] }
  const addon = { id: 3, product_id: 10329625723163, title: 'Photo Add-On', current_quantity: 1, properties: [{ name: '_photo_path', value: '2026-11-14/j.jpg' }, { name: '_addon_for', value: title }] }
  const out = withAddonPhotos([half, full, addon])
  assert.equal(out[0].properties.some(p => p.name === '_photo_path'), false)
  assert.equal(out[1].properties.find(p => p.name === '_photo_path').value, '2026-11-14/j.jpg')
  // Only on the add-on, and two prints share its title: the print just before
  // it in the cart is its print, whichever order the two came in.
  const bare = { ...full, properties: full.properties.filter(p => p.name !== '_photo_path') }
  const has = lines => lines.filter(li => li.title === title).map(li => li.properties.some(p => p.name === '_photo_path'))
  assert.deepEqual(has(withAddonPhotos([half, bare, addon])), [false, true])
  assert.deepEqual(has(withAddonPhotos([bare, addon, half])), [true, false])
  // Two photos, each after its own print: each lands on its own.
  const addon2 = { ...addon, id: 4, properties: [{ name: '_photo_path', value: '2026-11-14/t.jpg' }, { name: '_addon_for', value: title }] }
  const both = withAddonPhotos([half, addon2, bare, addon])
  assert.equal(both[0].properties.find(p => p.name === '_photo_path').value, '2026-11-14/t.jpg')
  assert.equal(both[2].properties.find(p => p.name === '_photo_path').value, '2026-11-14/j.jpg')
})

test('a photo whose add-on was taken out of the cart or edited off comes off the print', async () => {
  const { normalizeShopifyLines } = await import('./lineItemMatching.js')
  const print = (id, path) => ({ id, product_id: 5, title: 'Boston Marathon Personalized Race Print', current_quantity: 1, properties: [{ name: 'Runner Name (First & Last)', value: 'Jane Doe' }, { name: '_photo_path', value: path }] })
  const addon = (id, path, qty = 1) => ({ id, product_id: 10329625723163, title: 'Photo Add-On', current_quantity: qty, properties: path ? [{ name: '_photo_path', value: path }] : [] })
  const photo = li => li.properties.find(p => p.name === '_photo_path')?.value || null
  // Removed in the cart: no add-on at all.
  const [gone] = normalizeShopifyLines([print(1, 'a.jpg')])
  assert.equal(photo(gone), null)
  assert.equal(gone.properties.find(p => p.name === '_photo_removed').value, 'a.jpg')
  // Paid: the add-on carries the same path, and one add-on covers two prints of one photo (order 4446).
  assert.deepEqual(normalizeShopifyLines([print(1, 'a.jpg'), print(2, 'a.jpg'), addon(3, 'a.jpg')]).slice(0, 2).map(photo), ['a.jpg', 'a.jpg'])
  // Edited off after purchase: the add-on line is at quantity 0.
  assert.equal(photo(normalizeShopifyLines([print(1, 'a.jpg'), addon(2, 'a.jpg', 0)])[0]), null)
  // Two photos, one add-on (order 5160): only the paid one stays.
  assert.deepEqual(normalizeShopifyLines([print(1, 'a.jpg'), print(2, 'b.jpg'), addon(3, 'b.jpg')]).slice(0, 2).map(photo), [null, 'b.jpg'])
  // An add-on with no path, or for a re-uploaded photo, still pays for one.
  assert.equal(photo(normalizeShopifyLines([print(1, 'a.jpg'), addon(2, null)])[0]), 'a.jpg')
  assert.equal(photo(normalizeShopifyLines([print(1, 'a.jpg'), addon(2, 'old.jpg')])[0]), 'a.jpg')
})
