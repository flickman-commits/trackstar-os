/**
 * The charity program's tiers, picked by how many prints the charity buys
 * across all its races. The Trackstar Charity Program Overview in Notion is
 * the source of truth; change it there first, then here.
 *
 *   Tier 3  under 30   our standard print, no logo      20% off
 *   Tier 2  30 to 99   their logo on our race design    20% off
 *   Tier 1  100+       a new design from their brief    25% off
 */
export const COBRANDED_FROM = 30
export const CUSTOM_FROM = 100
/** The most any discount goes without an admin. */
export const MAX_DISCOUNT_PERCENT = 25
/** A price we quoted before the list price moved can land a little past that; it needs a note. */
export const MAX_QUOTED_PERCENT = 30
/** A Tier 3 invoice is good for this long. */
export const TIER3_INVOICE_DAYS = 3

export function charityTier(quantity) {
  const n = Number(quantity) || 0
  if (n >= CUSTOM_FROM) return { tier: 1, name: 'Fully custom design', discountPercent: 25, cobranded: true, cobrandedFrom: COBRANDED_FROM, samples: 2 }
  if (n >= COBRANDED_FROM) return { tier: 2, name: 'Co-branded design', discountPercent: 20, cobranded: true, cobrandedFrom: COBRANDED_FROM, samples: 1 }
  return { tier: 3, name: 'Bulk discount', discountPercent: 20, cobranded: false, cobrandedFrom: COBRANDED_FROM, samples: 1, invoiceDays: TIER3_INVOICE_DAYS }
}
