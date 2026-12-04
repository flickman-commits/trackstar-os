import { useEffect, useState } from 'react'
import { Loader2, Upload, Download, X, Copy, AlertTriangle, ExternalLink, Send, Receipt, Flag, HeartHandshake, Building2 } from 'lucide-react'
import { toast } from 'sonner'
import { apiFetch } from '@/lib/api'
import PrintPicker, { type PrintOption } from '@/components/PrintPicker'
import { btnPrimary, btnSecondary, btnGhost, inputBase, fieldLabel } from '@/lib/ui'
import { useArmed } from '@/lib/useArmed'
import { putUpload } from '../../lib/putUpload'

/**
 * A bulk order's billing (server/domain/bulk/billing.js): the organization,
 * its races (one, or prints spread over several, some still to be decided),
 * what we agreed (standard or co-branded prints, one size and frame, the
 * discount, where it ships) and its Shopify invoice, all on the bulk order.
 */

const API_BASE = import.meta.env.VITE_API_URL || ''

type Address = { company: string; name: string; address1: string; address2: string; city: string; province: string; zip: string; country: string }
const blankAddress = (): Address => ({ company: '', name: '', address1: '', address2: '', city: '', province: '', zip: '', country: 'US' })
/** A race on the order, or (tbd) prints the buyer has not given to a race yet. */
type Line = { raceName: string; raceYear: string; eventNote: string; quantity: string; tbd?: boolean }
/** Race, year, quantity, events, remove: the columns of a line, header and rows alike. */
const LINE_GRID = 'grid grid-cols-[minmax(0,1.4fr)_76px_72px_minmax(0,1fr)_32px] gap-2'
export type CharityTier = { from: number; tier: number; name: string; discountPercent: number; cobranded: boolean; cobrandedFrom: number; samples: number; invoiceDays?: number }
type CatalogPrint = PrintOption & { race: string }
export type PartnerType = 'race' | 'charity' | 'corporate'
type DesignOrder = { id: string; orderNumber: string; raceName: string; raceYear: number; designStatus: string }

/** Who is buying, asked first: it sets the words on the form and, for a race, whether we have its design yet. */
const PARTNER_TYPES: { key: PartnerType; label: string; line: string; icon: typeof Flag; org: string; orgPlaceholder: string }[] = [
  { key: 'race', label: 'Race partner', line: 'A race buying prints for its runners, including a race we have no design for yet', icon: Flag, org: 'Race organization', orgPlaceholder: 'OKC Memorial Marathon' },
  { key: 'charity', label: 'Charity partner', line: 'A charity team buying prints for its runners', icon: HeartHandshake, org: 'Charity', orgPlaceholder: 'American Heart Association, Philadelphia' },
  { key: 'corporate', label: 'Corporate partner', line: 'A company buying prints for its employees or clients', icon: Building2, org: 'Company', orgPlaceholder: 'Acme Running Club' },
]

const blankLine = (prev?: Line): Line => ({ raceName: '', raceYear: prev?.raceYear || String(new Date().getFullYear()), eventNote: '', quantity: '' })
/** A frame as the store names it ("Black Oak"), falling back to our own word for it. */
const frameLabel = (labels: Record<string, string> | undefined, frame: string) => labels?.[frame] || frame

type EventFile = { event: string | null; label: string; runners: number | null; file: { uploadedAt: string | null; checkedAt: string | null; ok: boolean | null; problems: string[] } | null }
export type Billing = {
  id: string; number: string; partnerName: string; contactName: string | null; contactEmail: string | null; contactPhone: string | null
  raceName: string; raceYear: number; events: string | null; quantity: number; productSize: string; frameType: string; dueDate: string | null
  billingAddress: Address | null; printKind: 'standard' | 'cobranded'; partnerType?: PartnerType | null; partnerOrderId?: string | null; discountKind: 'percent' | 'amount' | 'price' | null; discountPercent: number | null; discountCents: number | null; unitPriceCents?: number | null
  discountNote: string | null; shipping: 'runner' | 'organization'; shipToAddress: Address | null
  shopifyDraftId: string | null; shopifyDraftName: string | null; invoiceUrl: string | null; invoiceSentAt: string | null
  shopifyOrderName: string | null; paidAt: string | null; adminUrl?: string | null; notes: string | null
  /** Co-branded: a production file per distance and its check. event null is the main event. */
  files?: EventFile[]
  /** Co-branded: the files of each race on the order. */
  raceFiles?: { raceName: string; raceYear: number; files: EventFile[] }[]
  /** Each race: how many prints, its date, when its names are due, how many runners are in. raceName null is prints still to be decided. */
  lines?: BillingLine[]
  /** A charity's program tier, from how many prints it bought. */
  tier?: CharityTier
  /** Whether the person looking builds and sends invoices (admins, and the bulk.invoice capability). */
  canInvoice?: boolean
}
export type BillingLine = { raceName: string | null; raceYear: number | null; quantity: number; events: string | null; raceDate: string | null; namesDue: string | null; entered: number }
type PastDetails = {
  partnerName: string; contactName: string | null; contactEmail: string | null; contactPhone: string | null; billingAddress: Address | null
  printKind: 'standard' | 'cobranded'; shipping: 'runner' | 'organization'; shipToAddress: Address | null; partnerType?: PartnerType | null
  discountKind?: 'percent' | 'amount' | 'price' | null; discountPercent?: number | null; discountCents?: number | null; discountNote?: string | null
}
type Quote = { percentOff?: number; keep?: { unitCostCents: number; costCents: number; feeCents: number; keepCents: number; marginPercent: number } | null; lines: { key?: string; number: string; raceName: string | null; raceYear: number | null; quantity: number; productSize: string; frameType: string; unitCents?: number; subtotalCents?: number | null; missing?: string; priceNote?: string }[]; subtotalCents: number; discountCents: number; totalCents: number; missing: string[] }

const money = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

async function billingApi<T>(body: Record<string, unknown>): Promise<T> {
  const res = await apiFetch(`${API_BASE}/api/bulk/billing`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || 'Request failed')
  return data as T
}

function AddressFields({ value, onChange, withCompany = false }: { value: Address; onChange: (a: Address) => void; withCompany?: boolean }) {
  const set = (k: keyof Address) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [k]: e.target.value })
  return (
    <div className="grid grid-cols-6 gap-1.5">
      {withCompany && <input className={`${inputBase} col-span-6`} value={value.company} onChange={set('company')} placeholder="Organization (on the invoice)" />}
      <input className={`${inputBase} col-span-6`} value={value.address1} onChange={set('address1')} placeholder="Street" />
      <input className={`${inputBase} col-span-6`} value={value.address2} onChange={set('address2')} placeholder="Suite, floor (optional)" />
      <input className={`${inputBase} col-span-3`} value={value.city} onChange={set('city')} placeholder="City" />
      <input className={`${inputBase} col-span-1`} value={value.province} onChange={set('province')} placeholder="ST" />
      <input className={`${inputBase} col-span-2`} value={value.zip} onChange={set('zip')} placeholder="ZIP" />
    </div>
  )
}

/**
 * New bulk order: who, the races and how many prints each, and the terms. With
 * `order`, the same form edits it; once the invoice is out the price stands,
 * and what still changes is which races the prints go to, the ship date and
 * the notes.
 */
export function OrderModal({ order, onClose, onCreated }: { order?: Billing; onClose: () => void; onCreated: (order: Billing) => void }) {
  // The discount is money: whoever invoices bulk orders sets it (api/_routes/bulk/billing.js ignores it from anyone else).
  const [opts, setOpts] = useState<{ events: string[]; sizes: string[]; frames: string[]; frameLabels?: Record<string, string>; canInvoice?: boolean; charityTiers?: CharityTier[]; maxDiscountPercent?: number }>({ events: ['Marathon', 'Half Marathon', '10 Miler', '10K', '8K', '5K'], sizes: ['8x10', '12x18', '16x24'], frames: ['Unframed', 'Natural Premium Oak', 'Black Premium Oak'] })
  const canInvoice = Boolean(opts.canInvoice)
  const [f, setF] = useState(() => order ? {
    partnerName: order.partnerName, contactName: order.contactName || '', contactEmail: order.contactEmail || '', contactPhone: order.contactPhone || '',
    printKind: order.printKind, discountKind: order.discountKind || '', discountPercent: order.discountPercent != null ? String(order.discountPercent) : '',
    discountDollars: order.discountCents != null ? String(order.discountCents / 100) : '', unitPriceDollars: order.unitPriceCents != null ? String(order.unitPriceCents / 100) : '', discountNote: order.discountNote || '', shipping: order.shipping, notes: order.notes || '',
  } : { partnerName: '', contactName: '', contactEmail: '', contactPhone: '', printKind: 'standard', discountKind: '', discountPercent: '', discountDollars: '', unitPriceDollars: '', discountNote: '', shipping: 'runner', notes: '' })
  const [billing, setBilling] = useState<Address>(() => ({ ...blankAddress(), ...(order?.billingAddress || {}) }))
  const [shipTo, setShipTo] = useState<Address>(() => ({ ...blankAddress(), ...(order?.shipToAddress || {}) }))
  const [lines, setLines] = useState<Line[]>(() => order
    ? (order.lines?.length ? order.lines : [{ raceName: order.raceName, raceYear: order.raceYear, quantity: order.quantity, events: order.events }])
        .map(l => l.raceName ? { raceName: l.raceName, raceYear: String(l.raceYear), eventNote: l.events || '', quantity: String(l.quantity) } : { raceName: '', raceYear: '', eventNote: '', quantity: String(l.quantity), tbd: true })
    : [blankLine()])
  // One size and one frame for the whole order.
  const [size, setSize] = useState(order?.productSize || '8x10')
  const [frame, setFrame] = useState(order?.frameType || 'Unframed')
  // What the races were when the form opened: after the invoice is out, they are only sent if someone moved prints.
  const [linesAtOpen] = useState(() => JSON.stringify(lines))
  const [due, setDue] = useState(() => (order?.dueDate || '').slice(0, 10))
  // Who is buying: asked first on a new order.
  const [ptype, setPtype] = useState<PartnerType | null>(order?.partnerType || null)
  const pt = PARTNER_TYPES.find(t => t.key === ptype)
  // A race partner we have no design for: the race is typed in, and its design is made in Partners.
  const [newRace, setNewRace] = useState(false)
  const [designId, setDesignId] = useState('')
  const [designs, setDesigns] = useState<DesignOrder[]>([])
  useEffect(() => { if (!order && ptype === 'race') apiFetch(`${API_BASE}/api/bulk/billing?designs=1`).then(r => r.json()).then(d => setDesigns(d.designs || [])).catch(() => {}) }, [order, ptype])
  const locked = Boolean(order && (order.invoiceSentAt || order.paidAt))
  // Start from an earlier order's details (same organization ordering again).
  const [past, setPast] = useState<PastDetails[]>([])
  useEffect(() => { if (!order) apiFetch(`${API_BASE}/api/bulk/billing?past=1`).then(r => r.json()).then(d => setPast(d.past || [])).catch(() => {}) }, [order])
  const applyPast = (p: PastDetails) => {
    setF(v => ({
      ...v, partnerName: p.partnerName, contactName: p.contactName || '', contactEmail: p.contactEmail || '', contactPhone: p.contactPhone || '',
      printKind: p.printKind, shipping: p.shipping,
      ...(p.discountKind !== undefined ? { discountKind: p.discountKind || '', discountPercent: p.discountPercent != null ? String(p.discountPercent) : '', discountDollars: p.discountCents != null ? String(p.discountCents / 100) : '', discountNote: p.discountNote || '' } : {}),
    }))
    setBilling({ ...blankAddress(), ...(p.billingAddress || {}) })
    setShipTo({ ...blankAddress(), ...(p.shipToAddress || {}) })
  }
  const [busy, setBusy] = useState(false)
  useEffect(() => { apiFetch(`${API_BASE}/api/bulk/billing?options=1`).then(r => r.json()).then(setOpts).catch(() => {}) }, [])
  const [catalog, setCatalog] = useState<CatalogPrint[] | null>(null)
  useEffect(() => { apiFetch(`${API_BASE}/api/bulk/billing?catalog=1`).then(r => r.json()).then(d => setCatalog(d.products || [])).catch(() => setCatalog([])) }, [])
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF(v => ({ ...v, [k]: e.target.value }))
  const setLine = (i: number, k: keyof Line, v: string) => setLines(ls => ls.map((l, j) => j === i ? { ...l, [k]: v } : l))
  const units = lines.reduce((n, l) => n + (parseInt(l.quantity, 10) || 0), 0)
  const hasTbd = lines.some(l => l.tbd)
  // A charity's tier follows how many prints it buys: it sets the kind of print and the discount.
  const tier = ptype === 'charity' ? [...(opts.charityTiers || [])].reverse().find(t => units >= t.from) || null : null
  const tierNo = tier?.tier ?? null
  useEffect(() => {
    if (order || !tier) return
    setF(v => ({ ...v, printKind: tier.cobranded ? 'cobranded' : 'standard', ...(canInvoice && v.discountKind !== 'price' ? { discountKind: 'percent', discountPercent: String(tier.discountPercent) } : {}) }))
    // Only when the tier itself changes, so what someone typed afterwards stays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tierNo, canInvoice])
  // A charity order starts as the program's print: 12x18 in the black frame.
  useEffect(() => {
    if (order || ptype !== 'charity') return
    setSize('12x18')
    setFrame(fr => fr === 'Unframed' && opts.frames.includes('Black Premium Oak') ? 'Black Premium Oak' : fr)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ptype])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (lines.some(l => !l.tbd && !l.raceName.trim())) { toast.error(newRace ? 'Type the race name' : 'Choose the race on every line'); return }
    if (locked && order && units !== order.quantity) { toast.error(`The invoice is for ${order.quantity} prints and these add up to ${units}. Move prints between races; the total stays.`); return }
    const sentLines = lines.map(l => l.tbd ? { tbd: true, quantity: l.quantity } : { raceName: l.raceName, raceYear: l.raceYear, quantity: l.quantity, eventNote: l.eventNote })
    setBusy(true)
    try {
      const out = await billingApi<{ order: Billing }>({
        action: order ? 'update' : 'create', ...(order ? { id: order.id } : {}), ...f,
        ...(ptype ? { partnerType: ptype } : {}),
        ...(!order && ptype === 'race' && newRace ? { newDesign: true, printKind: 'standard', partnerOrderId: designId || undefined } : {}),
        discountKind: f.discountKind || null,
        billingAddress: { ...billing, company: billing.company || f.partnerName, name: f.contactName },
        shipToAddress: f.shipping === 'organization' ? { ...shipTo, company: f.partnerName, name: f.contactName } : null,
        ...(locked ? (JSON.stringify(lines) !== linesAtOpen ? { lines: sentLines } : {}) : { lines: sentLines, productSize: size, frameType: frame }),
        ...(due ? { fulfillmentDate: due } : {}),
      })
      if (order) { toast.success(order.shopifyDraftId && !locked ? 'Saved. Update the invoice so it matches.' : 'Saved'); onCreated(out.order); return }
      toast.success(!order && ptype === 'race' && newRace ? `${out.order.number} created. Its design is in Partners` : `${out.order.number} created`)
      onCreated(out.order)
    } catch (err) { toast.error((err as Error).message) } finally { setBusy(false) }
  }

  const label = (t: string) => <span className={fieldLabel}>{t}</span>
  // First step of a new order: who is buying.
  if (!order && !ptype) {
    return (
      <div className="fixed inset-0 z-50 bg-off-black/60 flex items-center justify-center p-4" onClick={onClose}>
        <div onClick={e => e.stopPropagation()} className="bg-white rounded-lg shadow-xl w-full max-w-3xl p-6 space-y-4">
          <div className="flex items-center justify-between"><h3 className="text-base font-semibold">New bulk order</h3><button type="button" onClick={onClose} className={btnGhost}><X className="w-4 h-4" /></button></div>
          <p className="text-sm text-off-black/60">Who is it for?</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {PARTNER_TYPES.map(t => (
              <button key={t.key} type="button" onClick={() => setPtype(t.key)} className="text-left rounded-md border border-border-gray hover:border-[#4600D6] hover:bg-[#4600D6]/[0.04] px-4 py-4 transition-colors">
                <t.icon className="w-5 h-5 text-[#4600D6]" />
                <div className="mt-2 text-sm font-semibold text-off-black">{t.label}</div>
                <div className="mt-0.5 text-xs text-off-black/55">{t.line}</div>
              </button>
            ))}
          </div>
        </div>
      </div>
    )
  }
  const pastShown = past.filter(p => !p.partnerType || p.partnerType === ptype)
  return (
    <div className="fixed inset-0 z-50 bg-off-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <form onSubmit={submit} onClick={e => e.stopPropagation()} className="bg-white rounded-lg shadow-xl w-full max-w-5xl max-h-full overflow-y-auto p-6 space-y-4">
        <div className="flex items-center justify-between"><h3 className="text-base font-semibold">{order ? `Edit ${order.number}` : 'New bulk order'}{pt && <span className="font-normal text-off-black/55"> · {pt.label}</span>}{!order && <button type="button" onClick={() => { setPtype(null); setNewRace(false); setDesignId('') }} className="ml-2 text-xs font-normal text-[#4600D6] hover:underline">Change</button>}</h3><button type="button" onClick={onClose} className={btnGhost}><X className="w-4 h-4" /></button></div>

        {!order && pastShown.length > 0 && (
          <label className="block">{label('Start from an earlier bulk order (optional)')}
            <select defaultValue="" onChange={e => { const p = pastShown[Number(e.target.value)]; if (p) applyPast(p) }} className={`${inputBase} w-full`}>
              <option value="">New organization</option>
              {pastShown.map((p, i) => <option key={i} value={i}>{p.partnerName}{p.contactName ? ` · ${p.contactName}` : ''}</option>)}
            </select>
          </label>
        )}
        {order && !locked && (
          <div>{label('Who it is for')}
            <div className="flex flex-wrap gap-1.5">
              {PARTNER_TYPES.map(t => (
                <button key={t.key} type="button" onClick={() => setPtype(t.key)} className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium ${ptype === t.key ? 'border-[#4600D6] text-[#4600D6] bg-[#4600D6]/[0.04]' : 'border-border-gray text-off-black/70'}`}><t.icon className="w-3.5 h-3.5" />{t.label}</button>
              ))}
            </div>
          </div>
        )}
        {locked && <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">The invoice has gone out, so the price stands. You can still move prints between races (the total stays {order?.quantity}), and change the ship date and the notes.</p>}

        {!locked && <>
        {/* Who */}
        <div className="grid grid-cols-2 gap-2">
          <label className="col-span-2 block">{label(pt?.org || 'Organization')}<input required value={f.partnerName} onChange={set('partnerName')} placeholder={pt?.orgPlaceholder || 'American Heart Association, Philadelphia'} className={`${inputBase} w-full`} /></label>
          <label className="block">{label('Contact')}<input value={f.contactName} onChange={set('contactName')} placeholder="Miles McCaskey" className={`${inputBase} w-full`} /></label>
          <label className="block">{label('Contact email (invoice goes here)')}<input type="email" value={f.contactEmail} onChange={set('contactEmail')} className={`${inputBase} w-full`} /></label>
          <div className="col-span-2">{label(f.shipping === 'organization' ? 'Billing address' : 'Billing address (Shopify charges sales tax from it)')}<AddressFields value={billing} onChange={setBilling} /></div>
        </div>

        {/* What. A race with no design yet: the designer makes it in Partners, so there is nothing to choose. */}
        {newRace ? (
          <div className="rounded-md border border-[#4600D6]/30 bg-[#4600D6]/[0.04] px-3 py-2.5 text-sm">
            <div className="font-semibold">New design</div>
            <div className="text-xs text-off-black/60 mt-0.5">We make their race design first. {designId ? 'This order joins the design already in Partners' : 'Creating the order opens a design order in Partners'}; prints wait until the design is approved. The invoice prices each print like our standard print in that size and frame.</div>
            {designs.length > 0 && (
              <label className="block mt-2 max-w-md">{label('Design')}
                <select value={designId} onChange={e => setDesignId(e.target.value)} className={`${inputBase} w-full`}>
                  <option value="">Start a new design order</option>
                  {designs.map(d => <option key={d.id} value={d.id}>Already in Partners: {d.raceName} {d.raceYear}</option>)}
                </select>
              </label>
            )}
          </div>
        ) : <div>
          {label('Prints')}
          <div className="grid grid-cols-2 gap-2">
            {(['standard', 'cobranded'] as const).map(k => (
              <label key={k} className={`flex items-start gap-2 rounded-md border px-3 py-2 cursor-pointer ${f.printKind === k ? 'border-[#4600D6] bg-[#4600D6]/[0.04]' : 'border-border-gray'}`}>
                <input type="radio" name="printKind" checked={f.printKind === k} onChange={() => setF(v => ({ ...v, printKind: k }))} className="mt-1 accent-[#4600D6]" />
                <span className="text-sm"><span className="font-semibold">{k === 'standard' ? 'Standard' : 'Co-branded'}</span><span className="block text-xs text-off-black/55">{k === 'standard' ? 'Our race design, rendered automatically' : tier && !tier.cobranded ? `Starts at ${tier.cobrandedFrom} prints for a charity` : 'Their logo or design, made by the designer'}</span></span>
              </label>
            ))}
          </div>
        </div>}

        </>}

        {/* The races: one, or the order's prints spread over several. Some can wait to be given to a race. */}
        <div>
          <div className="flex items-center justify-between">{label(`${lines.length > 1 ? 'Races' : 'Race'} · ${units} print${units === 1 ? '' : 's'}${locked && order ? ` of ${order.quantity}` : ''}`)}
            {!order && ptype === 'race' && lines.length === 1 && (
              <button type="button" onClick={() => { setNewRace(v => !v); setDesignId(''); setLines(ls => ls.map(l => ({ ...l, raceName: '' }))) }} className="text-[11px] text-[#4600D6] hover:underline">
                {newRace ? 'Pick from our races instead' : 'New race, no design yet'}
              </button>
            )}
          </div>
          <div className="space-y-1.5">
            <div className={`${LINE_GRID} text-[11px] font-semibold text-off-black/45 uppercase tracking-wider`}>
              <span>Race</span><span>Year</span><span>Prints</span><span title="Internal: which events were sold. The lookup finds the race each runner ran.">Events (note)</span><span />
            </div>
            {lines.map((l, i) => (
              <div key={i} className={`${LINE_GRID} items-center`}>
                {l.tbd
                  ? <div className="col-span-2 text-sm text-off-black/70 px-1">To be decided <span className="text-xs text-off-black/45">paid for now, given to a race later</span></div>
                  : <>
                    {newRace
                      ? <input required value={l.raceName} onChange={e => setLine(i, 'raceName', e.target.value.slice(0, 120))} placeholder="Race name, as the race writes it" className={inputBase} aria-label="Race name" autoFocus />
                      : <PrintPicker<CatalogPrint> value={catalog?.find(c => c.race === l.raceName)?.title || null} options={catalog} placeholder={l.raceName || 'Choose the race'}
                          onChange={c => setLine(i, 'raceName', c.race)} />}
                    <input required value={l.raceYear} onChange={e => setLine(i, 'raceYear', e.target.value.replace(/\D/g, '').slice(0, 4))} className={inputBase} aria-label="Year" />
                  </>}
                <input required value={l.quantity} onChange={e => setLine(i, 'quantity', e.target.value.replace(/\D/g, ''))} placeholder="Qty" className={inputBase} aria-label="Prints" />
                {l.tbd ? <span /> : <input value={l.eventNote} onChange={e => setLine(i, 'eventNote', e.target.value)} placeholder="Full 5, Half 5, 10K 3" className={inputBase} aria-label="Events (internal note)" />}
                {lines.length > 1 ? <button type="button" onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} className={btnGhost} title="Take this line off" aria-label="Remove line"><X className="w-3.5 h-3.5" /></button> : <span />}
              </div>
            ))}
          </div>
          {!newRace && (
            <div className="flex flex-wrap gap-3 mt-2">
              <button type="button" onClick={() => setLines(ls => { const named = ls.filter(l => !l.tbd); return [...named, blankLine(named[named.length - 1]), ...ls.filter(l => l.tbd)] })} className="text-xs font-medium text-[#4600D6] hover:underline">+ Add another race</button>
              {!hasTbd && <button type="button" onClick={() => setLines(ls => [...ls, { raceName: '', raceYear: '', eventNote: '', quantity: '', tbd: true }])} className="text-xs font-medium text-[#4600D6] hover:underline">+ Prints for a race to be decided</button>}
            </div>
          )}
          {lines.length > 1 && <p className="text-[11px] text-off-black/45 mt-1.5">One invoice for all {units} prints. Each race gets its own runner list and its own names-due date, two weeks before race day.</p>}
        </div>

        {!locked && <>
        <div className="grid grid-cols-2 gap-2 max-w-md">
          <label className="block">{label('Size (whole order)')}<select value={size} onChange={e => setSize(e.target.value)} className={`${inputBase} w-full`}>{opts.sizes.map(o => <option key={o}>{o}</option>)}</select></label>
          <label className="block">{label('Frame (whole order)')}<select value={frame} onChange={e => setFrame(e.target.value)} className={`${inputBase} w-full`}>{[...new Set([...opts.frames, frame])].map(o => <option key={o} value={o}>{frameLabel(opts.frameLabels, o)}</option>)}</select></label>
        </div>

        {/* A charity's tier, from how many prints: what they get and the discount that goes with it. */}
        {tier && (
          <div className="rounded-md border border-[#4600D6]/30 bg-[#4600D6]/[0.04] px-3 py-2.5 text-sm">
            <div className="font-semibold">Tier {tier.tier} · {tier.name} · {tier.discountPercent}% off</div>
            <div className="text-xs text-off-black/60 mt-0.5">
              {tier.tier === 3 ? `Under ${tier.cobrandedFrom} prints: our standard print, no logo. The invoice is good for ${tier.invoiceDays} days.` : tier.tier === 2 ? 'Their logo on our race design.' : 'A new design made from their brief.'}
              {' '}Paid before any design work starts; the runner link goes out once it is.
            </div>
          </div>
        )}

        {/* The terms */}
        {canInvoice && <div className="grid grid-cols-2 gap-2">
          <label className="block">{label('Discount')}
            <select value={f.discountKind} onChange={set('discountKind')} className={`${inputBase} w-full`}>
              <option value="">None</option><option value="percent">Percent off</option><option value="price">Price per print</option><option value="amount">Dollars off the order</option>
            </select>
          </label>
          {f.discountKind === 'percent' && <label className="block">{label('Percent')}<input value={f.discountPercent} onChange={e => setF(v => ({ ...v, discountPercent: e.target.value.replace(/\D/g, '').slice(0, 3) }))} placeholder="20" className={`${inputBase} w-full`} /></label>}
          {f.discountKind === 'price' && <label className="block">{label('Price per print ($)')}<input value={f.unitPriceDollars} onChange={e => setF(v => ({ ...v, unitPriceDollars: e.target.value.replace(/[^\d.]/g, '') }))} placeholder="112" className={`${inputBase} w-full`} /></label>}
          {f.discountKind === 'amount' && <label className="block">{label('Dollars off')}<input value={f.discountDollars} onChange={e => setF(v => ({ ...v, discountDollars: e.target.value.replace(/[^\d.]/g, '') }))} placeholder="100" className={`${inputBase} w-full`} /></label>}
          {f.discountKind && <label className="col-span-2 block">{label('Discount note (internal, never on the invoice)')}<input value={f.discountNote} onChange={set('discountNote')} placeholder={f.discountKind === 'price' ? 'The price we quoted them, and when' : 'Why we gave it'} className={`${inputBase} w-full`} /><span className="block text-[11px] text-off-black/45 mt-1">The customer sees "Bulk discount" on the invoice.{opts.maxDiscountPercent ? ` ${opts.maxDiscountPercent}% off is the most without Matt; a price we already quoted can go a little past it with a note here.` : ''}</span></label>}
        </div>}

        <div>
          {label('Shipping')}
          <div className="grid grid-cols-2 gap-2">
            {(['runner', 'organization'] as const).map(k => (
              <label key={k} className={`flex items-start gap-2 rounded-md border px-3 py-2 cursor-pointer ${f.shipping === k ? 'border-[#4600D6] bg-[#4600D6]/[0.04]' : 'border-border-gray'}`}>
                <input type="radio" name="shipping" checked={f.shipping === k} onChange={() => setF(v => ({ ...v, shipping: k }))} className="mt-1 accent-[#4600D6]" />
                <span className="text-sm"><span className="font-semibold">{k === 'runner' ? 'To each runner' : 'All to the organization'}</span><span className="block text-xs text-off-black/55">{k === 'runner' ? 'Their list needs names and addresses' : 'Their list needs names only'}</span></span>
              </label>
            ))}
          </div>
          {f.shipping === 'organization' && (
            <div className="mt-2">
              <div className="flex items-center justify-between">{label('Ship everything to')}<button type="button" onClick={() => setShipTo({ ...billing })} className="text-[11px] text-[#4600D6] hover:underline">Same as billing</button></div>
              <AddressFields value={shipTo} onChange={setShipTo} />
            </div>
          )}
        </div>

        </>}

        {/* When it ships. Left empty, each race's prints are due after its race day. */}
        <label className="block max-w-xs">{label(lines.length > 1 ? 'Ship date (optional: each race ships after its race day)' : 'Ship date (optional: set from race day when empty)')}<input type="date" value={due} onChange={e => setDue(e.target.value)} className={`${inputBase} w-full`} /></label>

        <label className="block">{label('Notes (internal)')}<textarea value={f.notes} onChange={set('notes')} rows={2} placeholder="Other markets interested for next year" className={`${inputBase} w-full`} /></label>

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className={btnGhost}>Cancel</button>
          <button type="submit" disabled={busy} className={btnPrimary}>{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : order ? 'Save changes' : 'Create bulk order'}</button>
        </div>
      </form>
    </div>
  )
}

/** A co-branded order's production files, one per distance. */
export function ProductionFile({ order, onChanged }: { order: Billing; onChanged: () => void }) {
  const races = order.raceFiles?.length ? order.raceFiles : [{ raceName: order.raceName, raceYear: order.raceYear, files: order.files || [] }]
  const several = races.length > 1
  return (
    <div className="space-y-3">
      {races.map(r => (
        <div key={`${r.raceName} ${r.raceYear}`} className="space-y-3">
          {several && <div className="text-xs font-semibold text-off-black pt-1">{r.raceName} {r.raceYear}</div>}
          {r.files.map(f => <EventFileRow key={f.event || ''} order={order} race={several ? r.raceName : null} entry={f} onChanged={onChanged} />)}
        </div>
      ))}
    </div>
  )
}

/** One distance's file: upload or replace it, and what the worker's check said. */
function EventFileRow({ order, race, entry, onChanged }: { order: Billing; race: string | null; entry: EventFile; onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  const t = entry.file
  const upload = async (file: File) => {
    setBusy(true)
    try {
      const { path, uploadUrl } = await billingApi<{ path: string; uploadUrl: string }>({ action: 'template-upload', id: order.id, fileName: file.name })
      const res = await putUpload(uploadUrl, { headers: { 'Content-Type': 'application/postscript', 'x-upsert': 'true' }, body: file })
      if (!res.ok) throw new Error(`The upload failed (${res.status})`)
      await billingApi({ action: 'template-saved', id: order.id, path, event: entry.event, race })
      toast.success('Uploaded. The render worker checks it on its next check-in.')
      onChanged()
    } catch (err) { toast.error((err as Error).message) } finally { setBusy(false) }
  }
  const download = async () => {
    try {
      const r = await apiFetch(`${API_BASE}/api/bulk/billing?id=${encodeURIComponent(order.id)}&template=1${entry.event ? `&event=${encodeURIComponent(entry.event)}` : ''}${race ? `&race=${encodeURIComponent(race)}` : ''}`)
      const out = await r.json().catch(() => ({}))
      if (!r.ok || !out.url) throw new Error(out.error || 'Could not get the file')
      window.location.href = out.url
    } catch (err) { toast.error((err as Error).message) }
  }
  const status = !t ? entry.runners ? { text: 'No file yet, prints wait for it', cls: 'text-red-600 font-medium' } : { text: 'No file yet', cls: 'text-off-black/45' }
    : t.ok === null || !t.checkedAt ? { text: 'Waiting for the worker to check it', cls: 'text-amber-700' }
    : t.ok ? { text: 'Checked, ready to render', cls: 'text-emerald-700' }
    : { text: 'Check found problems (above)', cls: 'text-red-600 font-medium' }
  const failed = Boolean(t && t.checkedAt && t.ok === false)
  return (
    <div className="space-y-2">
    {/* A failed check is the one thing on this card that must not be missed:
        prints made from this file come out wrong (a missing or low-res logo
        printed blurry on NYC BULK-0001), so every problem is listed in full. */}
    {failed && (
      <div role="alert" className="flex gap-3 rounded-md border border-red-300 bg-red-50 p-3 text-red-900">
        <AlertTriangle className="w-5 h-5 shrink-0 text-red-600 mt-0.5" />
        <div className="min-w-0 space-y-1">
          <div className="text-sm font-semibold">This file can't print yet</div>
          {t!.problems.length > 0
            ? <ul className="text-sm list-disc pl-4 space-y-0.5 break-words">{t!.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
            : <p className="text-sm">See Settings &gt; Print Templates for what the check found.</p>}
          <p className="text-xs text-red-800/80">Fix the file in Illustrator (embed every logo, at least 250 ppi at print size), then Replace .ai. No runner's print renders until it passes.</p>
        </div>
      </div>
    )}
    <div className="flex items-center gap-2 text-xs">
      <span className="font-medium text-off-black min-w-0 truncate">{entry.label}</span>
      {entry.runners !== null && <span className="text-[11px] text-off-black/45 whitespace-nowrap">{entry.runners} {entry.runners === 1 ? 'runner' : 'runners'}</span>}
      <span className={`flex-1 min-w-0 truncate ${status.cls}`} title={status.text}>{status.text}</span>
      {t && <button type="button" onClick={download} className={`${btnSecondary} shrink-0`}><Download className="w-3.5 h-3.5" />Download .ai</button>}
      <label className={`${btnSecondary} cursor-pointer shrink-0 ${busy ? 'opacity-50 pointer-events-none' : ''}`}>
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}{t ? 'Replace .ai' : 'Upload .ai'}
        <input type="file" accept=".ai" className="hidden" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(f) }} />
      </label>
    </div>
    </div>
  )
}

/**
 * Sidebar card: who is paying and the Shopify invoice (build, open, copy the
 * customer's link, email). The bulk order view loads `order` (its billing,
 * from /api/bulk/billing) and reloads after a change.
 */
export function InvoiceCard({ order, onChanged }: { order: Billing; onChanged: () => void }) {
  // Prices and the invoice: admins, and whoever has "Invoice bulk orders".
  const isAdmin = Boolean(order.canInvoice)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const { arm, isArmed } = useArmed()

  useEffect(() => {
    if (!isAdmin) return
    apiFetch(`${API_BASE}/api/bulk/billing?id=${encodeURIComponent(order.id)}&quote=1`).then(r => r.ok ? r.json() : null).then(setQuote).catch(() => setQuote(null))
  }, [order.id, order.shopifyDraftId, isAdmin])

  const buildInvoice = async () => {
    setBusy('invoice')
    try {
      const out = await billingApi<{ draftName: string; quote: Quote }>({ action: 'invoice', id: order.id })
      setQuote(out.quote)
      toast.success(`Shopify invoice ${out.draftName} is ready`)
      onChanged()
    } catch (err) { toast.error((err as Error).message) } finally { setBusy(null) }
  }
  const send = async () => {
    if (!order.contactEmail) { toast.error('Add the contact email first'); return }
    if (!arm('send')) return
    setBusy('send')
    try {
      const out = await billingApi<{ sentTo: string }>({ action: 'send-invoice', id: order.id })
      toast.success(`Invoice sent to ${out.sentTo}`)
      onChanged()
    } catch (err) { toast.error((err as Error).message) } finally { setBusy(null) }
  }

  const discount = order.discountKind === 'percent' ? `${order.discountPercent}% off` : order.discountKind === 'amount' ? `${money(order.discountCents || 0)} off` : order.discountKind === 'price' ? `${money(order.unitPriceCents || 0)} a print${quote?.percentOff ? ` (${quote.percentOff}% off)` : ''}` : 'No discount'
  const row = 'w-full inline-flex items-center justify-center gap-1.5'
  return (
    <div className="bg-subtle-gray border border-border-gray rounded-md p-3 space-y-3">
      <div>
        <div className="text-[10px] font-semibold text-off-black/40 uppercase tracking-wider mb-0.5">Customer &amp; invoice</div>
        <div className="text-sm font-semibold text-off-black">{order.contactName || 'No contact yet'}</div>
        {order.contactEmail && <div className="text-xs text-off-black/60 break-all">{order.contactEmail}</div>}
      </div>
      {isAdmin && (
        <div className="text-xs space-y-0.5">
          <div className="text-off-black/70">{discount}{order.discountNote ? <span className="text-off-black/45"> · {order.discountNote}</span> : null}</div>
          {quote && (
            <>
              {quote.lines.length > 1 && quote.lines.map((l, i) => (
                <div key={l.key || i} className="flex justify-between gap-2 text-off-black/55"><span className="min-w-0 truncate">{l.quantity} × {l.raceName ? `${l.raceName} ${l.raceYear}` : 'To be decided'}</span><span>{l.subtotalCents != null ? money(l.subtotalCents) : '—'}</span></div>
              ))}
              <div className="flex justify-between text-off-black/55"><span>Subtotal</span><span>{money(quote.subtotalCents)}</span></div>
              {quote.discountCents > 0 && <div className="flex justify-between text-off-black/55"><span>Discount</span><span>−{money(quote.discountCents)}</span></div>}
              <div className="flex justify-between font-bold text-off-black text-sm pt-0.5"><span>Total</span><span>{money(quote.totalCents)}</span></div>
              <div className="text-[11px] text-off-black/45">Free shipping, prices from Shopify</div>
              {quote.keep && (
                <div className="mt-2 pt-2 border-t border-border-gray" title={`Each print costs us ${money(quote.keep.unitCostCents)} to make and ship to a runner (Artelo's price today). Card fee ${money(quote.keep.feeCents)}.`}>
                  <div className="flex justify-between text-off-black/55"><span>Prints and shipping</span><span>−{money(quote.keep.costCents)}</span></div>
                  <div className="flex justify-between text-off-black/55"><span>Card fee</span><span>−{money(quote.keep.feeCents)}</span></div>
                  <div className={`flex justify-between font-semibold ${quote.keep.keepCents < 0 ? 'text-red-600' : 'text-emerald-700'}`}><span>We keep</span><span>{money(quote.keep.keepCents)} · {quote.keep.marginPercent}%</span></div>
                </div>
              )}
            </>
          )}
          {quote && quote.missing.length > 0 && <p className="text-red-600">{quote.missing.join('; ')}</p>}
          {quote?.lines.map((l, i) => l.priceNote && <p key={l.key || i} className="text-off-black/55">{l.priceNote}.</p>)}
        </div>
      )}
      {isAdmin && !order.paidAt && quote && (
        <div className="space-y-1.5">
          {!order.invoiceSentAt && (
            <button onClick={buildInvoice} disabled={busy !== null || quote.missing.length > 0} className={`${order.shopifyDraftId ? btnSecondary : btnPrimary} ${row}`} title={quote.missing.join('; ') || undefined}>
              {busy === 'invoice' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Receipt className="w-3.5 h-3.5" />}{order.shopifyDraftId ? `Update invoice ${order.shopifyDraftName || ''}` : 'Build Shopify invoice'}
            </button>
          )}
          {order.invoiceUrl && <button onClick={send} disabled={busy !== null} className={`${order.invoiceSentAt ? btnSecondary : btnPrimary} ${row}`}>{busy === 'send' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}{isArmed('send') ? `Click again: Shopify emails it to ${order.contactEmail}` : order.invoiceSentAt ? 'Email it again' : 'Email invoice'}</button>}
        </div>
      )}
      {(order.adminUrl || order.invoiceUrl) && isAdmin && (
        <div className="flex flex-col items-start gap-1">
          {order.adminUrl && <a href={order.adminUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-xs font-medium text-[#4600D6] hover:underline underline-offset-2"><ExternalLink className="w-3.5 h-3.5" /> Open in Shopify</a>}
          {order.invoiceUrl && !order.paidAt && <button onClick={() => navigator.clipboard.writeText(order.invoiceUrl!).then(() => toast.success('Customer payment link copied'))} className="inline-flex items-center gap-1.5 text-xs font-medium text-[#4600D6] hover:underline underline-offset-2"><Copy className="w-3.5 h-3.5" /> Copy customer payment link</button>}
        </div>
      )}
      {!isAdmin && !order.paidAt && <p className="text-xs text-off-black/50">Building and sending the invoice needs the "Invoice bulk orders" permission.</p>}
      {order.invoiceSentAt && !order.paidAt && <p className="text-[11px] text-off-black/45">Emailed {new Date(order.invoiceSentAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}. Turns paid on its own once they pay.</p>}
      {order.paidAt && <p className="text-xs font-medium text-green-700">Paid{order.shopifyOrderName ? ` · ${order.shopifyOrderName}` : ''}</p>}
      {order.notes && <p className="text-xs text-off-black/60 whitespace-pre-wrap border-t border-border-gray pt-2">{order.notes}</p>}
    </div>
  )
}
