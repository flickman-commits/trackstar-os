import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Check, Copy, ExternalLink, Loader2, Send } from 'lucide-react'
import ActionModal from '@/components/ActionModal'
import { btnPrimary, fieldLabel, modalCancel, modalChip, modalInput, modalPrimary } from '@/lib/ui'
import { financeApi, usd } from '@/lib/financeApi'
import type { PayoutMethod } from '@/types/finance'
import { WiseSendModal } from './WisePay'
import { useCached } from '@/lib/cached'

const METHODS: { key: PayoutMethod; label: string; url?: string }[] = [
  { key: 'wise', label: 'Wise', url: 'https://wise.com/send' },
  { key: 'payoneer', label: 'Payoneer', url: 'https://myaccount.payoneer.com/' },
  { key: 'other', label: 'Other' },
]
/**
 * Record a payment made in Wise or Payoneer: pick how, an optional
 * reference, Mark paid. The person's last way of paying comes preselected.
 */
export function PayModal({ name, sub, cents, description, method: initial, userId, wiseTarget, onSent, onClose, onPay }: {
  name: string; sub: string; cents: number; description: string; method: PayoutMethod | null
  /** Who is being paid and for what, so a person linked to Wise (Payouts > Rates) can be paid from here with them already the recipient. */
  userId?: string; wiseTarget?: { kind: 'period'; periodStart: string } | { kind: 'month'; month: string }; onSent?: () => void
  onClose: () => void; onPay: (method: PayoutMethod, ref: string) => Promise<void>
}) {
  const { data: linked } = useCached(['finance', 'wise-payees'], () => financeApi.wisePayees(), { staleMs: 5 * 60_000, enabled: Boolean(userId && wiseTarget) })
  const payee = userId ? linked?.payees.find(p => p.userId === userId && p.recipientId) || null : null
  const [sending, setSending] = useState(false)
  // Sent through Wise: the result stays up until it is closed, then this modal goes too and the page reloads.
  const sent = useRef(false)
  const [method, setMethod] = useState<PayoutMethod | null>(initial)
  // Linked to Wise and never paid another way: Wise comes preselected.
  useEffect(() => { if (payee && !initial) setMethod(m => m ?? 'wise') }, [payee, initial])
  const [ref, setRef] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const m = METHODS.find(x => x.key === method)
  // The bare number (340.80, no $ or commas) pastes cleanly into Wise and Payoneer.
  const plain = (cents / 100).toFixed(2)
  const copy = () => navigator.clipboard.writeText(plain).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }, () => toast.error('Could not copy'))
  const pay = async () => {
    if (!method) return
    setBusy(true)
    try { await onPay(method, ref); toast.success(`Marked ${name.split(' ')[0]} paid ${usd(cents)}`) } catch (e) { toast.error((e as Error).message) } finally { setBusy(false) }
  }
  return (
    <ActionModal icon={Send} title={`Pay ${name}`} sub={sub} onClose={onClose} busy={busy} size="sm"
      description={description}
      hint={payee && method === 'wise' ? `Pay through Wise sends it to ${payee.recipientName || name} and marks it paid. Or send it yourself, then mark it paid here.` : 'Send it in Wise or Payoneer, then mark it paid here.'}
      footer={<><button onClick={onClose} className={modalCancel}>Cancel</button><button onClick={pay} disabled={busy || !method} className={modalPrimary}>{busy && <Loader2 className="w-4 h-4 animate-spin" />}Mark {usd(cents)} paid</button></>}>
      <div>
        <span className={fieldLabel}>Amount</span>
        <button onClick={copy} title="Copy the amount" className="group flex w-full items-center justify-between rounded-xl border border-border-gray bg-subtle-gray/60 px-3.5 py-2.5 text-left hover:border-off-black/25">
          <span className="text-xl font-semibold tabular-nums text-off-black">{usd(cents)}</span>
          <span className={`inline-flex items-center gap-1 text-xs font-medium ${copied ? 'text-emerald-700' : 'text-blue-600 group-hover:underline'}`}>
            {copied ? <><Check className="w-3.5 h-3.5" /> Copied {plain}</> : <><Copy className="w-3.5 h-3.5" /> Copy</>}
          </span>
        </button>
      </div>
      <div>
        <span className={fieldLabel}>Paid with</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {METHODS.map(x => <button key={x.key} onClick={() => setMethod(x.key)} className={modalChip(method === x.key)}>{x.label}</button>)}
          {m?.url && <a href={m.url} target="_blank" rel="noopener noreferrer" className="ml-1 inline-flex items-center gap-1 text-xs text-blue-600 hover:underline">Open {m.label} <ExternalLink className="w-3 h-3" /></a>}
        </div>
        {method === 'wise' && payee && wiseTarget && (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-gray px-3.5 py-2.5">
            <span className="text-xs text-off-black/65">Linked in Wise: <b className="font-semibold text-off-black">{payee.recipientName || name}</b>{payee.currency ? ` · ${payee.currency}` : ''}</span>
            <button onClick={() => setSending(true)} className={`${btnPrimary} py-1`}><Send className="w-3.5 h-3.5" /> Pay {name.split(' ')[0]} through Wise</button>
          </div>
        )}
      </div>
      {sending && wiseTarget && userId && <WiseSendModal target={wiseTarget} only={userId} title={`${name}, ${sub}`} onClose={() => { setSending(false); if (sent.current) onSent?.() }} onSent={() => { sent.current = true }} />}
      <label className="block">
        <span className={fieldLabel}>Reference</span>
        <input value={ref} onChange={e => setRef(e.target.value)} placeholder={method === 'payoneer' ? 'Invoice number (optional)' : 'Transfer number (optional)'} className={modalInput} />
      </label>
    </ActionModal>
  )
}
