/**
 * Artelo's hold names, in our words. Used by the Slack alert
 * (orders/arteloMismatch.js) and the Action queue (pipeline.js).
 */
export function arteloHoldText(hold) {
  const h = String(hold || '')
  // "Customer Unpaid": Artelo waits until the Shopify order reads paid. A
  // shop order is paid at checkout, so this is an open invoice: an at-cost
  // sample, an order edit, a balance (5859, an at-cost sample invoice unpaid
  // since Oct 2026, read here as our card failing until Matt checked Shopify).
  if (/unpaid/i.test(h)) return {
    label: 'Artelo: waiting on payment',
    why: 'Artelo holds it until the Shopify order is paid (an invoice still open: an at-cost sample, an edit or a balance)',
    fix: 'Artelo holds this until the Shopify order is paid. Open it in Shopify: an open invoice prints once it is paid, so resend it or cancel the order. If Shopify shows it paid in full, check the payment method in Artelo\'s billing settings.',
  }
  if (/address/i.test(h)) return {
    label: 'Artelo: address review',
    why: 'Artelo could not verify the shipping address',
    fix: 'Artelo could not verify the shipping address and will not print until it is reviewed. Open the order in Artelo, fix or confirm the address, then send it to production.',
  }
  return { label: `Artelo: ${h}`, why: `Artelo has it as "${h}"`, fix: `Artelo is holding this order (${h}). Sort it out in Artelo; nothing prints until then.` }
}
