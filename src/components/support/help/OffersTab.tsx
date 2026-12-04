import { useEffect, useState } from 'react'
import { Copy, Loader2, Plus, RefreshCw, X } from 'lucide-react'
import { toast } from 'sonner'
import { helpApi, type Offers, type SiteOffer } from '@/lib/helpApi'
import { modalCancel, modalInput, modalPrimary } from '@/lib/ui'
import { liveCount } from './offerCount'

/**
 * Help > Offers: what a customer can get on the site right now
 * (server/domain/support/offers.js). Shopify's automatic discounts and the
 * codes anyone can use are read live; offers only the theme runs (free
 * shipping, a gift with purchase) an admin lists here with their dates.
 */
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })
const dayOf = (ymd: string) => day(`${ymd}T12:00:00Z`)
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' })
const ends = (iso: string | null | undefined) => (iso ? `Ends ${day(iso)}` : 'No end date')
const siteDates = (o: SiteOffer) => (o.startsOn && o.endsOn ? `${dayOf(o.startsOn)} to ${dayOf(o.endsOn)}` : o.endsOn ? `Until ${dayOf(o.endsOn)}` : o.startsOn ? `From ${dayOf(o.startsOn)}` : 'No end date')

export default function OffersTab({ onCount }: { onCount?: (n: number) => void }) {
  const [offers, setOffers] = useState<Offers | null>(null)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<SiteOffer[] | null>(null)
  const load = async (fresh = false) => {
    setBusy(true)
    try { const o = await helpApi.offers(fresh); setOffers(o); onCount?.(liveCount(o)) } catch (e) { toast.error((e as Error).message) } finally { setBusy(false) }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load() }, [])
  if (!offers) return <div className="h-full flex items-center justify-center"><Loader2 className="w-4 h-4 animate-spin text-off-black/30" /></div>
  const live = offers.site.filter(o => o.state === 'live')
  const soon = [...offers.upcoming.map(o => ({ key: o.id || o.title, title: o.kind === 'code' ? o.code || o.title : o.summary || o.title, sub: `${o.kind === 'code' ? o.summary : o.title}${o.startsAt ? ` · Starts ${day(o.startsAt)}` : ''}` })),
    ...offers.site.filter(o => o.state === 'upcoming').map(o => ({ key: o.title, title: o.title, sub: `${o.detail ? `${o.detail} · ` : ''}${siteDates(o)}` }))]
  const ended = [...offers.ended.map(o => ({ key: o.id || o.title, title: o.kind === 'code' ? o.code || o.title : o.summary || o.title, sub: `${o.kind === 'code' ? o.summary : o.title} · Ended ${o.endsAt ? day(o.endsAt) : ''}` })),
    ...offers.site.filter(o => o.state === 'ended').map(o => ({ key: o.title, title: o.title, sub: `${o.detail ? `${o.detail} · ` : ''}Ended ${o.endsOn ? dayOf(o.endsOn) : ''}` }))]
  const nothing = !offers.automatic.length && !offers.codes.length && !live.length
  return (
    <div className="h-full min-h-0 overflow-y-auto overscroll-contain">
      <div className="px-5 md:px-8 py-5 md:py-7">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="text-2xl font-semibold text-off-black">On the site now</h3>
          <button onClick={() => load(true)} disabled={busy} className="inline-flex items-center gap-1 text-[13px] text-off-black/45 hover:text-off-black disabled:opacity-50">
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />Checked {clock(offers.checkedAt)}
          </button>
        </div>
        {offers.shopifyError && <p className="mt-3 rounded-xl bg-amber-50 px-4 py-2.5 text-[13px] text-amber-900">{offers.shopifyError}</p>}
        {nothing && !offers.shopifyError && <p className="mt-3 text-[15px] text-off-black/60">No sale or public code is running. Customers pay full price unless they have their own code.</p>}

        {(live.length > 0 || offers.isAdmin) && (
          <section className="mt-5">
            <div className="flex items-baseline justify-between mb-2">
              <h4 className="text-[13px] text-off-black/45">Specials</h4>
              {offers.isAdmin && !editing && <button onClick={() => setEditing(offers.site.map(({ state: _s, ...o }) => o))} className="text-[13px] text-off-black/45 hover:text-off-black">Edit</button>}
            </div>
            {editing
              ? <SiteEditor offers={editing} onChange={setEditing} onCancel={() => setEditing(null)} onSaved={o => { setOffers(o); onCount?.(liveCount(o)); setEditing(null) }} />
              : live.length
                ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{live.map(o => (
                    <div key={o.title} className="rounded-2xl border border-green-200 bg-green-50 px-4 py-3.5">
                      <p className="text-[17px] font-semibold leading-snug text-off-black">{o.title}</p>
                      {o.detail && <p className="mt-1 text-[14px] leading-snug text-off-black/70">{o.detail}</p>}
                      <p className="mt-2 text-[12px] text-off-black/45">{siteDates(o)}</p>
                    </div>
                  ))}</div>
                : <p className="py-2 text-[13px] text-off-black/45">The short list of what we are running: Black Friday specials, free shipping, a gift with purchase. Shows at the top for every rep. None listed.</p>}
          </section>
        )}

        {offers.automatic.length > 0 && (
          <Section title="Applied at checkout, no code needed">
            {offers.automatic.map(o => <Row key={o.id || o.title} big={o.summary || o.title} sub={`${ends(o.endsAt)} · ${o.title} in Shopify`} live />)}
          </Section>
        )}
        {offers.codes.length > 0 && (
          <Section title="Codes anyone can use" grid>
            {offers.codes.map(o => <Row key={o.id || o.title} code={o.code || o.title} big={o.summary || o.title} sub={`${ends(o.endsAt)}${o.usageLimit ? ` · ${o.usageLimit} uses in all` : ''}`} live />)}
          </Section>
        )}
        {soon.length > 0 && <Section title="Starting soon">{soon.map(o => <Row key={o.key} big={o.title} sub={o.sub} />)}</Section>}
        {offers.email.length > 0 && (
          <Section title="Emailed codes, one use each">
            {offers.email.map(f => <Row key={f.family} big={`${f.family}: ${f.summary}`} sub={`Each customer gets their own code by email${f.lastsDays ? `, good for ${f.lastsDays} days` : ''}. Check one with Check a discount code.`} />)}
          </Section>
        )}
        {ended.length > 0 && <Section title="Ended in the last 14 days" muted>{ended.map(o => <Row key={o.key} big={o.title} sub={o.sub} />)}</Section>}
      </div>
    </div>
  )
}

function Section({ title, action, muted, grid, children }: { title: string; action?: React.ReactNode; muted?: boolean; grid?: boolean; children: React.ReactNode }) {
  return (
    <section className={`mt-7 ${muted ? 'opacity-70' : ''}`}>
      <div className="flex items-baseline justify-between mb-1"><h4 className="text-[13px] text-off-black/45">{title}</h4>{action}</div>
      <div className={grid ? 'grid md:grid-cols-2 md:gap-x-8 [&>*]:border-b [&>*]:border-border-gray' : 'divide-y divide-border-gray'}>{children}</div>
    </section>
  )
}

function Row({ big, sub, code, live }: { big: string; sub?: string; code?: string; live?: boolean }) {
  const copy = () => { void navigator.clipboard.writeText(code || '').then(() => toast.success(`Copied ${code}`)).catch(() => toast.error('Could not copy')) }
  return (
    <div className="py-3 flex items-start gap-3">
      {live && <span className="mt-2 w-2 h-2 shrink-0 rounded-full bg-green-500" aria-label="Live" />}
      <div className="flex-1 min-w-0">
        {code && <button onClick={copy} title="Copy the code" className="mb-1 inline-flex items-center gap-1.5 rounded-md bg-off-black/[0.06] px-2 py-0.5 font-mono text-[13px] font-semibold text-off-black hover:bg-off-black/10">{code}<Copy className="w-3 h-3 opacity-50" /></button>}
        <p className="text-[15px] leading-snug text-off-black">{big}</p>
        {sub && <p className="mt-0.5 text-[13px] text-off-black/50">{sub}</p>}
      </div>
    </div>
  )
}

function SiteEditor({ offers, onChange, onCancel, onSaved }: { offers: SiteOffer[]; onChange: (o: SiteOffer[]) => void; onCancel: () => void; onSaved: (o: Offers) => void }) {
  const [busy, setBusy] = useState(false)
  const set = (i: number, patch: Partial<SiteOffer>) => onChange(offers.map((o, j) => (j === i ? { ...o, ...patch } : o)))
  const save = async () => {
    setBusy(true)
    try { onSaved(await helpApi.saveSiteOffers(offers)); toast.success('Saved. Reps see it now.') } catch (e) { toast.error((e as Error).message) } finally { setBusy(false) }
  }
  return (
    <div className="py-2 space-y-4">
      <p className="text-[13px] text-off-black/50">The short list at the top of Offers: specials the site runs that are not Shopify discounts. Each drops off on its own after its last day.</p>
      {offers.map((o, i) => (
        <div key={i} className="rounded-xl border border-border-gray p-3 space-y-2">
          <div className="flex gap-2">
            <input value={o.title} onChange={e => set(i, { title: e.target.value })} placeholder="Offer, e.g. Free US shipping" aria-label="Offer" className={modalInput} />
            <button onClick={() => onChange(offers.filter((_, j) => j !== i))} aria-label="Remove this offer" className="p-2 rounded-lg text-off-black/40 hover:text-off-black hover:bg-off-black/5"><X className="w-4 h-4" /></button>
          </div>
          <input value={o.detail} onChange={e => set(i, { detail: e.target.value })} placeholder="Details, e.g. On orders of $100 or more" aria-label="Details" className={modalInput} />
          <div className="flex flex-wrap gap-3 text-[13px] text-off-black/55">
            <label className="flex items-center gap-2">First day<input type="date" value={o.startsOn || ''} onChange={e => set(i, { startsOn: e.target.value || null })} className={`${modalInput} !w-auto !py-1.5`} /></label>
            <label className="flex items-center gap-2">Last day<input type="date" value={o.endsOn || ''} onChange={e => set(i, { endsOn: e.target.value || null })} className={`${modalInput} !w-auto !py-1.5`} /></label>
          </div>
        </div>
      ))}
      <div className="flex items-center justify-between">
        <button onClick={() => onChange([...offers, { title: '', detail: '', startsOn: null, endsOn: null }])} className="inline-flex items-center gap-1 text-[13px] text-off-black/60 hover:text-off-black"><Plus className="w-3.5 h-3.5" />Add an offer</button>
        <div className="flex gap-1"><button onClick={onCancel} className={modalCancel}>Cancel</button><button onClick={save} disabled={busy} className={modalPrimary}>{busy && <Loader2 className="w-4 h-4 animate-spin" />}Save</button></div>
      </div>
    </div>
  )
}
