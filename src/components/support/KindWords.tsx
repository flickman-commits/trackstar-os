import { useEffect, useState } from 'react'
import { Heart, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { supportApi, type KindWord } from '@/lib/supportApi'
import { firstQuote, KIND_CHANGED } from '@/lib/kindWords'

/**
 * Kind words from customers (server/domain/support/kindWords.js).
 * KindHeart sits on a customer's message: mark it kind with the part worth
 * keeping. KindStrip scrolls the marked ones slowly across the top of
 * Support, so the team remembers people like the work (Matt, 2026-12-04).
 */
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })

export function KindHeart({ messageId, text, kind, canRemove, onChange }: { messageId: string; text: string; kind: KindWord | null; canRemove: boolean; onChange: (k: KindWord | null) => void }) {
  const [open, setOpen] = useState(false)
  const [quote, setQuote] = useState('')
  const [busy, setBusy] = useState(false)
  const start = () => { setQuote(kind?.quote || firstQuote(text)); setOpen(true) }
  const save = async () => {
    setBusy(true)
    try { const r = await supportApi.markKind(messageId, quote); onChange(r.kind); setOpen(false); toast.success('Added to the kind words at the top') } catch (e) { toast.error((e as Error).message) } finally { setBusy(false) }
  }
  const remove = async () => {
    setBusy(true)
    try { await supportApi.unmarkKind(messageId); onChange(null); setOpen(false); toast.success('Taken off the kind words') } catch (e) { toast.error((e as Error).message) } finally { setBusy(false) }
  }
  return (
    <span className="relative inline-flex">
      <button onClick={() => (open ? setOpen(false) : start())} title={kind ? `Kind words, marked by ${kind.markedByName}` : 'Mark as kind: it scrolls across the top of Support'}
        className={`shrink-0 -my-1 p-1 rounded-md ${kind ? 'text-pink-500' : 'text-off-black/25 hover:text-pink-500'}`} aria-pressed={Boolean(kind)} aria-label="Mark as kind">
        <Heart className="w-3.5 h-3.5" fill={kind ? 'currentColor' : 'none'} />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1.5 z-30 w-[min(22rem,80vw)] rounded-xl bg-white border border-border-gray shadow-lg p-2.5 space-y-2 text-left" onClick={e => e.stopPropagation()}>
          <p className="text-[11px] text-off-black/50">Keep the kind part. It scrolls across the top of Support with their first name and the date.</p>
          <textarea value={quote} onChange={e => setQuote(e.target.value)} rows={3} maxLength={300} autoFocus
            className="w-full text-sm text-off-black bg-white border border-border-gray rounded-lg px-2.5 py-2 focus:outline-none focus:ring-2 focus:ring-off-black/10" />
          <div className="flex items-center gap-2 text-[13px]">
            {kind && canRemove && <button onClick={remove} disabled={busy} className="text-off-black/50 hover:text-red-600">Take it off</button>}
            <span className="ml-auto" />
            <button onClick={() => setOpen(false)} className="px-2.5 py-1 rounded-lg text-off-black/60 hover:bg-off-black/5">Cancel</button>
            <button onClick={save} disabled={busy || quote.trim().length < 3} className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-dark-fill text-white disabled:opacity-40">{busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{kind ? 'Save' : 'Mark as kind'}</button>
          </div>
        </div>
      )}
    </span>
  )
}

/** Fisher-Yates: a copy of the list in a random order. */
function shuffled<T>(list: T[]): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]] }
  return out
}

/** The strip across the top of Support. Hidden by the person who closes it (this browser), until they turn it back on. */
export function KindStrip({ hidden, onHide, onOpen }: { hidden: boolean; onHide: () => void; onOpen: (threadId: string) => void }) {
  const [kind, setKind] = useState<KindWord[]>([])
  useEffect(() => {
    if (hidden) return
    // A new order every load, so each visit starts on a different one and all of them get seen (Matt, 2026-12-04).
    const load = () => { supportApi.kindWords().then(r => setKind(shuffled(r.kind))).catch(() => {}) }
    load()
    window.addEventListener(KIND_CHANGED, load)
    return () => window.removeEventListener(KIND_CHANGED, load)
  }, [hidden])
  if (hidden || !kind.length) return null
  // About 6 seconds a quote, so it reads at a stroll; the list runs twice so the loop has no seam.
  const seconds = Math.max(40, kind.length * 9)
  const items = (copy: number) => kind.map(k => (
    <button key={`${copy}-${k.id}`} onClick={() => onOpen(k.threadId)} tabIndex={copy ? -1 : 0} aria-hidden={copy ? true : undefined}
      className="shrink-0 inline-flex items-baseline gap-2 px-6 text-[13px] text-off-black/70 hover:text-off-black" title="Open the conversation">
      <Heart className="w-3 h-3 self-center text-pink-400" fill="currentColor" />
      <span className="italic">“{k.quote}”</span>
      <span className="text-off-black/45 whitespace-nowrap">{k.name ? `${k.name}, ` : ''}{day(k.saidAt)}</span>
    </button>
  ))
  return (
    <div className="kind-strip group relative mb-3 flex items-center h-9 rounded-xl bg-pink-50/60 border border-pink-100 overflow-hidden" aria-label="Kind words from customers">
      <div className="kind-strip-track flex w-max motion-reduce:animate-none group-hover:[animation-play-state:paused]" style={{ animation: `kind-scroll ${seconds}s linear infinite` }}>
        {items(0)}{items(1)}
      </div>
      <button onClick={onHide} title="Hide the kind words (turn them back on with the heart at the top)" aria-label="Hide the kind words"
        className="absolute right-0 inset-y-0 px-2.5 bg-gradient-to-l from-pink-50 via-pink-50 to-transparent pl-6 text-off-black/35 hover:text-off-black">
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  )
}

