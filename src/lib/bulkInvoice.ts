/**
 * A bulk order's Shopify invoice from the browser: the quote (prices from
 * Shopify, what we keep), and building and emailing it. The order page's
 * Next card, side panel and Actions share one (src/components/bulk).
 */
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { apiFetch } from '@/lib/api'
import { useArmed } from '@/lib/useArmed'
import type { Billing } from '@/components/bulk/BillingPanels'

const API_BASE = import.meta.env.VITE_API_URL || ''

export type Quote = { percentOff?: number; keep?: { unitCostCents: number; costCents: number; feeCents: number; keepCents: number; marginPercent: number } | null; lines: { key?: string; number: string; raceName: string | null; raceYear: number | null; quantity: number; productSize: string; frameType: string; unitCents?: number; subtotalCents?: number | null; missing?: string; priceNote?: string }[]; subtotalCents: number; discountCents: number; totalCents: number; missing: string[] }

export const money = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export async function billingApi<T>(body: Record<string, unknown>): Promise<T> {
  const res = await apiFetch(`${API_BASE}/api/bulk/billing`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || 'Request failed')
  return data as T
}

/** The order's invoice: its quote, and building and emailing it. Shared by the Next card and the side panel. */
export type InvoiceState = ReturnType<typeof useInvoice>
export function useInvoice(order: Billing | null, onChanged: () => void) {
  // Prices and the invoice: admins, and whoever has "Invoice bulk orders".
  const can = Boolean(order?.canInvoice)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const { arm, isArmed } = useArmed()
  const id = order?.id
  // Asked again whenever what the invoice is made of changes (an edit, a build).
  const shape = order ? JSON.stringify([order.shopifyDraftId, order.lines?.map(l => [l.raceName, l.raceYear, l.quantity]), order.discountKind, order.discountPercent, order.discountCents, order.unitPriceCents, order.billingAddress, order.productSize, order.frameType]) : ''
  useEffect(() => {
    if (!can || !id) return
    apiFetch(`${API_BASE}/api/bulk/billing?id=${encodeURIComponent(id)}&quote=1`).then(r => r.ok ? r.json() : null).then(setQuote).catch(() => setQuote(null))
  }, [id, shape, can])

  const build = async () => {
    if (!order) return
    setBusy('invoice')
    try {
      const out = await billingApi<{ draftName: string; quote: Quote }>({ action: 'invoice', id: order.id })
      setQuote(out.quote)
      toast.success(`Shopify invoice ${out.draftName} is ready`)
      onChanged()
    } catch (err) { toast.error((err as Error).message) } finally { setBusy(null) }
  }
  const send = async () => {
    if (!order) return
    if (!order.contactEmail) { toast.error('Add the contact email first'); return }
    if (!arm('send')) return
    setBusy('send')
    try {
      const out = await billingApi<{ sentTo: string }>({ action: 'send-invoice', id: order.id })
      toast.success(`Invoice sent to ${out.sentTo}`)
      onChanged()
    } catch (err) { toast.error((err as Error).message) } finally { setBusy(null) }
  }
  const copyPayLink = () => { if (order?.invoiceUrl) navigator.clipboard.writeText(order.invoiceUrl).then(() => toast.success('Payment link copied')).catch(() => toast.error('Could not copy')) }
  const discount = !order ? '' : order.discountKind === 'percent' ? `${order.discountPercent}% off` : order.discountKind === 'amount' ? `${money(order.discountCents || 0)} off` : order.discountKind === 'price' ? `${money(order.unitPriceCents || 0)} a print${quote?.percentOff ? ` (${quote.percentOff}% off)` : ''}` : 'No discount'
  return { can, quote, busy, build, send, sendArmed: isArmed('send'), copyPayLink, discount, total: quote ? money(quote.totalCents) : null }
}

