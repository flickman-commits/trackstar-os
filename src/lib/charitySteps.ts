/**
 * A charity bulk order's steps from "yes" to prints on the wall, each with the
 * email that goes with it (src/lib/charityEmails.ts). Most tick themselves from
 * the order; the few only a person knows are ticked by hand and kept on it.
 * The order page shows the next one in its Next card, and all of them in
 * the folded checklist (src/components/bulk/CharitySteps.tsx).
 */
import type { Billing } from '@/components/bulk/BillingPanels'
import {
  emailInvoiceSent, emailReminder, emailPaid, emailDesign, emailNamesDue, emailShipped, emailNotFound,
  type Email, type EmailContext, type EmailRace,
} from '@/lib/charityEmails'

type Runner = { runnerName: string; raceName?: string | null; raceYear?: number | null; researched: boolean; researchStatus: string | null; completed: boolean; send: { state: string } | null }
export type CharityOrder = { steps?: Record<string, string> | null; paymentStatus?: 'not_sent' | 'sent' | 'paid'; runners?: Runner[] }
export type Step = { key: string; title: string; detail?: string; done: boolean; manual?: boolean; email?: Email; emailLabel?: string }

const short = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : 'date not set'
const DAY = 864e5

/** The charity's steps, in order, each with its email filled in. `next` is the first not done. */
export function charitySteps({ order, billing, intakeLink, runnerLink, me }: { order: CharityOrder; billing: Billing; intakeLink: string; runnerLink: string; me: string }) {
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
    contact: (billing.contactName || '').trim().split(/\s+/)[0] || '', charity: billing.partnerName, me,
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
    { key: 'invoice', title: 'Build the Shopify invoice', detail: 'Check the total against what you quoted.', done: Boolean(billing.shopifyDraftId) || pay !== 'not_sent' },
    { key: 'send', title: 'Email the invoice, then the "what happens next" email a minute later', detail: 'Shopify emails the invoice; then copy this email and send it from Gmail.', done: pay !== 'not_sent', email: emailInvoiceSent(ctx) },
    { key: 'paid', title: 'Invoice paid', detail: paid ? undefined : pay === 'sent' ? `Sent ${sentDays === 0 ? 'today' : `${sentDays} day${sentDays === 1 ? '' : 's'} ago`}. It turns Paid on its own. After 3 days, send the reminder.` : 'No design work and no runner link until it is.', done: paid, ...(pay === 'sent' ? { email: emailReminder(ctx), emailLabel: 'Copy reminder' } : {}) },
    { key: 'runnerLinkSent', title: 'Send them the runner list link', detail: 'The email has both links in it: theirs, and the one their runners can fill in themselves.', done: Boolean(ticked.runnerLinkSent), manual: true, email: emailPaid(ctx) },
    ...(cobranded ? [
      { key: 'logoReceived', title: 'Logo in, and passed to the designers', detail: 'High-res, vector if they have one. Post it in Slack for the designers.', done: Boolean(ticked.logoReceived), manual: true },
      { key: 'beigeOk', title: 'They are fine with the logo in beige', detail: 'Our default, so it matches the print.', done: Boolean(ticked.beigeOk), manual: true },
      { key: 'designApproved', title: 'They approved the co-branded design', detail: 'Send the mockup and wait for the thumbs up before uploading files.', done: Boolean(ticked.designApproved), manual: true, email: emailDesign(ctx) },
      { key: 'files', title: `Co-branded file${files.length === 1 ? '' : 's'} uploaded and checked`, detail: files.length ? `${files.filter(f => f.file?.ok).length} of ${files.length} ready. Upload them under Co-branded files.` : undefined, done: files.length > 0 && files.every(f => f.file?.ok) },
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
  return { steps, next: steps.find(s => !s.done) || null, done: steps.filter(s => s.done).length, ctx, races }
}

