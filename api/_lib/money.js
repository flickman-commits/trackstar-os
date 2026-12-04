/**
 * Money is for admins: prices, totals, costs, discounts, margins and
 * commission never reach another role, in the UI or in an API response.
 * A system caller (an internal job, or an API key with no person) counts as an admin here.
 */
export function seesMoney(actor) {
  return actor?.role === 'admin' || actor?.isSystem === true
}

/**
 * An order row without the raw Shopify, Etsy and Artelo payloads, which carry
 * line prices, totals, tax, discounts and Artelo's production cost. The app
 * reads none of them from a response.
 */
export function withoutRawOrderData(order) {
  if (!order) return order
  const { shopifyOrderData: _s, etsyOrderData: _e, arteloOrderData: _a, ...rest } = order
  return rest
}

/**
 * A bulk order's discount and invoice: admins, and whoever invoices bulk
 * orders (the bulk.invoice capability, api/_lib/users.js seesBulkMoney).
 */
const BULK_MONEY = ['unitPriceCents', 'unitPriceDollars', 'discountKind', 'discountPercent', 'discountCents', 'discountDollars', 'discountNote', 'currency', 'invoiceUrl', 'stripeInvoiceUrl', 'shopifyDraftId', 'shopifyDraftName', 'adminUrl']
export function withoutBulkMoney(order) {
  if (!order) return order
  const out = { ...order }
  for (const k of BULK_MONEY) delete out[k]
  return out
}
