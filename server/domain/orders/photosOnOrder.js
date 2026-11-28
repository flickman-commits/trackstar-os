/**
 * How many prints on each Shopify order hold a photo that uses a paid
 * Photo Add-On (a free photo does not). paidPhotoMissing compares the
 * order's paid add-ons with this, so a photo added after checkout to one
 * print covers the add-on for the whole order.
 */
import prisma from '../../db.js'

/** @returns {Promise<Map<string, number>>} parentOrderNumber -> prints with a photo */
export async function photosOnOrders(parentOrderNumbers) {
  const parents = [...new Set(parentOrderNumbers.filter(Boolean))]
  if (!parents.length) return new Map()
  const rows = await prisma.order.groupBy({
    by: ['parentOrderNumber'],
    where: { parentOrderNumber: { in: parents }, photoPath: { not: null }, photoFree: false },
    _count: { _all: true },
  })
  return new Map(rows.map(r => [r.parentOrderNumber, r._count._all]))
}
