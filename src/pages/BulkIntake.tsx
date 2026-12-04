import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Trash2, Loader2, CheckCircle2, Copy, Link2, ChevronDown, ChevronUp, Pencil, Lock, Plus } from 'lucide-react'
import ProofFullscreen from '@/components/ProofFullscreen'
import { useArmed } from '@/lib/useArmed'
import { loadPublic, LoadError } from '@/lib/publicLoad'

const API_BASE = import.meta.env.VITE_API_URL || ''

/**
 * The partner's side of a bulk order: a form for the runner list.
 *
 * A partner has names and addresses and a deadline. They pick the race (when
 * the order is spread over several), then type runners into a table or paste
 * rows straight from their spreadsheet. There is no file to download or
 * upload. A charity's page opens once its invoice is paid. Nothing here is
 * personalized or approved; it exists so we never have to ask "can you send
 * that list again" and so nobody retypes an address.
 */

type Row = { firstName: string; lastName: string; email: string; line1: string; line2: string; city: string; state: string; zip: string; country: string }
const blank = (): Row => ({ firstName: '', lastName: '', email: '', line1: '', line2: '', city: '', state: '', zip: '', country: 'United States' })

const T = { page: '#F6F5F2', card: '#FFFFFF', line: '#E7E4DD', accent: '#4600D6', bar: '#242424', font: "Inter, 'Helvetica Neue', Helvetica, Arial, sans-serif" }

function parsePaste(text: string): Row[] {
  let lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  if (!lines.length) return []
  // A Markdown table: strip the outer pipes and the |---| divider, then treat as pipe-separated.
  const isMd = lines[0].startsWith('|')
  if (isMd) lines = lines.filter(l => !/^\|?\s*:?-{2,}/.test(l)).map(l => l.replace(/^\|/, '').replace(/\|$/, ''))
  const sep = isMd ? '|' : lines[0].includes('\t') ? '\t' : ','
  const split = (l: string) => sep !== ',' ? l.split(sep) : l.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map(c => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"')).filter((_, i, arr) => i < arr.length - 1 || _ !== '')
  const head = split(lines[0]).map(h => h.trim().toLowerCase().replace(/[^a-z0-9]/g, ''))
  const idx = (...names: string[]) => head.findIndex(h => names.includes(h))
  const iF = idx('firstname', 'first'), iL = idx('lastname', 'last', 'surname'), iN = idx('name', 'fullname', 'runner', 'runnername')
  const hasHeader = iF >= 0 || iN >= 0
  const iE = idx('email'), i1 = idx('address', 'addressline1', 'address1', 'street'), i2 = idx('addressline2', 'address2', 'apt', 'unit')
  const iC = idx('city', 'town'), iS = idx('state', 'province', 'region'), iZ = idx('zip', 'zipcode', 'postalcode', 'postcode'), iK = idx('country')
  const rows: Row[] = []
  for (const l of lines.slice(hasHeader ? 1 : 0)) {
    const c = split(l).map(x => x.trim())
    const g = (i: number) => (i >= 0 ? c[i] || '' : '')
    let first = '', last = ''
    if (hasHeader) {
      if (iF >= 0) { first = g(iF); last = g(iL) } else { const p = g(iN).split(/\s+/); first = p[0] || ''; last = p.slice(1).join(' ') }
    } else {
      // No header: assume First, Last, Address, City, State, Zip. A plain list
      // of full names (one column, "Jane Doe") is split on the first space.
      if (c.length === 1) { const p = (c[0] || '').split(/\s+/); first = p[0] || ''; last = p.slice(1).join(' ') }
      else { first = c[0] || ''; last = c[1] || '' }
    }
    if (!first && !last) continue
    rows.push({
      firstName: first, lastName: last, email: hasHeader ? g(iE) : '',
      line1: hasHeader ? g(i1) : c[2] || '', line2: hasHeader ? g(i2) : '',
      city: hasHeader ? g(iC) : c[3] || '', state: hasHeader ? g(iS) : c[4] || '', zip: hasHeader ? g(iZ) : c[5] || '',
      country: (hasHeader ? g(iK) : c[6]) || 'United States',
    })
  }
  return rows
}

type Received = { id: string; name: string; raceName?: string | null; raceYear?: number | null; city: string | null; at: string; locked?: boolean }
type IntakeRace = { raceName: string; raceYear: number; quantity: number; entered: number; raceDate: string | null; namesDue: string | null }
const raceKey = (r: { raceName?: string | null; raceYear?: number | null }) => `${r.raceName} ${r.raceYear}`
const shortDate = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : ''

const field = 'w-full px-2.5 py-2 rounded-md text-base sm:text-sm'
const fieldStyle = { border: `1px solid ${T.line}`, backgroundColor: '#fff', color: '#1A1A1A' }

/**
 * The partner's list as it stands, with Edit and Remove on every runner whose
 * print is not in production yet. Always on the page: a partner who needed to
 * take two runners off could not find the remove button, which sat in a
 * collapsed list under the request-link tab.
 */
function YourList({ token, received, namesOnly, showRace, onRemoved, onEdited }: {
  token: string
  showRace?: boolean
  received: Received[]
  namesOnly: boolean
  onRemoved: (id: string, entered: number) => void
  onEdited: (id: string, next: Received) => void
}) {
  const [open, setOpen] = useState(true)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState<Row>(blank())
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const { arm, isArmed } = useArmed()

  const post = (body: object) => fetch(`${API_BASE}/api/public/bulk-intake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, ...body }) })
  const locked = 'Their print is already in production, so it can\'t be changed here. Email us and we\'ll sort it out.'

  const remove = async (r: Received) => {
    if (!arm(`remove:${r.id}`)) return
    setMsg(null)
    try {
      const res = await post({ action: 'remove', id: r.id })
      if (!res.ok) { setMsg(res.status === 409 ? `${r.name}: ${locked}` : `Could not remove ${r.name} just now. Please try again.`); return }
      const data = await res.json()
      onRemoved(r.id, data.entered)
    } catch { setMsg(`Could not remove ${r.name} just now. Please try again.`) }
  }

  const startEdit = (r: Received) => {
    const [first, ...rest] = r.name.split(/\s+/)
    setDraft({ ...blank(), firstName: first || '', lastName: rest.join(' ') })
    setEditing(r.id); setMsg(null)
  }

  const save = async (r: Received) => {
    setBusy(true); setMsg(null)
    try {
      const res = await post({ action: 'edit', id: r.id, firstName: draft.firstName, lastName: draft.lastName, address: { line1: draft.line1, line2: draft.line2, city: draft.city, state: draft.state, zip: draft.zip, country: draft.country } })
      if (!res.ok) {
        const e = (await res.json().catch(() => ({}))).error
        setMsg(e === 'in_production' ? `${r.name}: ${locked}` : e === 'name' ? 'Add a first and last name.' : e === 'address' ? 'That address is missing the street, city or ZIP code.' : e === 'zip' ? 'That ZIP code does not look right.' : e === 'duplicate' ? 'Someone with that name is already on your list.' : 'Could not save that just now. Please try again.')
        return
      }
      const data = await res.json()
      onEdited(r.id, { ...r, id: data.id, name: data.name, city: data.city })
      setEditing(null)
    } catch { setMsg('Could not save that just now. Please try again.') } finally { setBusy(false) }
  }

  const set = (k: keyof Row) => (e: React.ChangeEvent<HTMLInputElement>) => setDraft(d => ({ ...d, [k]: e.target.value }))

  return (
    <div className="rounded-2xl p-5 mb-4" style={{ backgroundColor: T.card, border: `1px solid ${T.line}` }}>
      <button onClick={() => setOpen(o => !o)} className="w-full flex items-center justify-between text-left">
        <span>
          <span className="block text-base font-bold" style={{ color: '#1A1A1A' }}>Your list ({received.length})</span>
          <span className="block text-xs mt-0.5" style={{ color: '#666' }}>Fix a name or address, or take someone off, any time before their print goes into production.</span>
        </span>
        {open ? <ChevronUp className="w-4 h-4 shrink-0" style={{ color: '#999' }} /> : <ChevronDown className="w-4 h-4 shrink-0" style={{ color: '#999' }} />}
      </button>
      {msg && <p className="text-sm mt-3 rounded-lg p-2.5" style={{ backgroundColor: 'rgba(220,38,38,0.06)', border: '1px solid rgba(220,38,38,0.25)', color: '#991B1B' }}>{msg}</p>}
      {open && (received.length === 0 ? (
        <p className="text-sm mt-3" style={{ color: '#999' }}>Nobody yet. Runners appear here as they are added.</p>
      ) : (
        <ul className="mt-3 max-h-[28rem] overflow-y-auto text-sm" style={{ color: '#1A1A1A' }}>
          {received.map((r, i) => (
            <li key={r.id} className="py-2" style={{ borderTop: i ? `1px solid ${T.line}` : undefined }}>
              {editing === r.id ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <input className={field} style={fieldStyle} placeholder="First name" value={draft.firstName} onChange={set('firstName')} />
                    <input className={field} style={fieldStyle} placeholder="Last name" value={draft.lastName} onChange={set('lastName')} />
                  </div>
                  {!namesOnly && (
                    <>
                      <p className="text-xs" style={{ color: '#666' }}>New address? Type it in full. Leave these blank to keep the one we have{r.city ? ` (${r.city})` : ''}.</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input className={field} style={fieldStyle} placeholder="Street address" value={draft.line1} onChange={set('line1')} />
                        <input className={field} style={fieldStyle} placeholder="Apt, suite (optional)" value={draft.line2} onChange={set('line2')} />
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <input className={field} style={fieldStyle} placeholder="City" value={draft.city} onChange={set('city')} />
                        <input className={field} style={fieldStyle} placeholder="State" value={draft.state} onChange={set('state')} />
                        <input className={field} style={fieldStyle} placeholder="ZIP" value={draft.zip} onChange={set('zip')} />
                      </div>
                    </>
                  )}
                  <div className="flex justify-end gap-2">
                    <button onClick={() => setEditing(null)} className="px-3 py-2 text-sm font-semibold rounded-md" style={{ color: '#666' }}>Cancel</button>
                    <button onClick={() => save(r)} disabled={busy} className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-md disabled:opacity-50" style={{ backgroundColor: T.accent, color: '#fff' }}>{busy && <Loader2 className="w-4 h-4 animate-spin" />}Save</button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0">
                    <span className="font-medium">{r.name}</span>
                    {showRace && r.raceName && <span className="text-xs ml-2" style={{ color: '#666' }}>{r.raceName}</span>}
                    {r.city && <span className="text-xs ml-2" style={{ color: '#999' }}>{r.city}</span>}
                  </span>
                  {r.locked ? (
                    <span className="inline-flex items-center gap-1 text-xs shrink-0" style={{ color: '#999' }} title={locked}><Lock className="w-3.5 h-3.5" />In production</span>
                  ) : (
                    <span className="flex items-center gap-1 shrink-0">
                      <button type="button" onClick={() => startEdit(r)} className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-semibold rounded-md" style={{ color: '#1A1A1A' }} title="Fix the name or address"><Pencil className="w-3.5 h-3.5" />Edit</button>
                      <button type="button" onClick={() => remove(r)} className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-semibold rounded-md" style={{ color: isArmed(`remove:${r.id}`) ? '#DC2626' : '#666' }} title="Take them off the list"><Trash2 className="w-3.5 h-3.5" />{isArmed(`remove:${r.id}`) ? 'Click again to remove' : 'Remove'}</button>
                    </span>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      ))}
    </div>
  )
}

export default function BulkIntake() {
  const { token } = useParams<{ token: string }>()
  const [info, setInfo] = useState<{ partnerName: string; raceName: string; raceYear: number; quantity: number; entered: number; note: string | null; product: string; runnerLink: string | null; previewImageUrl: string | null; event?: string | null; namesOnly?: boolean; received: Received[] | null; waitingOnPayment?: boolean; races?: IntakeRace[]; undecided?: number | null } | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'gone' | 'unavailable'>('loading')
  const [rows, setRows] = useState<Row[]>([blank(), blank(), blank()])
  // Which race the runners being added ran: asked when the order has several.
  const [race, setRace] = useState('')
  const [copied, setCopied] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ added: number; duplicates: number; rejected: { name?: string; reason: string }[]; race: string | null } | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const load = () => loadPublic<NonNullable<typeof info>>(`${API_BASE}/api/public/bulk-intake?token=${encodeURIComponent(token || '')}`)
  useEffect(() => {
    load().then(d => { setInfo(d); setState('ready') }).catch((e: LoadError) => setState(e.gone ? 'gone' : 'unavailable'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  const races = info?.races || []
  const several = races.length > 1
  const picked = several ? races.find(r => raceKey(r) === race) || null : races[0] || null
  const room = picked && several ? Math.max(0, picked.quantity - picked.entered) : null
  const usable = rows.filter(r => r.firstName.trim() && r.lastName.trim())
  // When every print ships to the organization, names are all we need.
  const incomplete = info?.namesOnly ? 0 : usable.filter(r => !r.line1.trim() || !r.city.trim() || !r.zip.trim()).length
  const setCell = (i: number, k: keyof Row, v: string) => setRows(rs => rs.map((r, j) => j === i ? { ...r, [k]: v } : r))
  // Rows copied from a spreadsheet land in the table: several lines or tabs mean a paste of a list, not of one cell.
  const onPaste = (e: React.ClipboardEvent) => {
    const text = e.clipboardData.getData('text')
    if (!/[\t\n]/.test(text.trim())) return
    const parsed = parsePaste(text)
    if (!parsed.length) return
    e.preventDefault()
    setRows(rs => [...rs.filter(r => r.firstName.trim() || r.lastName.trim() || r.line1.trim()), ...parsed])
    setErr(null)
  }

  const submit = async () => {
    if (several && !picked) { setErr('Choose which race these runners ran.'); return }
    setBusy(true); setErr(null); setResult(null)
    try {
      const res = await fetch(`${API_BASE}/api/public/bulk-intake`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, ...(several && picked ? { race: { raceName: picked.raceName, raceYear: picked.raceYear } } : {}), runners: usable.map(r => ({ firstName: r.firstName, lastName: r.lastName, email: r.email, address: { line1: r.line1, line2: r.line2, city: r.city, state: r.state, zip: r.zip, country: r.country } })) }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.status === 409 && data.error === 'race_full') { setErr(`${picked?.raceName} has room for ${data.room} more runner${data.room === 1 ? '' : 's'}, and this is ${usable.length}. Take some off, or ask us to move prints over from another race.`); return }
      if (res.status === 409 && data.error === 'not_paid') { setErr('This list opens once the invoice is paid.'); return }
      if (!res.ok) throw new Error()
      setResult({ ...data, race: several && picked ? picked.raceName : null })
      // Keep what could not be added in the table, so it can be fixed and sent again.
      const bad = new Set((data.rejected || []).map((x: { name?: string }) => (x.name || '').toLowerCase()))
      const left = usable.filter(r => bad.has(`${r.firstName.trim()} ${r.lastName.trim()}`.toLowerCase()))
      setRows(left.length ? left : [blank(), blank(), blank()])
      load().then(setInfo).catch(() => setInfo(i => (i ? { ...i, entered: data.entered } : i)))
    } catch { setErr('Something went wrong sending the list. Please try again, or email it to us.') } finally { setBusy(false) }
  }

  // A plain function, not a component: a component defined inside render is
  // a new type every keystroke, which remounts everything below and drops focus.
  const shell = (children: React.ReactNode) => (
    <div className="min-h-screen" style={{ backgroundColor: T.page, fontFamily: T.font }}>
      <div className="max-w-4xl mx-auto px-4 py-6">
        <div className="flex items-center gap-3 pl-1.5 pr-4 py-1.5 mb-6" style={{ backgroundColor: T.bar, borderRadius: 24 }}>
          <span className="flex items-center justify-center shrink-0 overflow-hidden" style={{ backgroundColor: '#F3F3F3', borderRadius: 999, padding: '2px 10px' }}>
            <img src="/trackstar-logo.png" alt="Trackstar" className="h-8 w-auto" />
          </span>
          {info && <span style={{ color: '#FFFFFF', fontSize: '15px', fontWeight: 600 }}>{info.partnerName}</span>}
        </div>
        {children}
        <p className="mt-10 text-center" style={{ fontSize: '11px', color: '#999999', letterSpacing: '0.05em' }}>Trackstar - Celebrating athletic achievement.</p>
      </div>
    </div>
  )
  const card = { backgroundColor: T.card, border: `1px solid ${T.line}` }

  if (state === 'loading') return shell(<div className="flex justify-center py-16"><Loader2 className="w-6 h-6 animate-spin" style={{ color: '#999' }} /></div>)
  if (state === 'unavailable') return shell(<div className="rounded-2xl p-8 text-center" style={card}><h1 className="text-lg font-bold mb-2">We couldn't load this just now</h1><p className="text-sm" style={{ color: '#666' }}>Check your connection and try again. Your link is fine.</p><button onClick={() => window.location.reload()} className="mt-4 inline-flex items-center justify-center px-5 py-2.5 rounded-md text-sm font-semibold" style={{ backgroundColor: '#1A1A1A', color: '#fff' }}>Try again</button></div>)
  if (state === 'gone' || !info) return shell(<div className="rounded-2xl p-8 text-center" style={card}><h1 className="text-lg font-bold mb-2">This link is no longer active</h1><p className="text-sm" style={{ color: '#666' }}>Ask your Trackstar contact for a fresh one.</p></div>)
  // A charity's prints are theirs to hand out once the invoice is paid.
  if (info.waitingOnPayment) return shell(
    <div className="rounded-2xl p-8 text-center" style={card}>
      <Lock className="w-7 h-7 mx-auto mb-3" style={{ color: T.accent }} />
      <h1 className="text-xl font-bold mb-2" style={{ color: '#1A1A1A' }}>Your runner list opens once the invoice is paid</h1>
      <p className="text-sm" style={{ color: '#666' }}>As soon as payment comes through, your {info.quantity} prints are loaded here and this same link lets you add your runners. Nothing else is needed from you until then.</p>
    </div>
  )

  const pct = info.quantity ? Math.min(100, Math.round((info.entered / info.quantity) * 100)) : 0
  const tag = (t: string) => <span className="inline-flex items-center px-2.5 py-1 rounded-md" style={{ backgroundColor: T.accent, color: '#fff', fontSize: '11px', fontWeight: 700, letterSpacing: '0.04em' }}>{t}</span>
  const cols: { k: keyof Row; label: string; span: string; auto?: string }[] = info.namesOnly
    ? [{ k: 'firstName', label: 'First name', span: 'col-span-1' }, { k: 'lastName', label: 'Last name', span: 'col-span-1' }]
    : [{ k: 'firstName', label: 'First name', span: 'col-span-1' }, { k: 'lastName', label: 'Last name', span: 'col-span-1' }, { k: 'line1', label: 'Street address, apt', span: 'col-span-2' }, { k: 'city', label: 'City', span: 'col-span-1' }, { k: 'state', label: 'State', span: 'col-span-1' }, { k: 'zip', label: 'ZIP', span: 'col-span-1' }, { k: 'country', label: 'Country', span: 'col-span-1' }]
  const grid = info.namesOnly ? 'grid grid-cols-[1fr_1fr_32px] gap-1.5' : 'grid grid-cols-2 md:grid-cols-[1fr_1fr_1.8fr_1fr_0.6fr_0.7fr_1fr_32px] gap-1.5'

  return shell(
    <>
      {previewOpen && info.previewImageUrl && (
        <ProofFullscreen proofs={[{ id: 'preview', imageUrl: info.previewImageUrl }]} index={0} onIndexChange={() => {}} onClose={() => setPreviewOpen(false)} counterLabel="Your co-branded print" />
      )}
      <div className="rounded-2xl p-6 mb-4" style={card}>
        <div className="flex gap-5">
          <div className="flex-1 min-w-0">
            {!several && <div className="flex flex-wrap gap-1.5 mb-3">{tag(info.raceName)}{tag(String(info.raceYear))}{info.event && info.event !== 'Marathon' ? tag(info.event) : null}</div>}
            <h1 className="text-xl font-bold" style={{ color: '#1A1A1A' }}>Add your runners</h1>
            <p className="text-sm mt-1" style={{ color: '#666' }}>{info.namesOnly ? `For each runner we need their first and last name. Every print ships to ${info.partnerName}, so no addresses are needed.` : 'For each runner we need their first and last name and a shipping address. After the race we look up their finish time and ship their print to their door.'}{several ? ' Add them race by race, whenever you know who is getting one.' : ''}</p>
          </div>
          {info.previewImageUrl && (
            <button type="button" onClick={() => setPreviewOpen(true)} className="shrink-0 w-28 h-28 rounded-xl overflow-hidden" style={{ backgroundColor: '#E9EBEE', border: `1px solid ${T.line}` }} title="See your co-branded print full screen">
              <img src={info.previewImageUrl} alt="Your co-branded print" className="w-full h-full object-cover" draggable={false} onContextMenu={e => e.preventDefault()} />
            </button>
          )}
        </div>
        {/* Progress toward the invoiced count */}
        <div className="mt-4">
          <div className="flex items-center justify-between text-xs mb-1.5" style={{ color: '#666' }}>
            <span className="font-semibold" style={{ color: '#1A1A1A' }}>{info.entered}{info.quantity ? ` of ${info.quantity}` : ''} {info.quantity ? 'prints have a runner' : `runner${info.entered === 1 ? '' : 's'} received`}</span>
            {info.quantity ? <span>{pct}%</span> : null}
          </div>
          <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: T.page }}>
            <div className="h-full rounded-full" style={{ width: `${info.quantity ? pct : info.entered ? 100 : 0}%`, backgroundColor: T.accent, transition: 'width 300ms' }} />
          </div>
          {!several && picked?.namesDue && picked.entered < picked.quantity && <p className="text-xs mt-2" style={{ color: '#666' }}>Names are due {shortDate(picked.namesDue)}, two weeks before race day.</p>}
        </div>
        {info.note && <p className="text-sm mt-4 rounded-xl p-3" style={{ backgroundColor: 'rgba(70,0,214,0.05)', border: '1px solid rgba(70,0,214,0.15)', color: '#1A1A1A' }}>{info.note}</p>}
      </div>

      {/* Several races: pick the one these runners ran. Each has its own count and its own deadline. */}
      {several && (
        <div className="rounded-2xl p-5 mb-4" style={card}>
          <h2 className="text-base font-bold" style={{ color: '#1A1A1A' }}>1. Choose the race</h2>
          <p className="text-xs mt-0.5 mb-3" style={{ color: '#666' }}>Names are due two weeks before each race.</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {races.map(r => {
              const on = raceKey(r) === race
              const full = r.entered >= r.quantity
              return (
                <button key={raceKey(r)} type="button" onClick={() => { setRace(raceKey(r)); setErr(null) }} className="text-left rounded-xl px-3.5 py-3" style={{ border: `1.5px solid ${on ? T.accent : T.line}`, backgroundColor: on ? 'rgba(70,0,214,0.04)' : '#fff' }} aria-pressed={on}>
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold" style={{ color: '#1A1A1A' }}>{r.raceName} {r.raceYear}</span>
                    <span className="text-xs font-semibold shrink-0" style={{ color: full ? '#2E7D5B' : '#1A1A1A' }}>{r.entered} of {r.quantity}</span>
                  </span>
                  <span className="block text-xs mt-0.5" style={{ color: '#666' }}>{full ? 'All runners in' : r.namesDue ? `Names due ${shortDate(r.namesDue)} · race ${shortDate(r.raceDate)}` : 'Race date to come'}</span>
                </button>
              )
            })}
          </div>
          {info.undecided ? <p className="text-xs mt-3" style={{ color: '#666' }}>You also have {info.undecided} print{info.undecided === 1 ? '' : 's'} not set aside for a race yet. Tell your Trackstar contact which race {info.undecided === 1 ? 'it' : 'they'} should go to and {info.undecided === 1 ? 'it' : 'they'} will show up here.</p> : null}
        </div>
      )}

      {/* The table: type them in, or paste rows from a spreadsheet. */}
      <div className="rounded-2xl p-5 mb-4" style={card}>
        <h2 className="text-base font-bold" style={{ color: '#1A1A1A' }}>{several ? `2. Add runners${picked ? ` for ${picked.raceName}` : ''}` : 'Add runners'}</h2>
        <p className="text-xs mt-0.5 mb-3" style={{ color: '#666' }}>Type them in, or copy the rows from your spreadsheet and paste them into the first box. {info.namesOnly ? 'Columns: first name, last name.' : 'Columns in this order: first name, last name, street, city, state, ZIP.'}{room !== null && picked ? ` ${picked.raceName} has room for ${room} more.` : ''}</p>
        {result && (
          <div className="mb-3 rounded-xl p-3 text-sm" style={{ backgroundColor: 'rgba(46,125,91,0.08)', border: '1px solid rgba(46,125,91,0.3)', color: '#1A1A1A' }}>
            <span className="inline-flex items-center gap-1.5 font-semibold"><CheckCircle2 className="w-4 h-4" style={{ color: '#2E7D5B' }} />{result.added} runner{result.added === 1 ? '' : 's'} added{result.race ? ` to ${result.race}` : ''}.</span>
            {result.duplicates ? ` ${result.duplicates} ${result.duplicates === 1 ? 'was' : 'were'} already on the list.` : ''}
            {result.rejected.length > 0 && <span className="block mt-1" style={{ color: '#92400E' }}>{result.rejected.length} could not be added and {result.rejected.length === 1 ? 'is' : 'are'} still below: {result.rejected.map(x => `${x.name || 'a row'} (${x.reason === 'address' ? 'address incomplete' : 'name missing'})`).join(', ')}.</span>}
          </div>
        )}
        <div onPaste={onPaste} className="space-y-1.5">
          <div className={`${grid} hidden md:grid text-[11px] font-semibold`} style={{ color: '#999' }}>{cols.map(c => <span key={c.k}>{c.label}</span>)}<span /></div>
          {rows.map((r, i) => (
            <div key={i} className={`${grid} items-center pb-2 md:pb-0`}>
              {cols.map(c => <input key={c.k} className={`${field} ${c.span} md:col-span-1`} style={fieldStyle} placeholder={c.label} aria-label={`${c.label}, runner ${i + 1}`} value={r[c.k]} onChange={e => setCell(i, c.k, e.target.value)} />)}
              <button type="button" onClick={() => setRows(rs => rs.length === 1 ? [blank()] : rs.filter((_, j) => j !== i))} title="Remove this row" aria-label={`Remove runner ${i + 1}`} className="justify-self-end md:justify-self-center" style={{ color: '#999' }}><Trash2 className="w-4 h-4" /></button>
            </div>
          ))}
        </div>
        <button type="button" onClick={() => setRows(rs => [...rs, blank()])} className="inline-flex items-center gap-1 mt-3 text-sm font-semibold" style={{ color: T.accent }}><Plus className="w-4 h-4" />Add a row</button>

        {err && <p className="text-sm mt-3" style={{ color: '#DC2626' }}>{err}</p>}
        {incomplete > 0 && <p className="text-xs mt-3" style={{ color: '#92400E' }}>{incomplete} runner{incomplete === 1 ? ' has' : 's have'} an incomplete address and will be held back until it is filled in.</p>}
        <button onClick={submit} disabled={busy || usable.length === 0 || (several && !picked)} className="w-full mt-4 py-3 text-base font-bold rounded-md disabled:opacity-40" style={{ backgroundColor: T.accent, color: '#fff', minHeight: 48 }}>
          {busy ? <Loader2 className="w-4 h-4 animate-spin inline" /> : several && !picked ? 'Choose a race first' : `Add ${usable.length || ''} runner${usable.length === 1 ? '' : 's'}${several && picked ? ` to ${picked.raceName}` : ''}`}
        </button>
      </div>

      <YourList
        token={token || ''}
        received={info.received || []}
        namesOnly={Boolean(info.namesOnly)}
        showRace={several}
        onRemoved={(id, entered) => { setInfo(v => v ? { ...v, entered, received: (v.received || []).filter(x => x.id !== id) } : v); load().then(setInfo).catch(() => {}) }}
        onEdited={(id, next) => setInfo(v => v ? { ...v, received: (v.received || []).map(x => x.id === id ? next : x) } : v)}
      />

      {/* Or the runners add themselves. */}
      <div className="rounded-2xl p-5 mb-4" style={card}>
        <div className="flex items-start gap-3">
          <Link2 className="w-5 h-5 mt-0.5 shrink-0" style={{ color: T.accent }} />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold" style={{ color: '#1A1A1A' }}>Don't have everyone's address? Send your runners this link.</p>
            <p className="text-xs mt-0.5" style={{ color: '#666' }}>Each person {several ? 'picks their race, ' : ''}enters their own name and shipping address, and lands on your list here.</p>
            <div className="flex flex-wrap items-center gap-2 mt-3">
              <code className="text-[12px] px-2 py-1.5 rounded-md truncate max-w-full" style={{ backgroundColor: T.page, color: '#666' }}>{window.location.origin}{info.runnerLink}</code>
              <button onClick={() => { navigator.clipboard.writeText(`${window.location.origin}${info.runnerLink}`).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }).catch(() => {}) }} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md" style={{ backgroundColor: T.bar, color: '#fff' }}>
                {copied ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} {copied ? 'Copied' : 'Copy link'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
