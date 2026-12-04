/**
 * The charity onboarding emails, filled in from a bulk order.
 *
 * The wording lives in Notion (Trackstar Charity Program > Charity Onboarding)
 * and is copied here so the order page can hand over each email with the
 * names, counts, dates and links already in it. Change the wording there
 * first, then here. Anything still in [brackets] is for the sender to fill in.
 */

export type EmailRace = { raceName: string; raceYear: number; quantity: number; entered: number; raceDate: string | null; namesDue: string | null }
export type EmailContext = {
  /** The contact's first name, the charity, and who is sending. */
  contact: string; charity: string; me: string
  quantity: number; size: string; framed: boolean; discountPercent: number | null
  invoiceLink: string | null; intakeLink: string; runnerLink: string
  cobranded: boolean
  /** The order's races with a name, soonest first. */
  races: EmailRace[]
  /** Prints not given to a race yet. */
  undecided: number
  /** Prints already sent to production, across every race. */
  sent: number
}
export type Email = { subject: string; body: string }

const day = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }) : '[date]'
const race = (r: EmailRace) => r.raceName
const prints = (c: EmailContext) => `${c.quantity} ${c.framed ? 'framed' : 'unframed'} ${c.size}`
const hi = (c: EmailContext) => `Hi ${c.contact || '[Name]'},`
const sign = (c: EmailContext) => c.me || '[Your name]'
const invoice = (c: EmailContext) => c.invoiceLink || '[invoice link]'
/** The first race still ahead, or the first on the order. */
export const nextRace = (c: EmailContext, after?: EmailRace | null) => {
  const from = after?.raceDate ? new Date(after.raceDate).getTime() : Date.now()
  return c.races.find(r => r.raceDate && new Date(r.raceDate).getTime() > from) || (after ? null : c.races[0] || null)
}

/** They said yes, but the invoice can't be built yet. */
export function emailNeeds(c: EmailContext): Email {
  return {
    subject: 'Re: [their thread]',
    body: [
      hi(c), '',
      `So glad to have ${c.charity} on board. I'm getting your order set up now and need a few things to finish it:`, '',
      '- Frame: black oak, natural oak, or unframed?',
      ...(c.cobranded ? ['- Your logo: a high-res file (vector if you have one)', '- Logo color: we usually set the logo in beige so it matches the print. Okay with you?'] : []),
      '- Billing address for the invoice', '',
      ...(c.undecided ? [`The ${c.undecided} you haven't assigned yet are no problem. They can go toward any race we have a print for, and you can decide later.`, ''] : []),
      "Once I have these, I'll send the invoice and we're off.", '',
      sign(c),
    ].join('\n'),
  }
}

/** One minute after the Shopify invoice goes out. Under 30 prints it is the short one: no logo, three days to pay. */
export function emailInvoiceSent(c: EmailContext): Email {
  if (!c.cobranded) {
    const one = c.races.length === 1 ? ` ${c.races[0].raceName}` : ''
    return {
      subject: 'Your Trackstar invoice',
      body: [
        hi(c), '',
        `I've set up your order: ${prints(c)}${one} prints${c.discountPercent ? ` with your ${c.discountPercent}% charity discount applied` : ''}. The invoice from Shopify should be in your inbox, and here's the link in case: ${invoice(c)}`, '',
        "The invoice is good for three days. Once it's paid, I'll send a link where you can add your runners' names and shipping addresses, and we take it from there: we look up each finish time and ship every print to the runner's door, 7 to 10 days after race day.", '',
        sign(c),
      ].join('\n'),
    }
  }
  return {
    subject: 'Your Trackstar invoice + next steps',
    body: [
      hi(c), '',
      `You're set up in our system. You should have an invoice from Shopify in your inbox for ${prints(c)} prints. If it didn't arrive, here's the link: ${invoice(c)}`, '',
      "Once that's paid, here's what happens:", '',
      `- Your ${c.quantity} prints are loaded into your account, ready to assign to runners.`,
      "- We send you a link to add your runners. Names and shipping addresses, race by race. You don't need the full list today.",
      '- We build your co-branded design with your logo and send it to you to approve.',
      "- After each race, we do the rest. We look up every runner's finish time and ship their print to their door, 7 to 10 days after race day.", '',
      'The only deadline on your side: runner names at least two weeks before each race.', '',
      "Excited to get these on your runners' walls.", '',
      sign(c),
    ].join('\n'),
  }
}

/** Three days after the invoice with no payment. */
export function emailReminder(c: EmailContext): Email {
  return {
    subject: c.cobranded ? 'Re: Your Trackstar invoice + next steps' : 'Re: Your Trackstar invoice',
    body: [
      hi(c), '',
      `Quick nudge on the invoice: ${invoice(c)}`, '',
      `As soon as it's paid, I'll send your runner list link${c.cobranded ? " and we'll start on your design" : ''}. Anything holding it up on your end that I can help with? Happy to adjust the invoice if your finance team needs something on it.`, '',
      sign(c),
    ].join('\n'),
  }
}

/** The order shows Paid: the runner list link goes out. */
export function emailPaid(c: EmailContext): Email {
  const first = nextRace(c)
  return {
    subject: "You're all set: add your runners here",
    body: [
      hi(c), '',
      `Payment received, thank you! Your ${c.quantity} prints are loaded and waiting for runners.`, '',
      `Add your runners here: ${c.intakeLink}`, '',
      `- Add them yourself, or send your runners this link so they can fill in their own name and address: ${c.runnerLink}`,
      "- Go race by race, whenever you know who's getting one. No need to do it all at once.",
      `- We need names at least two weeks before each race.${first ? ` First up for you: ${race(first)}, so by ${day(first.namesDue)}.` : ''}`, '',
      ...(c.cobranded ? ["Our designers are working on your co-branded design now. I'll send it over for your approval in the next few days.", ''] : []),
      sign(c),
    ].join('\n'),
  }
}

/** The designers sent back the co-branded files. */
export function emailDesign(c: EmailContext): Email {
  return {
    subject: `Your ${c.charity} x Trackstar print`,
    body: [
      hi(c), '',
      "Here's your co-branded print: [attach mockup or link]", '',
      "Your logo sits [bottom left], in beige to match the design. Each runner's print will carry their name, finish time, and race-day details.", '',
      `Reply with a thumbs up and we'll lock it in for ${c.races.length > 1 ? 'all your races' : 'your race'}. If you'd like the logo moved or resized, tell me and we'll adjust.`, '',
      sign(c),
    ].join('\n'),
  }
}

/** Three weeks before a race that still has prints without a runner. */
export function emailNamesDue(c: EmailContext, r: EmailRace): Email {
  return {
    subject: `${race(r)} runners due ${day(r.namesDue)}`,
    body: [
      hi(c), '',
      `${race(r)} is coming up on ${day(r.raceDate)}. You have ${r.quantity} prints set aside for it and we have ${r.entered} runner${r.entered === 1 ? '' : 's'} so far.`, '',
      `Could you add the rest by ${day(r.namesDue)}? Same link as before: ${c.intakeLink}`, '',
      ...(c.races.length > 1 ? ["If you'd rather move some of these to a different race, that works too. Just let me know.", ''] : []),
      sign(c),
    ].join('\n'),
  }
}

/** After a race, once its prints are approved and in production. */
export function emailShipped(c: EmailContext, r: EmailRace): Email {
  const left = Math.max(0, c.quantity - c.sent)
  const next = nextRace(c, r)
  return {
    subject: `${race(r)} prints are on their way`,
    body: [
      hi(c), '',
      `Congrats to your ${race(r)} team! All ${r.entered} prints are in production and ship straight to your runners over the next 7 to 10 days. Each runner gets tracking by email.`, '',
      ...(left && next ? [`You have ${left} prints left for your upcoming races. Next up: ${race(next)} on ${day(next.raceDate)}.`, ''] : []),
      "If any runners send you a photo of theirs on the wall, we'd love to see it.", '',
      sign(c),
    ].join('\n'),
  }
}

/** Research could not find some runners' results after the race. */
export function emailNotFound(c: EmailContext, r: EmailRace, names: string[]): Email {
  const n = names.length
  return {
    subject: `Quick question on ${n} ${race(r)} runner${n === 1 ? '' : 's'}`,
    body: [
      hi(c), '',
      `We found results for almost everyone on your ${race(r)} list. We couldn't find ${n === 1 ? 'this one' : `these ${n}`}:`, '',
      ...names.map(x => `- ${x}`), '',
      'Do you know if they finished, or if they ran under a different name? A bib number would let us find them right away.', '',
      "If they didn't finish, no problem. We won't print those, and we'll refund you for them.", '',
      sign(c),
    ].join('\n'),
  }
}

/** They want a logo on fewer than 30 prints. */
export function emailLogoUnder30(c: EmailContext): Email {
  return {
    subject: 'Re: [their thread]',
    body: [
      hi(c), '',
      'I checked with Matt on this. Co-branded prints start at 30 units, since each one means new design files for every race.', '',
      'Two ways to go from here:', '',
      `- Under 30: our standard race prints at ${c.discountPercent || 20}% off. Same print, without the logo.`,
      '- 30 or more: your logo on every print, across any races your team runs.', '',
      'Happy to set up either one.', '',
      sign(c),
    ].join('\n'),
  }
}
