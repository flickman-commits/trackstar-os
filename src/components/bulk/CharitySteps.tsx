import { useState } from 'react'
import { Check, Copy, ChevronDown, ChevronUp } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import type { Billing } from '@/components/bulk/BillingPanels'
import {
  emailNeeds, emailInvoiceSent, emailReminder, emailPaid, emailDesign, emailNamesDue, emailShipped, emailNotFound, emailLogoUnder30,
  type Email, type EmailContext, type EmailRace,
} from '@/lib/charityEmails'

/**
 * A charity order from "yes" to prints on the wall, as a checklist: what is
 * done, what is next, and the email to send at each step with the order's
 * names, counts, dates and links already in it (src/lib/charityEmails.ts,
 * the same wording as the Charity Onboarding page in Notion).
 *
 * Most steps tick themselves from the order (invoice built, sent, paid, files
 * uploaded, runners in). The few only a person knows (the runner link went
 * out, the logo came in, beige was okayed, they approved the design) are
 * ticked by hand and kept on the order.
 */

type Runner = { runnerName: string; raceName?: string | null; raceYear?: number | null; researched: boolean; researchStatus: string | null; completed: boolean; send: { state: string } | null }
type Order = { steps?: Record<string, string> | null; paymentStatus?: 'not_sent' | 'sent' | 'paid'; runners?: Runner[] }
type Step = { key: string; title: string; detail?: string; done: boolean; manual?: boolean; email?: Email; emailLabel?: string }

const copy = (text: string, ok: string) => navigator.clipboard.writeText(text).then(() => toast.success(ok)).catch(() => toast.error('Could not copy'))
const short = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : 'date not set'
const DAY = 864e5

function EmailButtons({ email, label = 'Copy email' }: { email: Email; label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 shrink-0">
      <button type="button" onClick={() => copy(email.body, 'Email copied. Paste it into Gmail.')} className="inline-flex items-center gap-1 text-xs font-semibold text-[#4600D6] hover:underline"><Copy className="w-3.5 h-3.5" />{label}</button>
      <button type="button" onClick={() => copy(email.subject, 'Subject copied')} className="text-[11px] text-off-black/50 hover:text-off-black hover:underline" title={email.subject}>Subject</button>
    </span>
  )
}

export function CharitySteps({ order, billing, intakeLink, runnerLink, onStep }: {
  order: Order; billing: Billing; intakeLink: string; runnerLink: string
  onStep: (key: string, done: boolean) => void
}) {
  const { user } = useAuth()
  const [more, setMore] = useState(false)
  const ticked = order.steps || {}
  const runners = order.runners || []
  const lines = billing.lines || []
  const several = lines.filter(l => l.raceName).length > 1
  const races: EmailRace[] = lines.filter(l => l.raceName).map(l => ({ raceName: l.raceName!, raceYear: l.raceYear!, quantity: l.quantity, entered: l.entered, raceDate: l.raceDate, namesDue: l.namesDue }))
    .sort((a, b) => (a.raceDate || '9').localeCompare(b.raceDate || '9'))
  const undecided = lines.filter(l => !l.raceName).reduce((n, l) => n + l.quantity, 0)
  const cobranded = billing.printKind === 'cobranded'
  const isSent = (r: Runner) => r.completed || r.send?.state === 'sent'
  const ctx: EmailContext = {
    contact: (billing.contactName || '').trim().split(/\s+/)[0] || '', charity: billing.partnerName, me: user?.firstName || '',
    quantity: billing.quantity, size: billing.productSize, framed: billing.frameType !== 'Unframed',
    discountPercent: billing.discountKind === 'percent' ? billing.discountPercent : billing.tier?.discountPercent ?? null,
    invoiceLink: billing.invoiceUrl, intakeLink, runnerLink, cobranded, races, undecided, sent: runners.filter(isSent).length,
  }
  const pay = order.paymentStatus || (billing.paidAt ? 'paid' : billing.invoiceSentAt ? 'sent' : 'not_sent')
  const paid = pay === 'paid'
  const sentDays = billing.invoiceSentAt ? Math.floor((Date.now() - new Date(billing.invoiceSentAt).getTime()) / DAY) : 0
  const files = (billing.raceFiles || []).flatMap(r => r.files)
  const ofRace = (r: EmailRace) => runners.filter(x => !several || (x.raceName === r.raceName && Number(x.raceYear) === r.raceYear))

  const steps: Step[] = [
    { key: 'invoice', title: 'Build the Shopify invoice', detail: 'In Customer & invoice, on the right. Check the total against what you quoted.', done: Boolean(billing.shopifyDraftId) || pay !== 'not_sent' },
    { key: 'send', title: 'Email the invoice, then the "what happens next" email a minute later', detail: 'Email invoice is the button under the total.', done: pay !== 'not_sent', email: emailInvoiceSent(ctx) },
    { key: 'paid', title: 'Invoice paid', detail: paid ? undefined : pay === 'sent' ? `Sent ${sentDays === 0 ? 'today' : `${sentDays} day${sentDays === 1 ? '' : 's'} ago`}. It turns Paid on its own. After 3 days, send the reminder.` : 'No design work and no runner link until it is.', done: paid, ...(pay === 'sent' ? { email: emailReminder(ctx), emailLabel: 'Copy reminder' } : {}) },
    { key: 'runnerLinkSent', title: 'Send them the runner list link', detail: 'The email has both links in it: theirs, and the one their runners can fill in themselves.', done: Boolean(ticked.runnerLinkSent), manual: true, email: emailPaid(ctx) },
    ...(cobranded ? [
      { key: 'logoReceived', title: 'Logo in, and passed to the designers', detail: 'High-res, vector if they have one. Post it in Slack for the designers.', done: Boolean(ticked.logoReceived), manual: true },
      { key: 'beigeOk', title: 'They are fine with the logo in beige', detail: 'Our default, so it matches the print.', done: Boolean(ticked.beigeOk), manual: true },
      { key: 'designApproved', title: 'They approved the co-branded design', detail: 'Send the mockup and wait for the thumbs up before uploading files.', done: Boolean(ticked.designApproved), manual: true, email: emailDesign(ctx) },
      { key: 'files', title: `Co-branded file${files.length === 1 ? '' : 's'} uploaded and checked`, detail: files.length ? `${files.filter(f => f.file?.ok).length} of ${files.length} ready. Upload them under Co-branded production files.` : undefined, done: files.length > 0 && files.every(f => f.file?.ok) },
    ] as Step[] : []),
    ...races.map((r): Step => {
      const rs = ofRace(r)
      const raced = Boolean(r.raceDate && new Date(r.raceDate).getTime() < Date.now())
      const missing = rs.filter(x => x.researched && x.researchStatus !== 'found').map(x => x.runnerName)
      const allSent = rs.length > 0 && rs.every(isSent)
      if (raced) {
        return {
          key: `race:${r.raceName} ${r.raceYear}`, title: `${r.raceName} ${r.raceYear}: review, approve, send`,
          detail: `${rs.filter(isSent).length} of ${rs.length} sent to production${missing.length ? ` · ${missing.length} not found` : ''}. Mark anyone who did not finish; they are refunded.`,
          done: allSent, email: missing.length ? emailNotFound(ctx, r, missing) : emailShipped(ctx, r), emailLabel: missing.length ? 'Copy "could not find"' : 'Copy "on their way"',
        }
      }
      return {
        key: `race:${r.raceName} ${r.raceYear}`, title: `${r.raceName} ${r.raceYear}: runner names`,
        detail: `${r.entered} of ${r.quantity} in · race ${short(r.raceDate)} · names due ${short(r.namesDue)}`,
        done: r.entered >= r.quantity, email: emailNamesDue(ctx, r), emailLabel: 'Copy names-due nudge',
      }
    }),
  ]
  const next = steps.find(s => !s.done)?.key

  return (
    <div className="bg-white border border-border-gray rounded-md">
      <div className="px-4 py-3 border-b border-border-gray flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold uppercase tracking-tight">Steps</h3>
        {billing.tier && <span className="text-xs text-off-black/55">Tier {billing.tier.tier} · {billing.tier.name} · {billing.tier.discountPercent}% off</span>}
      </div>
      <ul>
        {steps.map(s => {
          const isNext = s.key === next
          return (
            <li key={s.key} className={`flex items-start gap-3 px-4 py-2.5 border-b border-border-gray/60 last:border-b-0 ${isNext ? 'bg-[#4600D6]/[0.04]' : ''}`}>
              {s.manual
                ? <button type="button" onClick={() => onStep(s.key, !s.done)} title={s.done ? 'Untick' : 'Mark done'} aria-label={s.done ? `Untick: ${s.title}` : `Mark done: ${s.title}`}
                    className={`mt-0.5 w-5 h-5 shrink-0 rounded-full border flex items-center justify-center ${s.done ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-off-black/30 hover:border-[#4600D6]'}`}>{s.done && <Check className="w-3 h-3" />}</button>
                : <span className={`mt-0.5 w-5 h-5 shrink-0 rounded-full border flex items-center justify-center ${s.done ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-off-black/20 bg-subtle-gray'}`} title={s.done ? 'Done' : 'Ticks itself'}>{s.done && <Check className="w-3 h-3" />}</span>}
              <div className="flex-1 min-w-0">
                <div className={`text-sm ${s.done ? 'text-off-black/55' : 'font-medium text-off-black'}`}>
                  {s.title}{isNext && <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded-full bg-[#4600D6] text-white text-[10px] font-semibold align-middle">Next</span>}
                </div>
                {s.detail && !s.done && <div className="text-xs text-off-black/55 mt-0.5">{s.detail}</div>}
              </div>
              {s.email && (!s.done || s.key.startsWith('race:') || s.manual) && <EmailButtons email={s.email} label={s.emailLabel} />}
            </li>
          )
        })}
      </ul>
      <div className="px-4 py-2.5 border-t border-border-gray">
        <button type="button" onClick={() => setMore(o => !o)} className="inline-flex items-center gap-1 text-xs font-medium text-off-black/60 hover:text-off-black">
          {more ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />} Other emails
        </button>
        {more && (
          <div className="mt-2 space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-3"><span className="text-off-black/70">They said yes, but you still need the frame, logo or billing address</span><EmailButtons email={emailNeeds(ctx)} /></div>
            <div className="flex items-center justify-between gap-3"><span className="text-off-black/70">They want a logo on fewer than 30 prints</span><EmailButtons email={emailLogoUnder30(ctx)} /></div>
            {races.map(r => (
              <div key={`${r.raceName} ${r.raceYear}`} className="flex items-center justify-between gap-3"><span className="text-off-black/70">{r.raceName}: prints are on their way</span><EmailButtons email={emailShipped(ctx, r)} /></div>
            ))}
            <p className="text-[11px] text-off-black/45 pt-1">Wording comes from Charity Onboarding in Notion. Anything in [brackets] is yours to fill in.</p>
          </div>
        )}
      </div>
    </div>
  )
}
