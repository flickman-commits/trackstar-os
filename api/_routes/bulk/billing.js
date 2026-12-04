/**
 * /api/bulk/billing - a bulk order's organization, terms and Shopify invoice
 * (server/domain/bulk/billing.js). Everything lives on the bulk order itself.
 *
 *   GET ?options=1          events, sizes, frames, print kinds
 *   GET ?past=1             earlier orders' details, to start a new one from
 *   GET ?catalog=1          the store's prints for the race picker
 *   GET ?designs=1          open partner design orders, for a race we have no design for yet
 *   GET ?id=                the order's terms and invoice
 *   GET ?id=&quote=1        the invoice as it would read: Shopify price, discount, total (admin)
 *   POST { action, ... }
 *     create        { partnerType, partnerName, contact..., billingAddress, printKind, newDesign?, partnerOrderId?, discount..., shipping, shipToAddress?, productSize, frameType, lines: [{ raceName, raceYear, quantity, eventNote? } | { tbd: true, quantity }], fulfillmentDate? }
 *     update        { id, ...terms }
 *     template-upload / template-saved { id, fileName | path }   a co-branded order's production file
 *   GET ?id&template=1   a short-lived link that downloads that file
 *     invoice       { id }               bulk.invoice: build or rebuild the Shopify draft order
 *     send-invoice  { id, message? }     bulk.invoice: Shopify emails it to the contact
 */
import { setCors, requireAdmin } from '../../_lib/auth.js'
import { seesMoney, withoutBulkMoney } from '../../_lib/money.js'
import { requireCapability, seesBulkMoney, recordAudit } from '../../_lib/users.js'
import { openRacePartnerOrders } from '../../../server/domain/orders/racePartner.js'
import { publicPrintCatalog } from '../../../server/domain/catalog/printCatalog.js'
import { charityTier, COBRANDED_FROM, CUSTOM_FROM, MAX_DISCOUNT_PERCENT } from '../../../server/domain/bulk/charityTiers.js'
import { sendPublicError } from '../../../server/lib/publicError.js'
import { SIZE_OPTIONS } from '../../../server/domain/bulk/bulkOrders.js'
import { EVENT_OPTIONS, PRINT_KINDS, frameOptions, createBulkOrder, updateBulkOrder, loadBilling, quote, buildInvoice, sendInvoice, productionFileUpload, productionFileSaved, productionFileDownload, pastDetails } from '../../../server/domain/bulk/billing.js'

export default async function handler(req, res) {
  if (setCors(req, res, { methods: 'GET, POST, OPTIONS' })) return
  const actor = await requireAdmin(req, res)
  if (!actor) return
  // Prices, the discount and the invoice are for admins and whoever invoices
  // bulk orders (the bulk.invoice capability): anyone else can set up an order
  // but never sees or sets the money. Past the program's top discount is an admin's.
  const admin = seesMoney(actor)
  const money = admin || await seesBulkMoney(actor)
  const shown = o => (money ? o : withoutBulkMoney(o))
  try {
    if (req.method === 'GET') {
      // Start a new order from an earlier one's details (the discount only for admins).
      if (req.query?.past) return res.status(200).json({ past: (await pastDetails()).map(shown) })
      // The store's prints for the race picker: names and pictures, no prices.
      if (req.query?.catalog) return res.status(200).json({ products: await publicPrintCatalog() })
      if (req.query?.designs) return res.status(200).json({ designs: await openRacePartnerOrders() })
      if (req.query?.options) {
        // Frames come from the store, so the form offers what we sell today.
        const frames = await frameOptions()
        return res.status(200).json({ events: EVENT_OPTIONS, sizes: SIZE_OPTIONS, frames: frames.map(f => f.value), frameLabels: Object.fromEntries(frames.map(f => [f.value, f.label])), printKinds: PRINT_KINDS, canInvoice: money, charityTiers: [0, COBRANDED_FROM, CUSTOM_FROM].map(from => ({ from, ...charityTier(from) })), maxDiscountPercent: MAX_DISCOUNT_PERCENT })
      }
      if (req.query?.template) return res.status(200).json(await productionFileDownload(req.query.id, req.query.event, req.query.race))
      if (req.query?.quote) {
        if (!money) return res.status(403).json({ error: 'Prices are for whoever invoices bulk orders.' })
        return res.status(200).json(await quote(req.query.id))
      }
      return res.status(200).json({ order: { ...shown(await loadBilling(req.query?.id)), canInvoice: money } })
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {})
    const input = money ? body : withoutBulkMoney(body)
    switch (body.action) {
      case 'create': {
        const order = await createBulkOrder(input, actor, { admin })
        await recordAudit({ action: 'bulk.create', summary: `Created bulk order ${order.number} for ${order.partnerName} (${order.lines.length > 1 ? `${order.lines.length} races` : `${order.raceName} ${order.raceYear}`}, ${order.quantity} prints)`, detail: { bulkOrderId: order.id }, actor })
        return res.status(200).json({ order: shown(order) })
      }
      case 'update': {
        const order = await updateBulkOrder(body.id, input, { admin })
        await recordAudit({ action: 'bulk.update', summary: `Edited bulk order ${order.number}`, detail: { bulkOrderId: order.id }, actor })
        return res.status(200).json({ order: shown(order) })
      }
      // A co-branded order's production file, for the render worker (render/templates.js).
      case 'template-upload':
        return res.status(200).json(await productionFileUpload(body.id, body.fileName))
      case 'template-saved': {
        const t = await productionFileSaved(body.id, body.path, body.event, body.race)
        await recordAudit({ action: 'bulk.template_upload', summary: `Uploaded the co-branded production file for ${t.edition}`, detail: { key: t.key }, actor })
        return res.status(200).json({ ok: true, key: t.key })
      }
      case 'invoice': {
        const who = await requireCapability(req, res, 'bulk.invoice')
        if (!who) return
        const out = await buildInvoice(body.id, { admin: who.role === 'admin' })
        await recordAudit({ action: 'bulk.invoice', summary: `Built Shopify invoice ${out.draftName} for bulk order ${out.quote.order.number} ($${(out.quote.totalCents / 100).toFixed(2)})`, detail: { bulkOrderId: out.quote.order.id, draft: out.draftName, percentOff: out.quote.percentOff }, actor: who })
        return res.status(200).json({ draftName: out.draftName, invoiceUrl: out.invoiceUrl, totalShopify: out.totalShopify, quote: out.quote, order: await loadBilling(body.id) })
      }
      case 'send-invoice': {
        const who = await requireCapability(req, res, 'bulk.invoice')
        if (!who) return
        const out = await sendInvoice(body.id, { message: body.message })
        await recordAudit({ action: 'bulk.invoice_send', summary: `Sent the bulk order invoice to ${out.sentTo}`, detail: { bulkOrderId: body.id }, actor: who })
        return res.status(200).json({ ...out, order: await loadBilling(body.id) })
      }
      default:
        return res.status(400).json({ error: 'Unknown action' })
    }
  } catch (error) {
    return sendPublicError(res, error)
  }
}
