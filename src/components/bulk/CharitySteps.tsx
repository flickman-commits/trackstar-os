import { useState } from 'react'
import { Check, Copy, ChevronDown, ChevronUp } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import type { Billing } from '@/components/bulk/BillingPanels'
import { emailNeeds, emailShipped, emailLogoUnder30, type Email } from '@/lib/charityEmails'
import { charitySteps, type CharityOrder } from '@/lib/charitySteps'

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

const copy = (text: string, ok: string) => navigator.clipboard.writeText(text).then(() => toast.success(ok)).catch(() => toast.error('Could not copy'))

export function EmailButtons({ email, label = 'Copy email' }: { email: Email; label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 shrink-0">
      <button type="button" onClick={() => copy(email.body, 'Email copied. Paste it into Gmail.')} className="inline-flex items-center gap-1 text-xs font-semibold text-[#4600D6] hover:underline"><Copy className="w-3.5 h-3.5" />{label}</button>
      <button type="button" onClick={() => copy(email.subject, 'Subject copied')} className="text-[11px] text-off-black/50 hover:text-off-black hover:underline" title={email.subject}>Subject</button>
    </span>
  )
}

/**
 * The whole checklist, folded away by default: the Next card on the order
 * shows the step that matters now, this is for looking back or ticking ahead.
 */
export function CharitySteps({ order, billing, intakeLink, runnerLink, onStep }: {
  order: CharityOrder; billing: Billing; intakeLink: string; runnerLink: string
  onStep: (key: string, done: boolean) => void
}) {
  const { user } = useAuth()
  const [more, setMore] = useState(false)
  const [open, setOpen] = useState(false)
  const { steps, next: nextStep, done, ctx, races } = charitySteps({ order, billing, intakeLink, runnerLink, me: user?.firstName || '' })
  const next = nextStep?.key

  return (
    <div className="bg-white border border-border-gray rounded-md">
      <button type="button" onClick={() => setOpen(o => !o)} className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left">
        <span className="text-sm font-semibold text-off-black">Charity checklist <span className="font-normal text-off-black/50">· {done} of {steps.length} done</span></span>
        <span className="inline-flex items-center gap-2 text-xs text-off-black/50">{billing.tier && <span className="hidden sm:inline">Tier {billing.tier.tier} · {billing.tier.name} · {billing.tier.discountPercent}% off</span>}{open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}</span>
      </button>
      {open && <>
      <ul className="border-t border-border-gray">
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
      </>}
    </div>
  )
}
