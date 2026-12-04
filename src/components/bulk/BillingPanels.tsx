import { useEffect, useRef, useState } from 'react'
import { Loader2, Upload, Download, X, Copy, AlertTriangle, ExternalLink, Send, Receipt, Flag, HeartHandshake, Building2, Check, ChevronLeft, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { apiFetch } from '@/lib/api'
import PrintPicker, { type PrintOption } from '@/components/PrintPicker'
import { btnPrimary, btnSecondary, btnGhost, inputBase } from '@/lib/ui'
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
  const pastShown = past.filter(p => !p.partnerType || p.partnerType === ptype)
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

  // ── The form, a page at a time, like the store's: one question per page, Continue, then a review ──
  type StepKey = 'who' | 'org' | 'races' | 'print' | 'ship' | 'price' | 'review'
  const STEP_LABEL: Record<StepKey, string> = { who: 'Buyer', org: 'Contact', races: 'Races', print: 'Print', ship: 'Shipping', price: 'Price', review: 'Review' }
  const steps: StepKey[] = (['who', 'org', 'races', 'print', 'ship', 'price', 'review'] as StepKey[]).filter(k => k !== 'price' || canInvoice)
  // Editing opens on the review, where each section has its own Change.
  const [step, setStep] = useState<StepKey>(order ? 'review' : 'who')
  const [fromReview, setFromReview] = useState(Boolean(order))
  const [problem, setProblem] = useState<string | null>(null)
  // The message goes as soon as they change something on the page.
  useEffect(() => { setProblem(null) }, [f, lines, billing, shipTo, size, frame, ptype, newRace])
  const go = (k: StepKey) => { setProblem(null); setStep(k); bodyRef.current?.scrollTo({ top: 0 }) }
  const bodyRef = useRef<HTMLDivElement>(null)
  const at = steps.indexOf(step)
  // After the invoice is out, only the races (prints moved between them), the ship date and the notes change.
  const editable = (k: StepKey) => !locked || k === 'races'

  const emailOk = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())
  const addrOk = (a: Address) => Boolean(a.address1.trim() && a.city.trim() && a.zip.trim())
  const addrStarted = (a: Address) => Boolean(a.address1.trim() || a.city.trim() || a.zip.trim() || a.province.trim())
  /** What is still missing on a page, in words, or null when it can move on. */
  const check = (k: StepKey): string | null => {
    if (k === 'who' && !ptype) return 'Pick who the order is for.'
    if (k === 'org') {
      if (!f.partnerName.trim()) return `Type the ${pt?.org.toLowerCase() || 'organization'}'s name.`
      if (!f.contactName.trim()) return 'Type the name of the person you are talking to.'
      if (!emailOk(f.contactEmail)) return 'Type their email. The invoice goes to it.'
      if (addrStarted(billing) && !addrOk(billing)) return 'Finish the billing address (street, city and ZIP), or clear it and add it later.'
    }
    if (k === 'races') {
      if (newRace && !lines[0]?.raceName.trim()) return 'Type the race name, the way the race writes it.'
      const missingRace = lines.findIndex(l => !l.tbd && !l.raceName.trim())
      if (missingRace >= 0) return lines.length > 1 ? `Choose the race on line ${missingRace + 1}.` : 'Choose the race.'
      if (lines.some(l => !l.tbd && !/^\d{4}$/.test(l.raceYear))) return 'Every race needs its year.'
      if (lines.some(l => !(parseInt(l.quantity, 10) > 0))) return 'Every line needs how many prints.'
      if (locked && order && units !== order.quantity) return `The invoice is for ${order.quantity} prints and these add up to ${units}. Move prints between races; the total stays the same.`
    }
    if (k === 'ship' && f.shipping === 'organization' && !addrOk(shipTo)) return 'Type the address everything ships to (street, city and ZIP).'
    if (k === 'price') {
      if (f.discountKind === 'percent' && !(Number(f.discountPercent) > 0 && Number(f.discountPercent) <= 100)) return 'Type the percent off.'
      if (f.discountKind === 'price' && !(Number(f.unitPriceDollars) > 0)) return 'Type the price per print.'
      if (f.discountKind === 'price' && !f.discountNote.trim()) return 'Say where this price comes from (the quote and when) in the note.'
      if (f.discountKind === 'amount' && !(Number(f.discountDollars) > 0)) return 'Type the dollars off.'
    }
    return null
  }
  const next = () => {
    const p = check(step)
    if (p) { setProblem(p); return }
    if (fromReview) { go('review'); return }
    go(steps[at + 1])
  }
  const back = () => { if (fromReview && step !== 'review') { go('review'); return } if (at > 0) go(steps[at - 1]); else onClose() }
  const change = (k: StepKey) => { setFromReview(true); go(k) }
  // Pick who it is for, and on a new order move straight on.
  const pickType = (k: PartnerType) => { setPtype(k); setNewRace(false); setDesignId(''); if (!order && !fromReview) { setProblem(null); setStep('org') } }

  const save = async () => {
    for (const k of steps.filter(x => x !== 'review' && editable(x))) {
      const p = check(k)
      if (p) { setFromReview(true); go(k); setProblem(p); return }
    }
    const sentLines = lines.map(l => l.tbd ? { tbd: true, quantity: l.quantity } : { raceName: l.raceName, raceYear: l.raceYear, quantity: l.quantity, eventNote: l.eventNote })
    setBusy(true)
    try {
      const out = await billingApi<{ order: Billing }>({
        action: order ? 'update' : 'create', ...(order ? { id: order.id } : {}), ...f,
        ...(ptype ? { partnerType: ptype } : {}),
        ...(!order && ptype === 'race' && newRace ? { newDesign: true, printKind: 'standard', partnerOrderId: designId || undefined } : {}),
        discountKind: f.discountKind || null,
        billingAddress: addrStarted(billing) ? { ...billing, company: billing.company || f.partnerName, name: f.contactName } : null,
        shipToAddress: f.shipping === 'organization' ? { ...shipTo, company: f.partnerName, name: f.contactName } : null,
        ...(locked ? (JSON.stringify(lines) !== linesAtOpen ? { lines: sentLines } : {}) : { lines: sentLines, productSize: size, frameType: frame }),
        ...(due ? { fulfillmentDate: due } : {}),
      })
      if (order) { toast.success(order.shopifyDraftId && !locked ? 'Saved. Update the invoice so it matches.' : 'Saved'); onCreated(out.order); return }
      toast.success(ptype === 'race' && newRace ? `${out.order.number} created. Its design is in Partners` : `${out.order.number} created`)
      onCreated(out.order)
    } catch (err) { setProblem((err as Error).message) } finally { setBusy(false) }
  }

  // ── Pieces ──
  const big = `${inputBase} w-full text-base py-2.5`
  const title = (t: string, sub?: string) => <div className="mb-5"><h2 className="text-2xl font-bold text-off-black leading-tight tracking-tight">{t}</h2>{sub && <p className="text-sm text-off-black/60 mt-1">{sub}</p>}</div>
  const fieldName = (t: string, hint?: string) => <span className="block text-sm font-semibold text-off-black mb-1.5">{t}{hint && <span className="font-normal text-off-black/45"> {hint}</span>}</span>
  const choice = (on: boolean, onPick: () => void, head: string, line: string, key: string) => (
    <button key={key} type="button" onClick={onPick} aria-pressed={on} className={`text-left rounded-lg border-2 px-4 py-3 transition-colors ${on ? 'border-[#4600D6] bg-[#4600D6]/[0.04]' : 'border-border-gray hover:border-off-black/30'}`}>
      <span className="flex items-center justify-between gap-2"><span className="text-base font-semibold text-off-black">{head}</span>{on && <Check className="w-4 h-4 text-[#4600D6]" />}</span>
      <span className="block text-sm text-off-black/55 mt-0.5">{line}</span>
    </button>
  )
  const tierCard = tier && (
    <div className="rounded-lg border border-[#4600D6]/30 bg-[#4600D6]/[0.04] px-4 py-3">
      <div className="text-sm font-semibold text-off-black">Tier {tier.tier}: {tier.name}, {tier.discountPercent}% off</div>
      <div className="text-sm text-off-black/60 mt-0.5">
        {tier.tier === 3 ? `Under ${tier.cobrandedFrom} prints: our standard print, no logo. The invoice is good for ${tier.invoiceDays} days.` : tier.tier === 2 ? `Their logo on our race design. ${tier.from + 70} prints or more gets a fully custom design at 25%.` : 'A new design made from their brief.'}
      </div>
    </div>
  )
  const frameName = frameLabel(opts.frameLabels, frame)
  const raceRows = lines.filter(l => l.tbd || l.raceName)
  const discountText = f.discountKind === 'percent' ? `${f.discountPercent}% off` : f.discountKind === 'price' ? `$${f.unitPriceDollars} a print` : f.discountKind === 'amount' ? `$${f.discountDollars} off the order` : 'No discount'
  const addrText = (a: Address) => [a.address1, a.address2, [a.city, a.province].filter(Boolean).join(', '), a.zip].filter(Boolean).join(', ')

  const page = (() => {
    switch (step) {
      case 'who': return <>
        {title('Who is the order for?')}
        <div className="grid gap-3">
          {PARTNER_TYPES.map(t => (
            <button key={t.key} type="button" onClick={() => pickType(t.key)} aria-pressed={ptype === t.key} className={`flex items-start gap-3 text-left rounded-lg border-2 px-4 py-4 transition-colors ${ptype === t.key ? 'border-[#4600D6] bg-[#4600D6]/[0.04]' : 'border-border-gray hover:border-off-black/30'}`}>
              <t.icon className="w-5 h-5 text-[#4600D6] mt-0.5 shrink-0" />
              <span><span className="block text-base font-semibold text-off-black">{t.label}</span><span className="block text-sm text-off-black/55 mt-0.5">{t.line}</span></span>
            </button>
          ))}
        </div>
      </>
      case 'org': return <>
        {title(`Who are you talking to?`, 'The invoice goes to this person.')}
        <div className="space-y-4">
          {!order && pastShown.length > 0 && (
            <label className="block">{fieldName('Ordered before?', '(fills this page in)')}
              <select defaultValue="" onChange={e => { const p = pastShown[Number(e.target.value)]; if (p) applyPast(p) }} className={big}>
                <option value="">No, a new {pt?.key === 'charity' ? 'charity' : pt?.key === 'race' ? 'race' : 'organization'}</option>
                {pastShown.map((p, i) => <option key={i} value={i}>{p.partnerName}{p.contactName ? ` · ${p.contactName}` : ''}</option>)}
              </select>
            </label>
          )}
          <label className="block">{fieldName(pt?.org || 'Organization')}<input autoFocus value={f.partnerName} onChange={set('partnerName')} placeholder={pt?.orgPlaceholder || 'American Heart Association, Philadelphia'} className={big} /></label>
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="block">{fieldName('Their name')}<input value={f.contactName} onChange={set('contactName')} placeholder="Jordan Lee" className={big} autoComplete="off" /></label>
            <label className="block">{fieldName('Their email')}<input type="email" value={f.contactEmail} onChange={set('contactEmail')} placeholder="jordan@charity.org" className={big} autoComplete="off" /></label>
          </div>
          <div>
            {fieldName('Billing address', '(you can add it later)')}
            <AddressFields value={billing} onChange={setBilling} />
            <p className="text-xs text-off-black/50 mt-1.5">The invoice can't be built without it: Shopify charges sales tax from it. Don't have it yet? Leave it blank; the "few things needed" email asks for it.</p>
          </div>
        </div>
      </>
      case 'races': return <>
        {title(locked ? 'Move prints between races' : 'Which races, and how many prints?', locked ? `The invoice is for ${order?.quantity} prints, so the total stays the same.` : 'Add a line for each race. Prints they have not given to a race yet go in "to be decided".')}
        <div className="space-y-3">
          {lines.map((l, i) => (
            <div key={i} className="rounded-lg border border-border-gray p-3">
              {lines.length > 1 && (
                <div className="flex items-center justify-between mb-2">
                  <span className="text-sm font-semibold text-off-black">{l.tbd ? 'To be decided' : `Race ${i + 1}`}</span>
                  <button type="button" onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} className="text-xs text-off-black/50 hover:text-red-600">Remove</button>
                </div>
              )}
              {l.tbd ? (
                <div className="flex items-center gap-3">
                  <input value={l.quantity} onChange={e => setLine(i, 'quantity', e.target.value.replace(/\D/g, ''))} placeholder="0" inputMode="numeric" className={`${big} max-w-[120px]`} aria-label="Prints to be decided" />
                  <span className="text-sm text-off-black/60">prints, paid for now and given to a race later</span>
                </div>
              ) : (
                <div className="grid grid-cols-[minmax(0,1fr)_90px_100px] gap-2 items-end">
                  <label className="block min-w-0">{fieldName('Race')}
                    {newRace
                      ? <input value={l.raceName} onChange={e => setLine(i, 'raceName', e.target.value.slice(0, 120))} placeholder="As the race writes it" className={big} aria-label="Race name" autoFocus />
                      : <PrintPicker<CatalogPrint> value={catalog?.find(c => c.race === l.raceName)?.title || null} options={catalog} placeholder={l.raceName || 'Choose the race'} onChange={c => setLine(i, 'raceName', c.race)} />}
                  </label>
                  <label className="block">{fieldName('Year')}<input value={l.raceYear} onChange={e => setLine(i, 'raceYear', e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" className={`${big} ${newRace ? '' : 'h-[62px]'}`} /></label>
                  <label className="block">{fieldName('Prints')}<input value={l.quantity} onChange={e => setLine(i, 'quantity', e.target.value.replace(/\D/g, ''))} placeholder="0" inputMode="numeric" className={`${big} ${newRace ? '' : 'h-[62px]'}`} /></label>
                  <label className="col-span-3 block">{fieldName('Distances sold', '(optional, a note for us)')}<input value={l.eventNote} onChange={e => setLine(i, 'eventNote', e.target.value)} placeholder="Full 5, Half 5" className={`${inputBase} w-full`} /></label>
                </div>
              )}
            </div>
          ))}
          {!newRace && (
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setLines(ls => { const named = ls.filter(l => !l.tbd); return [...named, blankLine(named[named.length - 1]), ...ls.filter(l => l.tbd)] })} className={btnSecondary}><Plus className="w-4 h-4" />Add another race</button>
              {!hasTbd && <button type="button" onClick={() => setLines(ls => [...ls, { raceName: '', raceYear: '', eventNote: '', quantity: '', tbd: true }])} className={btnSecondary}><Plus className="w-4 h-4" />Prints for a race to be decided</button>}
            </div>
          )}
          {!order && ptype === 'race' && lines.length === 1 && (
            <button type="button" onClick={() => { setNewRace(v => !v); setDesignId(''); setLines(ls => ls.map(l => ({ ...l, raceName: '' }))) }} className="text-sm text-[#4600D6] hover:underline">
              {newRace ? 'Pick from our races instead' : 'Their race is not in the list (we need to design it)'}
            </button>
          )}
          {newRace && (
            <div className="rounded-lg border border-[#4600D6]/30 bg-[#4600D6]/[0.04] px-4 py-3 text-sm">
              <div className="font-semibold">We design their race first</div>
              <div className="text-off-black/60 mt-0.5">{designId ? 'This order joins the design already in Partners' : 'Creating the order opens a design order in Partners'}; prints wait until the design is approved.</div>
              {designs.length > 0 && (
                <select value={designId} onChange={e => setDesignId(e.target.value)} className={`${big} mt-2`}>
                  <option value="">Start a new design order</option>
                  {designs.map(d => <option key={d.id} value={d.id}>Already in Partners: {d.raceName} {d.raceYear}</option>)}
                </select>
              )}
            </div>
          )}
          <div className="flex items-center justify-between rounded-lg bg-subtle-gray px-4 py-3">
            <span className="text-sm text-off-black/70">Total</span>
            <span className="text-lg font-bold text-off-black tabular-nums">{units} print{units === 1 ? '' : 's'}{locked && order ? <span className="text-sm font-normal text-off-black/50"> of {order.quantity}</span> : null}</span>
          </div>
          {!locked && tierCard}
        </div>
      </>
      case 'print': return <>
        {title('Which print?', 'One size and one frame for the whole order.')}
        <div className="space-y-5">
          <div>{fieldName('Size')}
            <div className="grid grid-cols-3 gap-2">{opts.sizes.map(o => choice(size === o, () => setSize(o), o, o === '12x18' ? 'Most popular' : o === '8x10' ? 'Smallest' : 'Largest', o))}</div>
          </div>
          <div>{fieldName('Frame')}
            <div className="grid sm:grid-cols-3 gap-2">{[...new Set([...opts.frames, frame])].map(o => choice(frame === o, () => setFrame(o), frameLabel(opts.frameLabels, o), o === 'Unframed' ? 'Print only' : 'Framed, ready to hang', o))}</div>
          </div>
          {!newRace && (
            <div>{fieldName('Their logo on it?')}
              <div className="grid sm:grid-cols-2 gap-2">
                {choice(f.printKind === 'standard', () => setF(v => ({ ...v, printKind: 'standard' })), 'No, our standard print', 'Our race design, rendered automatically', 'standard')}
                {choice(f.printKind === 'cobranded', () => setF(v => ({ ...v, printKind: 'cobranded' })), 'Yes, co-branded', tier && !tier.cobranded ? `Starts at ${tier.cobrandedFrom} prints for a charity` : 'Their logo on the print, made by the designer', 'cobranded')}
              </div>
              {tier && !tier.cobranded && f.printKind === 'cobranded' && <p className="text-sm text-amber-800 mt-2">Co-branding starts at {tier.cobrandedFrom} prints for a charity. Only Matt can make an exception.</p>}
            </div>
          )}
        </div>
      </>
      case 'ship': return <>
        {title('Where do the prints go?')}
        <div className="grid gap-2">
          {choice(f.shipping === 'runner', () => setF(v => ({ ...v, shipping: 'runner' })), 'To each runner\'s door', 'They give us each runner\'s name and address', 'runner')}
          {choice(f.shipping === 'organization', () => setF(v => ({ ...v, shipping: 'organization' })), `All to ${f.partnerName.trim() || 'the organization'}`, 'One address; they give us names only', 'organization')}
        </div>
        {f.shipping === 'organization' && (
          <div className="mt-4">
            <div className="flex items-center justify-between">{fieldName('Ship everything to')}{addrOk(billing) && <button type="button" onClick={() => setShipTo({ ...billing })} className="text-sm text-[#4600D6] hover:underline">Same as billing</button>}</div>
            <AddressFields value={shipTo} onChange={setShipTo} />
          </div>
        )}
        <p className="text-sm text-off-black/50 mt-4">Shipping is free either way.</p>
      </>
      case 'price': return <>
        {title('What price did you agree?', tier ? `A tier ${tier.tier} charity gets ${tier.discountPercent}% off. That is filled in for you.` : 'Pick how the discount works.')}
        <div className="grid sm:grid-cols-2 gap-2">
          {choice(f.discountKind === 'percent', () => setF(v => ({ ...v, discountKind: 'percent', discountPercent: v.discountPercent || (tier ? String(tier.discountPercent) : '') })), 'Percent off', tier ? `${tier.discountPercent}% for this tier` : 'Off our store price', 'percent')}
          {choice(f.discountKind === 'price', () => setF(v => ({ ...v, discountKind: 'price' })), 'A price we quoted', 'A set price per print', 'price')}
          {choice(f.discountKind === 'amount', () => setF(v => ({ ...v, discountKind: 'amount' })), 'Dollars off', 'Off the whole order', 'amount')}
          {choice(!f.discountKind, () => setF(v => ({ ...v, discountKind: '' })), 'No discount', 'Our store price', 'none')}
        </div>
        <div className="mt-4 space-y-4">
          {f.discountKind === 'percent' && <label className="block max-w-[200px]">{fieldName('Percent off')}<div className="relative"><input value={f.discountPercent} onChange={e => setF(v => ({ ...v, discountPercent: e.target.value.replace(/\D/g, '').slice(0, 3) }))} inputMode="numeric" className={`${big} pr-8`} /><span className="absolute right-3 top-1/2 -translate-y-1/2 text-off-black/50">%</span></div></label>}
          {f.discountKind === 'price' && <label className="block max-w-[200px]">{fieldName('Price per print')}<div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-off-black/50">$</span><input value={f.unitPriceDollars} onChange={e => setF(v => ({ ...v, unitPriceDollars: e.target.value.replace(/[^\d.]/g, '') }))} inputMode="decimal" placeholder="112" className={`${big} pl-7`} /></div></label>}
          {f.discountKind === 'amount' && <label className="block max-w-[200px]">{fieldName('Dollars off')}<div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-off-black/50">$</span><input value={f.discountDollars} onChange={e => setF(v => ({ ...v, discountDollars: e.target.value.replace(/[^\d.]/g, '') }))} inputMode="decimal" className={`${big} pl-7`} /></div></label>}
          {f.discountKind && <label className="block">{fieldName('Why', f.discountKind === 'price' ? '(the quote, and when)' : '(optional, only we see this)')}<input value={f.discountNote} onChange={set('discountNote')} placeholder={f.discountKind === 'price' ? 'Quoted $112 framed in October, before the price change' : 'Charity program'} className={big} /></label>}
          <p className="text-sm text-off-black/50">The invoice just says "Bulk discount". {opts.maxDiscountPercent ? `${opts.maxDiscountPercent}% off is the most you can give; a price we already quoted can go a little past it. Past that, Matt builds the invoice.` : ''} You see the exact total before anything is sent.</p>
        </div>
      </>
      case 'review': {
        const section = (k: StepKey, head: string, body: React.ReactNode) => (
          <div key={k} className="flex items-start justify-between gap-4 py-3 border-b border-border-gray last:border-b-0">
            <div className="min-w-0"><div className="text-xs font-semibold text-off-black/45 mb-0.5">{head}</div><div className="text-sm text-off-black">{body}</div></div>
            {editable(k) && <button type="button" onClick={() => change(k)} className="shrink-0 text-sm font-medium text-[#4600D6] hover:underline">Change</button>}
          </div>
        )
        return <>
          {title(order ? `Review ${order.number}` : 'Review the order', order ? (locked ? 'The invoice has gone out, so the price stands. You can still move prints between races, the ship date and the notes.' : 'Change any section, then save.') : 'Check it against what they asked for. Nothing is sent to them yet.')}
          <div className="rounded-lg border border-border-gray px-4">
            {section('who', 'For', pt?.label || 'Not set')}
            {section('org', 'Contact', <>{f.partnerName || <span className="text-red-600">No name</span>}<br /><span className="text-off-black/60">{f.contactName}{f.contactEmail ? ` · ${f.contactEmail}` : ''}</span><br /><span className={addrOk(billing) ? 'text-off-black/60' : 'text-amber-700'}>{addrOk(billing) ? addrText(billing) : 'No billing address yet: needed before the invoice'}</span></>)}
            {section('races', `Races · ${units} prints`, <ul className="space-y-0.5">{raceRows.map((l, i) => <li key={i}><span className="tabular-nums font-semibold">{l.quantity}</span> · {l.tbd ? 'To be decided' : `${l.raceName} ${l.raceYear}`}{l.eventNote ? <span className="text-off-black/50"> ({l.eventNote})</span> : null}</li>)}</ul>)}
            {section('print', 'Print', `${size} · ${frameName} · ${newRace ? 'new race design' : f.printKind === 'cobranded' ? 'their logo on it' : 'standard print'}`)}
            {section('ship', 'Shipping', f.shipping === 'organization' ? `All to ${f.partnerName}${addrOk(shipTo) ? `, ${addrText(shipTo)}` : ''}` : 'To each runner\'s door, free')}
            {canInvoice && section('price', 'Price', <>{discountText}{f.discountNote ? <span className="text-off-black/50"> · {f.discountNote}</span> : null}</>)}
          </div>
          {!locked && tier && <div className="mt-4">{tierCard}</div>}
          <div className="grid sm:grid-cols-2 gap-3 mt-5">
            <label className="block">{fieldName('Ship date', '(optional)')}<input type="date" value={due} onChange={e => setDue(e.target.value)} className={big} /><span className="block text-xs text-off-black/45 mt-1">Leave it blank: each race ships after its race day.</span></label>
            <label className="block">{fieldName('Notes', '(only we see these)')}<textarea value={f.notes} onChange={set('notes')} rows={3} placeholder="Other races they might add next year" className={`${inputBase} w-full text-base`} /></label>
          </div>
        </>
      }
    }
  })()

  return (
    <div className="fixed inset-0 z-50 bg-off-black/60 flex items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <form onSubmit={e => { e.preventDefault(); if (step === 'review') save(); else next() }} onClick={e => e.stopPropagation()}
        className="bg-white sm:rounded-xl shadow-xl w-full max-w-2xl h-[100dvh] sm:h-[min(760px,calc(100dvh-2rem))] flex flex-col overflow-hidden">
        {/* The steps, as on the store's form. */}
        <div className="px-5 sm:px-6 pt-4 pb-3 border-b border-border-gray shrink-0">
          <div className="flex items-center justify-between mb-3">
            <span className="text-sm font-semibold text-off-black">{order ? `Edit ${order.number}` : 'New bulk order'}{pt && <span className="font-normal text-off-black/50"> · {pt.label}</span>}</span>
            <button type="button" onClick={onClose} className={btnGhost} aria-label="Close"><X className="w-4 h-4" /></button>
          </div>
          <div className="flex gap-1.5" role="list">
            {steps.map((k, i) => (
              <div key={k} role="listitem" className="flex-1 min-w-0" aria-current={k === step ? 'step' : undefined}>
                <div className={`h-1 rounded-full ${i <= at ? 'bg-off-black' : 'bg-border-gray'}`} />
                <div className={`hidden sm:block text-center text-xs mt-1.5 truncate ${k === step ? 'font-semibold text-off-black' : 'text-off-black/45'}`}>{STEP_LABEL[k]}</div>
              </div>
            ))}
          </div>
        </div>
        <div ref={bodyRef} className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-6 py-6">{page}</div>
        <div className="px-5 sm:px-6 py-4 border-t border-border-gray shrink-0 bg-white">
          {problem && <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2 mb-3">{problem}</p>}
          <div className="flex gap-3">
            <button type="button" onClick={back} className="w-14 shrink-0 inline-flex items-center justify-center rounded-lg border border-border-gray text-off-black/70 hover:bg-subtle-gray" aria-label={fromReview && step !== 'review' ? 'Back to review' : at > 0 ? 'Back' : 'Cancel'}><ChevronLeft className="w-5 h-5" /></button>
            {step === 'who' && !fromReview
              ? <div className="flex-1 min-h-[52px] flex items-center text-sm text-off-black/50">Pick one to continue</div>
              : <button type="submit" disabled={busy} className="flex-1 min-h-[52px] inline-flex items-center justify-center gap-2 rounded-lg bg-[#4600D6] hover:bg-[#3A00B0] text-white text-base font-bold transition-colors disabled:opacity-60">
                  {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : step === 'review' ? (order ? 'Save changes' : 'Create bulk order') : fromReview ? 'Back to review' : 'Continue'}
                </button>}
          </div>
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
