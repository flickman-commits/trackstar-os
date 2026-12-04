import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Plus, Loader2, Copy, ExternalLink, RefreshCw, FlaskConical,
  CheckCircle2, ChevronLeft, ChevronDown, ChevronUp, Trash2, Pencil, RotateCcw,
} from 'lucide-react'
import { toast } from 'sonner'
import { apiFetch } from '@/lib/api'
import { btnPrimary, btnSecondary, btnGhost, inputBase } from '@/lib/ui'
import { useArmed } from '@/lib/useArmed'
import { useAuth } from '@/lib/auth'
import AssigneePicker, { Avatar, type Teammate } from '@/components/AssigneePicker'
import { OrderModal, InvoiceCard, ProductionFile, type Billing } from '@/components/bulk/BillingPanels'
import { CharitySteps } from '@/components/bulk/CharitySteps'
import StatusPill from '@/components/orders/StatusPill'
import { RefundModal, RefundsCard } from '@/components/bulk/BulkRefunds'
import { useRefunds } from '@/lib/bulkRefunds'

const API_BASE = import.meta.env.VITE_API_URL || ''

/**
 * Bulk partner orders: a prepaid run of prints for one race, or spread over
 * several (each race with its own runner list and names-due date).
 *
 * The list is sorted by due date because that is the question Eli has: what
 * is next. The detail is one long page rather than a modal: a readiness
 * strip, the production file so nobody prints from the wrong artwork, the
 * runner list, the files, and the Artelo sheet at the bottom. Runners are
 * ordinary orders; clicking one opens the normal order modal.
 */

export interface BulkRunner {
  id: string
  orderNumber: string
  lineItemIndex: number
  runnerName: string
  /** The race this runner ran: the order's, or one of several. */
  raceName?: string | null
  raceYear?: number | null
  email: string | null
  address: { line1: string; line2: string; city: string; state: string; zip: string; country: string } | null
  addressComplete: boolean
  fileUrl: string | null
  researched: boolean
  researchStatus: string | null
  bib: string | null
  time: string | null
  pace: string | null
  eventType: string | null
  completed: boolean
  /** Where the runner's own Artelo order stands (server/domain/bulk/send.js). */
  send: { state: 'sent' | 'queued' | 'held' | 'error' | 'not_ready' | 'ready'; at?: string | null; url?: string | null; reason?: string | null } | null
  /** The newest render of their print (queued | rendering | done | failed; review pending | approved | rejected). */
  print?: { status: string; review: string; version: number } | null
}

const PARTNER_LABEL = { race: 'Race partner', charity: 'Charity partner', corporate: 'Corporate partner' } as const

export interface BulkOrder {
  id: string
  /** Runners who did not finish (bulk/dnf.js): off the list and the print count. */
  dnf?: { id: string; orderNumber: string; runnerName: string; at: string; by: string | null }[]
  number: string
  partnerName: string
  raceName: string
  raceYear: number
  /** Set once the prints are spread over several races; raceName and raceYear are then the first. */
  races?: { raceName: string | null; raceYear: number | null; quantity: number }[] | null
  quantity: number
  frameType: string
  productSize: string
  stripeInvoiceUrl: string | null
  shopifyOrderId?: string | null
  shopifyOrderName?: string | null
  shopifyOrderUrl?: string | null
  paidAt: string | null
  productionFileUrl: string | null
  previewImageUrl: string | null
  raceDate: string | null
  dueDate: string | null
  status: string
  submittedAt: string | null
  intakeToken: string
  runnerToken: string
  intakeNote: string | null
  notes: string | null
  partnerOrderId: string | null
  /** Standard (our race design) or co-branded (theirs), and the events sold (an internal note). */
  printKind?: 'standard' | 'cobranded'
  /** Who is buying: a race, a charity team or a company. Null on older orders. */
  partnerType?: 'race' | 'charity' | 'corporate' | null
  events?: string | null
  /** Onboarding steps ticked by hand (CharitySteps): { key: ISO date }. */
  steps?: Record<string, string> | null
  /** not_sent / sent / paid (billing.js paymentStatus). */
  paymentStatus?: 'not_sent' | 'sent' | 'paid'
  eventType?: string | null
  /** Who runs it; new ones go to the bulk default in Order Assignment. */
  assigneeId: string | null
  progress: { total: number; withAddress: number; researched: number; found: number; files: number; completed: number; sent: number; queued: number; stuck: number; held: number }
  runners?: BulkRunner[]
  readiness?: {
    paid: boolean
    raceDate: { ok: boolean; date: string | null }
    scraper: { ok: boolean; configured: boolean; yearConfigured: boolean; health: { status: string; checkedAt: string; detail: string | null } | null }
    design: { ok: boolean; status: string | null; approvedImageUrl: string | null }
    runners: { total: number; withAddress: number; ok: boolean }
  }
}

const STATUS_LABEL: Record<string, string> = {
  collecting: 'Collecting Info',
  fulfillment: 'Fulfillment',
  submitted: 'All sent to Artelo',
}
/** Same treatment as the order modal's design status: an icon, a tint, and the stages above it. */
const STATUS_STYLE: Record<string, { dot: string; color: string; bg: string; border: string }> = {
  collecting: { dot: 'bg-off-black/30', color: 'text-off-black/70', bg: 'bg-off-black/5', border: 'border-border-gray' },
  fulfillment: { dot: 'bg-blue-500', color: 'text-blue-700', bg: 'bg-blue-50', border: 'border-blue-200' },
  submitted: { dot: 'bg-emerald-500', color: 'text-emerald-700', bg: 'bg-emerald-50', border: 'border-emerald-200' },
}
// Where the invoice stands (server/domain/bulk/billing.js paymentStatus); Shopify moves it on its own.
const PAYMENT: Record<string, { label: string; dot: string; color: string; bg: string }> = {
  not_sent: { label: 'Invoice not sent', dot: 'bg-off-black/30', color: 'text-off-black/70', bg: 'bg-off-black/5' },
  sent: { label: 'Invoice sent', dot: 'bg-amber-500', color: 'text-amber-700', bg: 'bg-amber-50' },
  paid: { label: 'Paid', dot: 'bg-emerald-500', color: 'text-emerald-700', bg: 'bg-emerald-50' },
}
const STAGES: { key: string; label: string }[] = [
  { key: 'collecting', label: 'Collecting Info' },
  { key: 'fulfillment', label: 'Fulfillment' },
  { key: 'submitted', label: 'All sent to Artelo' },
]

function fmtDate(s?: string | null) {
  return s ? new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''
}
function daysUntil(s?: string | null) {
  if (!s) return null
  return Math.round((new Date(s).getTime() - Date.now()) / 86400000)
}

async function api<T>(body: Record<string, unknown>): Promise<T> {
  const res = await apiFetch(`${API_BASE}/api/bulk`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || 'Request failed')
  return data as T
}

function copyText(text: string, what = 'Copied') {
  navigator.clipboard.writeText(text).then(() => toast.success(what)).catch(() => {
    const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'
    document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta); toast.success(what)
  })
}

// ─── List ──────────────────────────────────────────────────────────────────

/** A status chip in the order modal's badge style. */
function Chip({ tone, children, onClick, title }: { tone: 'green' | 'amber' | 'red' | 'gray'; children: React.ReactNode; onClick?: () => void; title?: string }) {
  const cls = tone === 'green' ? 'bg-green-50 text-green-700 border-green-200'
    : tone === 'amber' ? 'bg-amber-50 text-amber-700 border-amber-200'
    : tone === 'red' ? 'bg-red-50 text-red-700 border-red-200'
    : 'bg-subtle-gray text-off-black/60 border-border-gray'
  const base = `inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-semibold ${cls}`
  if (onClick) return <button type="button" onClick={onClick} title={title} className={`${base} hover:opacity-80`}>{children}</button>
  return <span className={base} title={title}>{children}</span>
}

export default function BulkView({ onOpenRunner, refreshRunners, onCount, toolbar, search = '', creating = false, onCreatingChange, team = [], meId, openNumber, onSelect }: {
  /** The open bulk order's number, from the address (/bulk/BULK-0001); null shows the list. */
  openNumber?: string | null
  /** Open a bulk order (or go back to the list with null); the dashboard puts it in the address. */
  onSelect: (number: string | null) => void
  /** The team, for the Assignee column and picker. */
  team?: Teammate[]
  meId?: string | null
  /** The dashboard's shared search toolbar, shown at the top of the card. */
  toolbar?: React.ReactNode
  search?: string
  /** The New Bulk Order button lives in the page header; it drives this. */
  creating?: boolean
  onCreatingChange?: (open: boolean) => void
  /** Open a runner in the ordinary order modal. */
  /** Open a runner's order. */
  onOpenRunner: (orderNumber: string) => void
  /** Ask the dashboard to reload its bulk-runner orders so the modal has fresh data. */
  refreshRunners: () => void
  /** How many bulk orders exist, for the header badge. */
  onCount?: (n: number) => void
}) {
  const [list, setList] = useState<BulkOrder[] | null>(null)
  const setCreating = (v: boolean) => onCreatingChange?.(v)
  const q = search.trim().toLowerCase()
  const shown = useMemo(() => !list || !q ? list : list.filter(b => [b.number, b.partnerName, b.raceName, b.eventType, String(b.raceYear)].some(v => String(v || '').toLowerCase().includes(q))), [list, q])

  const load = useCallback(async () => {
    try {
      const res = await apiFetch(`${API_BASE}/api/bulk`)
      const data = await res.json()
      setList(data.bulkOrders || [])
      onCount?.((data.bulkOrders || []).length)
    } catch { toast.error('Could not load bulk orders') }
  }, [onCount])
  useEffect(() => { load() }, [load])

  if (openNumber) {
    const selectedId = list?.find(b => b.number.toLowerCase() === openNumber.toLowerCase())?.id
    if (!list) return <div className="flex items-center justify-center py-16 text-off-black/40"><Loader2 className="w-5 h-5 animate-spin" /></div>
    if (!selectedId) return <div className="bg-white border border-border-gray rounded-md text-center py-16 text-sm text-off-black/50">Bulk order {openNumber} was not found. <button onClick={() => onSelect(null)} className="text-[#4600D6] hover:underline">Back to bulk orders</button></div>
    return <BulkDetail key={selectedId} id={selectedId} onBack={() => { onSelect(null); load() }} onOpenRunner={onOpenRunner} refreshRunners={refreshRunners} team={team} meId={meId} />
  }

  return (
    <div className="bg-white border border-border-gray rounded-md overflow-hidden flex-1 flex flex-col min-h-0">
      {toolbar}
      <div className="flex-1 overflow-y-auto">
        {list === null ? (
          <div className="flex items-center justify-center py-16 text-off-black/40"><Loader2 className="w-5 h-5 animate-spin" /></div>
        ) : !shown || shown.length === 0 ? (
          <div className="text-center py-16 text-off-black/40 text-sm">No bulk orders yet.</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-subtle-gray text-[11px] uppercase tracking-wider text-off-black/50">
              <tr>
                <th className="text-left px-4 py-2.5 font-semibold">Order</th>
                <th className="text-left px-3 py-2.5 font-semibold">Partner</th>
                <th className="text-left px-3 py-2.5 font-semibold">Race</th>
                <th className="text-left px-3 py-2.5 font-semibold">Ships</th>
                <th className="text-left px-3 py-2.5 font-semibold">Payment</th>
                <th className="text-left px-3 py-2.5 font-semibold">Assignee</th>
                <th className="text-left px-3 py-2.5 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody>
              {shown!.map(b => {
                const d = daysUntil(b.dueDate)
                const st = STATUS_STYLE[b.status] || STATUS_STYLE.collecting
                return (
                  <tr key={b.id} onClick={() => onSelect(b.number)} className="border-t border-border-gray/70 hover:bg-subtle-gray cursor-pointer">
                    <td className="px-4 py-3 font-mono text-[12px] text-off-black/70">{b.number}</td>
                    <td className="px-3 py-3"><div className="font-semibold text-off-black">{b.partnerName}</div>{b.partnerType && <div className="text-[11px] text-off-black/50">{PARTNER_LABEL[b.partnerType]}</div>}</td>
                    <td className="px-3 py-3 text-off-black/80">{b.raceName} <span className="text-off-black/45">{b.raceYear}</span>{(b.races?.filter(x => x.raceName).length || 0) > 1 && <span className="ml-1.5 text-xs font-medium text-off-black/60">+{b.races!.filter(x => x.raceName).length - 1} more</span>}{b.eventType && b.eventType !== 'Marathon' && <span className="ml-1.5 text-xs font-medium text-off-black/60">{b.eventType}</span>}</td>
                    <td className="px-3 py-3">
                      {b.dueDate ? (
                        <span className={d !== null && d < 0 ? 'text-red-600 font-semibold' : d !== null && d <= 3 ? 'text-amber-700 font-semibold' : 'text-off-black/80'}>
                          {fmtDate(b.dueDate)}{d !== null && d < 0 ? ` · ${-d}d late` : ''}
                        </span>
                      ) : <span className="text-off-black/40">No race date</span>}
                    </td>
                    <td className="px-3 py-3">
                      <span className="inline-flex items-center gap-1.5">
                        {(() => { const p = PAYMENT[b.paymentStatus || (b.paidAt ? 'paid' : 'not_sent')]; return <StatusPill size="xs" label={p.label} dot={p.dot} color={p.color} bg={p.bg} /> })()}
                        {b.shopifyOrderName && <span className="text-[11px] text-off-black/45">{b.shopifyOrderName}</span>}
                      </span>
                    </td>
                    <td className="px-3 py-3">{(() => {
                      const u = team.find(t => t.id === b.assigneeId)
                      return u
                        ? <span className="inline-flex items-center gap-1.5 text-sm text-off-black whitespace-nowrap"><Avatar user={u} size={20} />{u.firstName}</span>
                        : <span className="text-sm text-off-black/40">Unassigned</span>
                    })()}</td>
                    <td className="px-3 py-3"><StatusPill size="xs" label={STATUS_LABEL[b.status] || b.status} dot={st.dot} color={st.color} bg={st.bg} /></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
      {creating && <OrderModal onClose={() => setCreating(false)} onCreated={order => { setCreating(false); load().then(() => onSelect(order.number)) }} />}
    </div>
  )
}

// ─── Detail ────────────────────────────────────────────────────────────────

function BulkDetail({ id, onBack, onOpenRunner, refreshRunners, team, meId }: { id: string; onBack: () => void; onOpenRunner: (n: string) => void; refreshRunners: () => void; team: Teammate[]; meId?: string | null }) {
  const [b, setB] = useState<BulkOrder | null>(null)
  const [intakeText, setIntakeText] = useState('')
  const [intakeOpen, setIntakeOpen] = useState(false)
  const [intakeProblems, setIntakeProblems] = useState<string[]>([])
  // Which of the order's races the pasted runners ran (asked only when there are several).
  const [intakeRace, setIntakeRace] = useState('')
  const [researching, setResearching] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [intakeLinkOpen, setIntakeLinkOpen] = useState(false)
  // The order's billing record: customer, terms, invoice, and a co-branded file's check.
  const [billing, setBilling] = useState<Billing | null>(null)
  const [editingOrder, setEditingOrder] = useState(false)
  const { arm, isArmed } = useArmed()
  const { isAdmin } = useAuth()
  // Refunds (bulk/BulkRefunds.tsx): the dialog, and the card of those asked for.
  const refunds = useRefunds(id)
  const [refundOpen, setRefundOpen] = useState(false)

  const load = useCallback(async () => {
    const res = await apiFetch(`${API_BASE}/api/bulk?id=${id}`)
    const data = await res.json()
    if (!res.ok) { toast.error(data.error || 'Not found'); onBack(); return }
    setB(data.bulkOrder)
    const d = await apiFetch(`${API_BASE}/api/bulk/billing?id=${encodeURIComponent(id)}`).then(r => r.json()).catch(() => null)
    setBilling(d?.order || null)
  }, [id, onBack])
  useEffect(() => { load() }, [load])

  const act = async (body: Record<string, unknown>, ok?: string) => {
    try {
      const out = await api<{ bulkOrder: BulkOrder }>({ id, ...body })
      if (out.bulkOrder) setB(out.bulkOrder)
      if (ok) toast.success(ok)
      return out
    } catch (err) { toast.error((err as Error).message); return null }
  }
  const update = (fields: Record<string, unknown>) => act({ action: 'update', ...fields })
  // A runner marked DNF by mistake (or who did finish): back on the list, open again.
  const undoDnf = async (orderNumber: string) => {
    try {
      const res = await apiFetch(`${API_BASE}/api/bulk/dnf`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderNumber, undo: true }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not put them back')
      toast.success(`${data.runnerName || 'Runner'} is back on the list`)
      await load(); refunds.load(); refreshRunners()
    } catch (err) { toast.error((err as Error).message) }
  }

  // An order that fell through; its unpaid Shopify draft goes with it.
  const remove = async () => {
    if (!arm('delete')) return
    const out = await act({ action: 'delete' }) as { number: string; draftLeft: string | null } | null
    if (!out) return
    toast.success(`Deleted ${out.number}`)
    if (out.draftLeft) toast.warning(`Shopify draft ${out.draftLeft} is still there. Delete it in Shopify.`)
    refreshRunners()
    onBack()
  }

  // The order's races (billing.lines): one, or several with prints still to be decided.
  const raceLines = (billing?.lines || []).filter(l => l.raceName)
  const several = raceLines.length > 1
  const undecided = (billing?.lines || []).filter(l => !l.raceName).reduce((n, l) => n + l.quantity, 0)
  const raceTitle = several ? `${raceLines.length} races` : b ? `${b.raceName} ${b.raceYear}` : ''

  const runIntake = async () => {
    const line = raceLines.length > 1 ? raceLines.find(l => `${l.raceName} ${l.raceYear}` === intakeRace) : null
    if (raceLines.length > 1 && !line) { toast.error('Choose which race these runners ran'); return }
    const out = await act({ action: 'intake', text: intakeText, ...(line ? { race: { raceName: line.raceName, raceYear: line.raceYear } } : {}) }) as { added: number; skipped: number; problems: string[] } | null
    if (!out) return
    setIntakeProblems(out.problems || [])
    toast.success(`${out.added} added${out.skipped ? `, ${out.skipped} already on the list` : ''}`)
    if (!out.problems?.length) { setIntakeText(''); setIntakeOpen(false) }
    refreshRunners()
  }

  const researchAll = async () => {
    setResearching(true)
    try {
      let remaining = 1
      let total = 0
      while (remaining > 0) {
        const out = await api<{ done: { status: string }[]; remaining: number; bulkOrder: BulkOrder }>({ id, action: 'research', limit: 3 })
        total += out.done.length
        remaining = out.remaining
        setB(out.bulkOrder)
        if (out.done.length === 0) break
      }
      toast.success(`Researched ${total} runner${total === 1 ? '' : 's'}`)
      refreshRunners()
    } catch (err) { toast.error((err as Error).message) } finally { setResearching(false) }
  }

  const intakeLink = useMemo(() => (b ? `${window.location.origin}/intake/${b.intakeToken}` : ''), [b])
  const runnerLink = useMemo(() => (b ? `${window.location.origin}/runner/${b.runnerToken}` : ''), [b])

  if (!b) return <div className="flex items-center justify-center py-16 text-off-black/40"><Loader2 className="w-5 h-5 animate-spin" /></div>
  const r = b.readiness!
  const runners = b.runners || []
  const d = daysUntil(b.dueDate)
  const st = STATUS_STYLE[b.status] || STATUS_STYLE.collecting
  const canResearch = r.paid && runners.length > 0 && (several || r.scraper.ok)
  const allResearched = runners.length > 0 && runners.every(x => x.researched)
  const collecting = b.status === 'collecting'
  const fulfilling = b.status === 'fulfillment'
  const submitted = b.status === 'submitted'
  const deleteWarning = `Click again: deletes ${b.number}${runners.length ? ` and its ${runners.length} runners` : ''}${billing?.shopifyDraftName ? ` and Shopify draft ${billing.shopifyDraftName}` : ''}`

  // ── Cards, so the status decides the order rather than the markup ──
  const intakeCard = (
    <div className="bg-white border border-border-gray rounded-md p-4">
      {!collecting && (
        <button onClick={() => setIntakeLinkOpen(o => !o)} className="w-full flex items-center justify-between text-left -my-1">
          <span className="text-xs font-semibold uppercase tracking-tight text-off-black/60">Partner intake link</span>
          {intakeLinkOpen ? <ChevronUp className="w-4 h-4 text-off-black/40" /> : <ChevronDown className="w-4 h-4 text-off-black/40" />}
        </button>
      )}
      {(collecting || intakeLinkOpen) && <div className={collecting ? '' : 'mt-3'}>
      <div className="flex flex-col md:flex-row md:items-center gap-3">
        <div className="flex-1 min-w-0">
          {collecting && <div className="text-[11px] font-semibold text-[#4600D6] uppercase tracking-wider">Partner intake link</div>}
          <p className="text-sm text-off-black/70 mt-0.5">Send this to {b.partnerName}. They enter each runner's name and shipping address and the list fills in here.</p>
          <div className="mt-2 font-mono text-[12px] text-off-black/60 truncate">{intakeLink}</div>
        </div>
        <div className="flex gap-1.5 shrink-0">
          <button onClick={() => copyText(intakeLink, 'Intake link copied')} className={btnPrimary}><Copy className="w-4 h-4" /> Copy link</button>
          <a href={intakeLink} target="_blank" rel="noopener noreferrer" className={btnSecondary} title="Open"><ExternalLink className="w-3.5 h-3.5" /></a>
          <button onClick={() => { if (arm('rotate-link')) act({ action: 'new-intake-link' }, 'New link made') }} className={btnGhost} title="Make a new link (the old one stops working)"><RefreshCw className="w-3.5 h-3.5" />{isArmed('rotate-link') && ' Click again: the old link stops working'}</button>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-off-black/60">
        <span>Runner self-serve link, for the partner to forward to their team:</span>
        <code className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-subtle-gray truncate max-w-[360px]">{runnerLink}</code>
        <button onClick={() => copyText(runnerLink, 'Runner link copied')} className={btnGhost}><Copy className="w-3.5 h-3.5" /> Copy</button>
      </div>
      <input value={b.intakeNote || ''} onChange={e => setB({ ...b, intakeNote: e.target.value })} onBlur={e => update({ intakeNote: e.target.value })} placeholder="Note shown to the partner and runners on those pages (optional)" className={`${inputBase} w-full mt-3 text-xs`} />
      </div>}
    </div>
  )

  // Each runner's print renders (render worker) from the race design, or for a
  // co-branded order from its uploaded file, is approved in their order, and
  // its PDF becomes that runner's file for the Artelo sheet.
  const standardCard = (
    <div className="bg-white border border-border-gray rounded-md p-4">
      <div className="text-[11px] font-semibold text-off-black/50 uppercase tracking-wider">{b.printKind === 'cobranded' ? 'Co-branded prints' : 'Standard prints'}</div>
      <div className="text-lg font-bold text-off-black leading-tight mt-0.5">{raceTitle}{!several && b.eventType && b.eventType !== 'Marathon' ? ` · ${b.eventType}` : ''}</div>
      <p className="text-xs text-off-black/60 mt-1">Each runner's print renders from {b.printKind === 'cobranded' ? 'the uploaded co-branded file' : 'the race design'} once they are researched. Open a runner to approve their design; an approved print goes straight to Artelo production, no hold.</p>
      <div className="flex flex-wrap items-center gap-1.5 mt-2">
        <span className="inline-flex items-center px-2 py-1 bg-white border border-border-gray rounded text-xs font-semibold text-off-black">{b.productSize}</span>
        <span className="inline-flex items-center px-2 py-1 bg-white border border-border-gray rounded text-xs font-semibold text-off-black">{b.frameType}</span>
      </div>
    </div>
  )

  // An order spread over several races: each with its prints, its date, and when its names are due.
  const racesCard = (
    <div className="bg-white border border-border-gray rounded-md">
      <div className="px-4 py-3 border-b border-border-gray flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold uppercase tracking-tight">Races</h3>
        <span className="text-xs text-off-black/50 tabular-nums">{runners.length} of {b.quantity} prints have a runner</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-subtle-gray text-[11px] uppercase tracking-wider text-off-black/50">
            <tr><th className="text-left pl-4 pr-3 py-2 font-semibold">Race</th><th className="text-left px-3 py-2 font-semibold">Race day</th><th className="text-left px-3 py-2 font-semibold">Names due</th><th className="text-right pl-3 pr-4 py-2 font-semibold">Runners</th></tr>
          </thead>
          <tbody>
            {raceLines.map(l => {
              const late = l.namesDue && l.entered < l.quantity && new Date(l.namesDue).getTime() < Date.now() && l.raceDate && new Date(l.raceDate).getTime() > Date.now()
              return (
                <tr key={`${l.raceName} ${l.raceYear}`} className="border-t border-border-gray/70">
                  <td className="pl-4 pr-3 py-2.5 font-medium text-off-black">{l.raceName} {l.raceYear}{l.events ? <span className="block text-[11px] font-normal text-off-black/45">{l.events}</span> : null}</td>
                  <td className="px-3 py-2.5 text-xs text-off-black/70 whitespace-nowrap">{l.raceDate ? fmtDate(l.raceDate) : 'Not set'}</td>
                  <td className={`px-3 py-2.5 text-xs whitespace-nowrap ${late ? 'text-red-600 font-semibold' : 'text-off-black/70'}`}>{l.namesDue ? fmtDate(l.namesDue) : ''}</td>
                  <td className="pl-3 pr-4 py-2.5 text-right tabular-nums whitespace-nowrap"><span className={l.entered >= l.quantity ? 'text-emerald-700 font-semibold' : 'text-off-black'}>{l.entered}</span><span className="text-off-black/45"> of {l.quantity}</span></td>
                </tr>
              )
            })}
            {undecided > 0 && (
              <tr className="border-t border-border-gray/70 bg-subtle-gray/50">
                <td className="pl-4 pr-3 py-2.5 text-off-black/70" colSpan={3}>To be decided <span className="text-xs text-off-black/45">paid for, not given to a race yet. Edit order to move them to a race.</span></td>
                <td className="pl-3 pr-4 py-2.5 text-right tabular-nums text-off-black/70">{undecided}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )

  const productionCard = standardCard
  const runnersCard = (
    <div className="bg-white border border-border-gray rounded-md">
      <div className="p-3 md:p-4 border-b border-border-gray flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <h3 className="text-sm font-semibold uppercase tracking-tight">Runners</h3>
          <span className="text-xs text-off-black/50 tabular-nums">
            {runners.length}{b.quantity ? ` of ${b.quantity}` : ''}
            {fulfilling || submitted ? ` · ${b.progress.found} found · ${b.progress.files} files · ${b.progress.completed} done` : b.progress.withAddress < runners.length ? ` · ${runners.length - b.progress.withAddress} missing an address` : ''}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {!submitted && <button onClick={() => setIntakeOpen(o => !o)} className={btnSecondary}><Plus className="w-3.5 h-3.5" /> Add runners</button>}
          {/* Also while names are still coming in: whoever is on the list can be researched once the race is run. */}
          {!submitted && r.paid && (
            <button onClick={researchAll} disabled={!canResearch || researching || allResearched} className={btnPrimary} title={!r.paid ? 'Mark paid first' : !r.scraper.ok ? 'Scraper is not ready' : allResearched ? 'Everyone is researched' : 'Research every runner without results'}>
              {researching ? <Loader2 className="w-4 h-4 animate-spin" /> : <FlaskConical className="w-4 h-4" />} {researching ? 'Researching…' : `Research ${runners.filter(x => !x.researched).length || 'all'}`}
            </button>
          )}
        </div>
      </div>

      {intakeOpen && (
        <div className="p-3 md:p-4 border-b border-border-gray bg-subtle-gray space-y-2">
          {several && (
            <select value={intakeRace} onChange={e => setIntakeRace(e.target.value)} className={`${inputBase} w-full md:w-auto`} aria-label="Race these runners ran">
              <option value="">Which race did these runners run?</option>
              {raceLines.map(l => <option key={`${l.raceName} ${l.raceYear}`} value={`${l.raceName} ${l.raceYear}`}>{l.raceName} {l.raceYear} · {l.entered} of {l.quantity} in</option>)}
            </select>
          )}
          <p className="text-xs text-off-black/60">Paste a CSV with a header row (First Name, Last Name, Address, Address 2, City, State, Zip, Country, Email), or one name per line to add addresses later.</p>
          <textarea value={intakeText} onChange={e => setIntakeText(e.target.value)} rows={6} className={`${inputBase} w-full font-mono text-xs`} placeholder={'First Name,Last Name,Address,City,State,Zip\nJane,Doe,1 Main St,Brooklyn,NY,11201'} />
          {intakeProblems.length > 0 && (
            <ul className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-2 space-y-0.5 max-h-32 overflow-y-auto">{intakeProblems.map((p, i) => <li key={i}>{p}</li>)}</ul>
          )}
          <div className="flex gap-2 justify-end"><button onClick={() => { setIntakeOpen(false); setIntakeProblems([]) }} className={btnGhost}>Cancel</button><button onClick={runIntake} disabled={!intakeText.trim()} className={btnPrimary}>Add to list</button></div>
        </div>
      )}

      {runners.length === 0 ? (
        <div className="text-center py-10 text-sm text-off-black/40">No runners yet. {collecting ? 'Send the partner the intake link, or add them by hand.' : 'Add them above.'}</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-subtle-gray text-[11px] uppercase tracking-wider text-off-black/50">
              <tr>
                <th className="text-left pl-4 pr-3 py-2.5 font-semibold">Runner</th>
                {several && <th className="text-left px-3 py-2.5 font-semibold">Race</th>}
                <th className="text-left px-3 py-2.5 font-semibold">Address</th>
                {!collecting && <th className="text-left px-3 py-2.5 font-semibold">Research</th>}
                <th className="text-left px-3 py-2.5 font-semibold">Production</th>
                <th className="px-2 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {runners.map(x => (
                <RunnerRow key={x.id} r={x} compact={collecting} showRace={several}
                  onHold={() => act({ action: 'hold-runner', orderNumber: x.orderNumber }, `${x.runnerName} held`)}
                  onSendNow={() => act({ action: 'send-runner', orderNumber: x.orderNumber }, `${x.runnerName} queued to send now`)} editing={editing === x.orderNumber} removeArmed={isArmed(`remove:${x.orderNumber}`)}
                  onEdit={() => setEditing(editing === x.orderNumber ? null : x.orderNumber)}
                  onSave={async (fields) => { await act({ action: 'update-runner', orderNumber: x.orderNumber, ...fields }, 'Saved'); setEditing(null); refreshRunners() }}
                  onRemove={async () => { if (arm(`remove:${x.orderNumber}`)) { await act({ action: 'remove-runner', orderNumber: x.orderNumber }, 'Removed'); refreshRunners() } }}
                  onOpen={() => onOpenRunner(x.orderNumber)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )

  const pg = b.progress
  const notReady = runners.length - pg.sent - pg.queued - pg.stuck - pg.held
  const dnfs = b.dnf || []
  const toCome = Math.max(0, (b.quantity || 0) - runners.length - dnfs.length)
  const arteloCard = (
    <div className="bg-white border border-border-gray rounded-md p-4 space-y-3">
      <h3 className="text-sm font-semibold uppercase tracking-tight">Production status</h3>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
        <div className="rounded-md bg-emerald-50 border border-emerald-200 px-3 py-2"><p className="text-[11px] text-emerald-800">Sent to Artelo</p><p className="text-lg font-bold tabular-nums text-emerald-900">{pg.sent}</p></div>
        <div className="rounded-md bg-[#4600D6]/[0.05] border border-[#4600D6]/20 px-3 py-2"><p className="text-[11px] text-[#4600D6]">Sending</p><p className="text-lg font-bold tabular-nums text-off-black">{pg.queued}</p></div>
        <div className={`rounded-md px-3 py-2 border ${pg.stuck ? 'bg-red-50 border-red-200' : 'bg-subtle-gray border-border-gray'}`}><p className={`text-[11px] ${pg.stuck ? 'text-red-800' : 'text-off-black/60'}`}>Needs a fix</p><p className={`text-lg font-bold tabular-nums ${pg.stuck ? 'text-red-900' : 'text-off-black'}`}>{pg.stuck}{pg.held ? <span className="text-xs font-medium text-off-black/50"> · {pg.held} held</span> : null}</p></div>
        <div className="rounded-md bg-amber-50 border border-amber-200 px-3 py-2"><p className="text-[11px] text-amber-800">Not ready yet</p><p className="text-lg font-bold tabular-nums text-amber-900">{notReady}</p></div>
        <div className="rounded-md bg-subtle-gray border border-border-gray px-3 py-2" title={`Paid for ${b.quantity}, ${runners.length} names in`}><p className="text-[11px] text-off-black/60">Names still to come</p><p className="text-lg font-bold tabular-nums text-off-black">{toCome}</p></div>
      </div>
      {!r.paid && runners.length > 0 && <p className="text-xs text-amber-800">Nothing goes to Artelo until the invoice is paid.</p>}
      {b.submittedAt && <p className="text-xs text-green-700 inline-flex items-center gap-1.5"><CheckCircle2 className="w-3.5 h-3.5" /> Every paid-for print went to Artelo ({fmtDate(b.submittedAt)}).</p>}
    </div>
  )

  const pay = PAYMENT[b.paymentStatus || (r.paid ? 'paid' : 'not_sent')]
  const label = 'text-[10px] font-semibold text-off-black/40 uppercase tracking-wider mb-1.5'
  const link = 'self-start inline-flex items-center gap-1.5 text-xs font-medium text-[#4600D6] hover:underline underline-offset-2 disabled:opacity-50'
  // A status you can change from the pill itself, as on the order view.
  const pill = (p: { label: string; dot: string; color: string; bg: string }, value: string, options: [string, string][], onPick: (v: string) => void, title: string) => (
    <label className={`relative shrink-0 inline-flex items-center gap-1.5 pl-2 pr-1.5 py-0.5 rounded-full border border-border-gray text-xs font-medium whitespace-nowrap cursor-pointer ${p.bg} ${p.color}`} title={title}>
      <span className={`w-2 h-2 rounded-full ${p.dot}`} aria-hidden />{p.label}<ChevronDown className="w-3 h-3 opacity-60" />
      <select value={value} onChange={e => onPick(e.target.value)} className="absolute inset-0 opacity-0 cursor-pointer" aria-label={title}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  )

  return (
    <div className="flex-1 min-h-0 overflow-y-auto pb-6">
      <div className="bg-white border border-border-gray rounded-md">
      {/* Header, as on an order: back, the two statuses, the organization, who has it. */}
      <div className="sticky top-0 z-30 px-4 md:px-6 py-3 md:py-4 bg-white/95 backdrop-blur border-b border-border-gray rounded-t-md flex flex-wrap items-center gap-2 md:gap-3">
        <button onClick={onBack} title="Back to bulk orders" className="inline-flex items-center gap-1 -ml-1 px-1.5 py-1 text-off-black/60 hover:text-off-black hover:bg-off-black/5 rounded transition-colors">
          <ChevronLeft className="w-4 h-4" /><span className="text-sm hidden md:inline">Bulk orders</span>
        </button>
        {pill({ label: STATUS_LABEL[b.status] || b.status, ...st }, b.status, STAGES.map(x => [x.key, STATUS_LABEL[x.key]]), v => update({ status: v }), 'Production status')}
        {pill(pay, b.paymentStatus || 'not_sent', [['not_sent', 'Invoice not sent'], ['sent', 'Invoice sent'], ['paid', 'Paid']], v => act({ action: 'payment', status: v }, 'Payment updated'), 'Invoice and payment. Shopify updates it on its own.')}
        <h3 className="text-lg md:text-heading-md text-off-black leading-tight min-w-0 truncate">{b.partnerName}</h3>
        {team.length > 0 && <span className="hidden md:inline"><AssigneePicker team={team} value={b.assigneeId} meId={meId} onChange={assigneeId => update({ assigneeId })} /></span>}
      </div>

      <div className="p-4 md:p-6 flex flex-col md:grid md:grid-cols-[minmax(0,1fr)_340px] md:gap-6 md:items-start">
      <aside className="order-2 md:order-none md:col-start-2 md:row-start-1 md:sticky md:top-20 space-y-4 mt-6 md:mt-0">
        {/* What is being made, and when it ships. */}
        <div className="bg-subtle-gray border border-border-gray rounded-md p-3">
          <div className="text-[10px] font-semibold text-off-black/40 uppercase tracking-wider mb-0.5">Order Details</div>
          <h3 className="text-lg font-bold text-off-black leading-tight">
            {several ? raceTitle : <>{b.raceName}{' '}<span className="inline-flex items-center px-2 py-0.5 border rounded text-xs font-semibold align-middle bg-white border-border-gray text-off-black">{b.raceYear}</span></>}
          </h3>
          <div className="text-xs text-off-black/55 mt-0.5 font-mono">{b.number}</div>
          <div className="flex flex-wrap items-center gap-1.5 mt-2">
            {b.quantity ? <span className="inline-flex items-center px-2 py-1 bg-white border border-border-gray rounded text-xs font-semibold text-off-black">{b.quantity} prints</span> : null}
            <span className="inline-flex items-center px-2 py-1 bg-white border border-border-gray rounded text-xs font-semibold text-off-black">{b.productSize}</span>
            <span className="inline-flex items-center px-2 py-1 bg-white border border-border-gray rounded text-xs font-semibold text-off-black">{b.frameType}</span>
            <span className="inline-flex items-center px-2 py-1 bg-white border border-border-gray rounded text-xs font-semibold text-off-black">{b.printKind === 'standard' ? 'Standard' : 'Co-branded'}</span>
            {billing?.tier && <span className="inline-flex items-center px-2 py-1 bg-white border border-border-gray rounded text-xs font-semibold text-off-black">Tier {billing.tier.tier}</span>}
            {b.partnerType && <span className="inline-flex items-center px-2 py-1 bg-white border border-border-gray rounded text-xs font-semibold text-off-black">{PARTNER_LABEL[b.partnerType]}</span>}
          </div>
          {!several && b.events && <div className="text-xs text-off-black/60 mt-2">Events: {b.events}</div>}
          <div className="mt-3 pt-2 border-t border-border-gray">
            <div className="text-[11px] text-off-black/50">Fulfillment date</div>
            <div className={`text-sm font-bold ${d !== null && d < 0 ? 'text-red-600' : d !== null && d <= 3 ? 'text-amber-700' : 'text-off-black'}`}>{b.dueDate ? fmtDate(b.dueDate) : 'Not set'}{d !== null && d < 0 ? ` · ${-d}d late` : ''}</div>
            {b.raceDate && <div className="text-[11px] text-off-black/45">{several ? 'First race' : 'Race day'} {fmtDate(b.raceDate)}</div>}
          </div>
        </div>

        {/* The facts, read only. */}
        <div>
          <h4 className={label}>Tags</h4>
          <div className="flex flex-wrap items-center gap-1.5">
            <Chip tone={r.scraper.ok ? 'green' : 'red'} title={r.scraper.health ? `Probed ${fmtDate(r.scraper.health.checkedAt)}${r.scraper.health.detail ? `: ${r.scraper.health.detail}` : ''}` : undefined}>
              {!r.scraper.configured ? 'No scraper for this race' : !r.scraper.yearConfigured ? `Scraper: ${b.raceYear} not configured` : r.scraper.health?.status === 'not_run_yet' ? 'Scraper ready · race not run yet' : r.scraper.health ? `Scraper ${r.scraper.health.status}` : 'Scraper ready'}
            </Chip>
            {b.partnerOrderId && <Chip tone={r.design.ok ? 'green' : 'amber'}>{r.design.ok ? 'Design approved' : `Design ${(r.design.status || 'not started').replace(/_/g, ' ')}`}</Chip>}
            <Chip tone={r.runners.ok ? 'green' : r.runners.total ? 'amber' : 'gray'}>{r.runners.total ? `${r.runners.withAddress} of ${r.runners.total} with address` : 'No runners yet'}</Chip>
            {billing && <Chip tone="gray">{billing.shipping === 'organization' ? 'Ships to them' : 'Ships to each runner'}</Chip>}
          </div>
        </div>

        {billing && <InvoiceCard order={billing} onChanged={load} />}

        {refunds.state && <RefundsCard state={refunds.state} stripeInvoiceUrl={b.stripeInvoiceUrl} onChanged={s => { refunds.setState(s); load() }} />}

        {/* Runners who did not finish: no print, off the list; put back if it was a mistake. */}
        {dnfs.length > 0 && (
          <div>
            <h4 className={label}>Did not finish · {dnfs.length}</h4>
            <div className="space-y-1">
              {dnfs.map(x => (
                <div key={x.id} className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate text-off-black/70" title={`Marked DNF by ${x.by || 'someone'} ${fmtDate(x.at)}`}>{x.runnerName} <span className="text-off-black/35">{x.orderNumber}</span></span>
                  <button onClick={() => undoDnf(x.orderNumber)} className="shrink-0 text-[11px] font-medium text-[#4600D6] hover:underline">Put back</button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Smaller things you can do to the order. */}
        <div>
          <h4 className={label}>Actions</h4>
          <div className="flex flex-col items-stretch gap-1.5">
            {billing && <button onClick={() => setEditingOrder(true)} className={link}><Pencil className="w-3.5 h-3.5" /> Edit order</button>}
            {!submitted && <button onClick={() => setIntakeOpen(o => !o)} className={link}><Plus className="w-3.5 h-3.5" /> Add runners</button>}
            {fulfilling && (
              <button onClick={researchAll} disabled={!canResearch || researching || allResearched} className={link} title={!r.paid ? 'Mark paid first' : !r.scraper.ok ? 'Scraper is not ready' : allResearched ? 'Everyone is researched' : 'Research every runner without results'}>
                {researching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FlaskConical className="w-3.5 h-3.5" />} Research all runners
              </button>
            )}
            {r.paid && <button onClick={() => { refunds.load(); setRefundOpen(true) }} disabled={!refunds.state || Boolean(refunds.state.open)} className={link} title={refunds.state?.open ? 'A refund on this order is already waiting' : 'Refund the whole order or the prints with no runner. An admin approves it.'}><RotateCcw className="w-3.5 h-3.5" /> Refund</button>}
            {isAdmin && !submitted && <button onClick={remove} className={`${link} text-red-600 hover:text-red-700`}><Trash2 className="w-3.5 h-3.5" /> {isArmed('delete') ? deleteWarning : 'Delete this bulk order'}</button>}
          </div>
        </div>
      </aside>

      {/* The work, in the order the stage needs it. */}
      <div className="order-1 md:order-none md:col-start-1 md:row-start-1 min-w-0 flex flex-col gap-4">
        {billing?.printKind === 'cobranded' && !submitted && (
          <div className="border border-border-gray rounded-md p-4 space-y-1.5">
            <div className={label}>Co-branded production files</div>
            <p className="text-[11px] text-off-black/50">One Illustrator file per distance, built like a race template (same layers and artboards). The render worker checks each, then makes every runner's print from the file for the distance they ran.</p>
            <ProductionFile order={billing} onChanged={load} />
          </div>
        )}
        {b.partnerType === 'charity' && billing && <CharitySteps order={b} billing={billing} intakeLink={intakeLink} runnerLink={runnerLink} onStep={(key, done) => act({ action: 'step', key, done })} />}
        {(several || undecided > 0) && racesCard}
        {/* Paid and still collecting names: send whoever is ready in batches meanwhile. */}
        {collecting && <>{r.paid && runners.length > 0 && arteloCard}{intakeCard}{runnersCard}</>}
        {fulfilling && <>{arteloCard}{productionCard}{runnersCard}{intakeCard}</>}
        {submitted && <>{arteloCard}{productionCard}{runnersCard}</>}
      </div>
      </div>
      </div>
      {refundOpen && refunds.state && <RefundModal state={refunds.state} stripeInvoiceUrl={b.stripeInvoiceUrl} onClose={() => setRefundOpen(false)} onDone={s => { refunds.setState(s); setRefundOpen(false) }} />}
      {editingOrder && billing && <OrderModal order={billing} onClose={() => setEditingOrder(false)} onCreated={() => { setEditingOrder(false); load() }} />}
    </div>
  )
}

/** Where a runner's print is: the newest render and its review, or sent. */
function printBadge(r: BulkRunner) {
  const p = r.print
  const b = r.completed || r.send?.state === 'sent' ? { t: 'Sent', c: 'bg-green-100 text-green-700' }
    : !p ? { t: r.researched ? 'Not rendered' : 'Waiting on results', c: 'bg-subtle-gray text-off-black/50' }
    : p.status === 'queued' || p.status === 'rendering' ? { t: 'Rendering', c: 'bg-[#4600D6]/10 text-[#4600D6]' }
    : p.status === 'failed' ? { t: 'Render failed', c: 'bg-red-100 text-red-700' }
    : p.review === 'approved' ? { t: 'Approved', c: 'bg-green-100 text-green-700' }
    : p.review === 'rejected' ? { t: 'Rejected', c: 'bg-red-100 text-red-700' }
    : { t: 'To review', c: 'bg-amber-100 text-amber-700' }
  return <span className={`px-1.5 py-0.5 rounded text-[11px] font-semibold whitespace-nowrap ${b.c}`}>{b.t}{p && p.version > 1 && b.t !== 'Sent' ? ` v${p.version}` : ''}</span>
}

/**
 * One runner, in the shape of a Standard orders row: name, address, research
 * and where the print is in production. The whole row opens the runner, which
 * is where the render, the bib and time, and the Artelo link live; Edit and
 * Remove stay at the end for fixing the list itself.
 */
function RunnerRow({ r, compact, showRace, editing, removeArmed, onEdit, onSave, onRemove, onOpen, onHold, onSendNow }: {
  r: BulkRunner; compact?: boolean; showRace?: boolean; editing: boolean; removeArmed?: boolean
  onHold: () => void; onSendNow: () => void
  onEdit: () => void; onSave: (fields: { runnerName?: string; address?: BulkRunner['address'] }) => Promise<void>; onRemove: () => void; onOpen: () => void
}) {
  const [name, setName] = useState(r.runnerName)
  const [a, setA] = useState(r.address || { line1: '', line2: '', city: '', state: '', zip: '', country: 'United States' })
  useEffect(() => { setName(r.runnerName); setA(r.address || { line1: '', line2: '', city: '', state: '', zip: '', country: 'United States' }) }, [r])
  const status = r.researchStatus
  const badge = !r.researched ? { t: 'Pending', c: 'bg-subtle-gray text-off-black/60' }
    : status === 'found' ? { t: 'Found', c: 'bg-green-100 text-green-700' }
    : status === 'not_found' ? { t: 'Not found', c: 'bg-amber-100 text-amber-700' }
    : status === 'ambiguous' ? { t: 'Ambiguous', c: 'bg-amber-100 text-amber-700' }
    : { t: (status || 'error').replace(/_/g, ' '), c: 'bg-red-100 text-red-700' }
  const stop = (fn: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); fn() }
  const pillCls = 'px-1.5 py-0.5 rounded text-[11px] font-semibold whitespace-nowrap'
  const send = r.send
  const production = send?.state === 'sent' || r.completed
    ? (send?.url
      ? <a href={send.url} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} title="Open in Artelo" className={`${pillCls} bg-green-100 text-green-700 inline-flex items-center gap-1 hover:underline`}>Sent <ExternalLink className="w-3 h-3" /></a>
      : <span className={`${pillCls} bg-green-100 text-green-700`}>Sent</span>)
    : send?.state === 'queued' ? <span className="inline-flex items-center gap-2"><span className={`${pillCls} bg-[#4600D6]/10 text-[#4600D6]`}>Sending</span><button onClick={stop(onHold)} className="text-[11px] text-off-black/45 hover:text-off-black">Hold</button></span>
    : send?.state === 'held' ? <span className="inline-flex items-center gap-2"><span className={`${pillCls} bg-subtle-gray text-off-black/60`}>Held</span><button onClick={stop(onSendNow)} className="text-[11px] font-semibold text-[#4600D6] hover:underline">Send now</button></span>
    : send?.state === 'error' ? <span className="inline-flex items-center gap-2" title={send.reason || ''}><span className={`${pillCls} bg-red-100 text-red-700`}>Send failed</span><button onClick={stop(onSendNow)} className="text-[11px] font-semibold text-[#4600D6] hover:underline">Retry</button></span>
    : printBadge(r)
  return (
    <>
      <tr onClick={onOpen} className="border-t border-border-gray/70 hover:bg-subtle-gray/60 cursor-pointer">
        <td className="pl-4 pr-3 py-3 font-medium text-off-black">{r.runnerName}</td>
        {showRace && <td className="px-3 py-3 text-xs text-off-black/70 whitespace-nowrap">{r.raceName} {r.raceYear}</td>}
        <td className="px-3 py-3 text-xs text-off-black/70 max-w-[300px] truncate">{r.addressComplete ? `${r.address!.line1}, ${r.address!.city} ${r.address!.state} ${r.address!.zip}` : <span className="text-amber-700 font-semibold">Missing</span>}</td>
        {!compact && <td className="px-3 py-3"><span className={`${pillCls} ${badge.c}`}>{badge.t}</span></td>}
        <td className="px-3 py-3">{production}</td>
        <td className="px-2 py-3 text-right whitespace-nowrap">
          <button onClick={stop(onEdit)} className={btnGhost}>{editing ? 'Close' : 'Edit'}</button>
          <button onClick={stop(onRemove)} className={`${btnGhost}${removeArmed ? ' text-red-600' : ''}`} title="Remove"><Trash2 className="w-3.5 h-3.5" />{removeArmed && ' Click again to remove'}</button>
        </td>
      </tr>
      {editing && (
        <tr className="bg-subtle-gray/60">
          <td colSpan={(compact ? 4 : 5) + (showRace ? 1 : 0)} className="px-3 py-3">
            <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
              <input value={name} onChange={e => setName(e.target.value)} placeholder="Runner name" className={`${inputBase} col-span-2`} />
              <input value={a.line1} onChange={e => setA({ ...a, line1: e.target.value })} placeholder="Address" className={`${inputBase} col-span-2`} />
              <input value={a.line2} onChange={e => setA({ ...a, line2: e.target.value })} placeholder="Apt / unit" className={inputBase} />
              <input value={a.city} onChange={e => setA({ ...a, city: e.target.value })} placeholder="City" className={inputBase} />
              <input value={a.state} onChange={e => setA({ ...a, state: e.target.value })} placeholder="State" className={inputBase} />
              <input value={a.zip} onChange={e => setA({ ...a, zip: e.target.value })} placeholder="Zip" className={inputBase} />
              <input value={a.country} onChange={e => setA({ ...a, country: e.target.value })} placeholder="Country" className={inputBase} />
              <div className="col-span-2 md:col-span-3 flex justify-end gap-2"><button onClick={() => onSave({ runnerName: name, address: a })} className={btnPrimary}>Save</button></div>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}
