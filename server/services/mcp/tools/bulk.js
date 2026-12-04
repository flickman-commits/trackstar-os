/**
 * Bulk orders: prepaid prints for a race partner, a charity team or a company,
 * for one race or spread over several.
 *
 * Read: where every open order stands. Write: set one up from what the buyer
 * asked for (create_bulk_order), load its runners (add_bulk_runners), and,
 * for whoever invoices bulk orders, build the Shopify invoice and email it
 * (build_bulk_invoice, send_bulk_invoice). All of it is the same domain code
 * the Bulk tab uses (server/domain/bulk), so the rules are the same: charity
 * tiers, the discount limit, one size and frame per order.
 */
import { z } from 'zod'
import prisma from '../../../../api/_lib/prisma.js'
import { ToolError } from '../server.js'
import { bulkIntakeUrl } from '../../../lib/links.js'
import { can } from '../../../../api/_lib/roles.js'
import { addressComplete, racesOf, parseRunnerList, addRunners } from '../../../domain/bulk/bulkOrders.js'
import { createBulkOrder, loadBilling, quote, buildInvoice, sendInvoice, frameOptions } from '../../../domain/bulk/billing.js'
import { publicPrintCatalog } from '../../../domain/catalog/printCatalog.js'
import { appBaseUrl } from '../../../lib/links.js'
import { getCanonicalRaceName } from '../../../scrapers/index.js'
import { charityTier } from '../../../domain/bulk/charityTiers.js'
import { daysLate, mayHoldLinks, linkField } from './orders.js'

const STATUS_LABEL = { collecting: 'Collecting runner info', fulfillment: 'In fulfillment', submitted: 'Sent to Artelo' }

function progress(runners) {
  return {
    runners: runners.length,
    withAddress: runners.filter(r => addressComplete(r.shippingAddress)).length,
    researched: runners.filter(r => r.researchedAt).length,
    withFile: runners.filter(r => r.productionFileUrl).length,
    completed: runners.filter(r => r.status === 'completed').length,
  }
}

function shape(b, runners, links) {
  return {
    number: b.number,
    partner: b.partnerName,
    race: `${b.raceName} ${b.raceYear}`,
    races: racesOf(b).length > 1 ? racesOf(b).map(l => ({ race: l.raceName ? `${l.raceName} ${l.raceYear}` : 'To be decided', prints: l.quantity })) : undefined,
    status: STATUS_LABEL[b.status] || b.status,
    quantityInvoiced: b.quantity,
    paid: Boolean(b.paidAt),
    product: `${b.productSize} ${b.frameType}`,
    raceDate: b.raceDate || null,
    dueDate: b.dueDate || null,
    daysLate: b.dueDate && b.status !== 'submitted' ? daysLate(b.dueDate) : undefined,
    assignee: b.assignee?.firstName || null,
    hasProductionFile: Boolean(b.productionFileUrl),
    progress: progress(runners),
    ...linkField('intakeLink', bulkIntakeUrl(b.intakeToken), links),
    notes: b.notes || undefined,
  }
}

const RUNNER_SELECT = { shippingAddress: true, researchedAt: true, productionFileUrl: true, status: true }

const dollars = cents => Math.round(cents) / 100
const norm = v => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Domain errors meant for the person (BulkError and the like) read as written; anything else stays a short failure. */
async function readable(fn) {
  try { return await fn() } catch (err) {
    if (err?.expose && !(err instanceof ToolError)) throw new ToolError(err.message)
    throw err
  }
}

/** Prices, discounts and invoices: admins and whoever has "Invoice bulk orders". */
const seesMoney = async principal => Boolean(principal?.user) && (principal.role === 'admin' || await can(principal, 'bulk.invoice'))

/** The one race a phrase means ("Tokyo", "NYC Half"), from the store's prints, or a ToolError listing the choices. */
export async function resolveRace(phrase) {
  const races = [...new Set((await publicPrintCatalog()).map(p => p.race).filter(Boolean))]
  // The names a race goes by ("New York City Marathon") are the scrapers' to know.
  const known = getCanonicalRaceName(String(phrase).trim())
  if (known && races.includes(known)) return known
  const want = norm(phrase)
  const exact = races.filter(r => norm(r) === want)
  if (exact.length === 1) return exact[0]
  const words = want.split(' ')
  const hits = races.filter(r => { const have = norm(r).split(' '); return words.every(w => have.includes(w)) })
  if (hits.length === 1) return hits[0]
  // "Tokyo" alone means the marathon when there is one.
  const marathon = hits.filter(r => /marathon/i.test(r) && !/half/i.test(r))
  if (marathon.length === 1 && !/half|10k|5k|mile/i.test(phrase)) return marathon[0]
  if (!hits.length) {
    const near = races.filter(r => words.some(w => w.length > 2 && !['marathon', 'half', 'the'].includes(w) && norm(r).includes(w))).slice(0, 8)
    if (near.length) throw new ToolError(`No race print is called "${phrase}". Closest in the store: ${near.join('; ')}. Use one of those names, or count the prints as undecided.`)
  }
  if (!hits.length) throw new ToolError(`No race print in the store matches "${phrase}". If it is a race we have no design for yet, a race partner order with newDesign: true takes the name as typed; otherwise count those prints as undecided.`)
  throw new ToolError(`"${phrase}" matches ${hits.length} races: ${hits.slice(0, 10).join('; ')}. Say which.`)
}

/** "black oak", "natural", "unframed" -> our frame value, from what the store sells today. */
export async function resolveFrame(phrase) {
  const frames = await frameOptions()
  const words = v => norm(v).split(' ').filter(w => w && w !== 'premium' && w !== 'frame')
  const want = words(phrase)
  const hit = want.length ? frames.filter(f => [f.value, f.label].some(x => want.every(w => words(x).includes(w)))) : []
  if (hit.length === 1) return hit[0].value
  throw new ToolError(`Which frame? The store sells: ${frames.map(f => f.label).join(', ')}.`)
}

async function findOrder(number) {
  const b = await prisma.bulkOrder.findFirst({ where: { number: { equals: String(number).trim(), mode: 'insensitive' } } })
  if (!b) throw new ToolError(`No bulk order called "${number}".`)
  return b
}

/** What the invoice will say, small: the lines, the discount, the total, and what we keep. */
function quoteShape(q) {
  return {
    lines: q.lines.map(l => ({ race: l.raceName ? `${l.raceName} ${l.raceYear}` : 'To be decided', prints: l.quantity, each: l.unitCents ? dollars(l.unitCents) : null })),
    subtotal: dollars(q.subtotalCents), discount: dollars(q.discountCents), percentOff: q.percentOff, total: dollars(q.totalCents),
    weKeep: q.keep ? { amount: dollars(q.keep.keepCents), percent: q.keep.marginPercent, costPerPrint: dollars(q.keep.unitCostCents) } : undefined,
    stillNeeded: q.missing.length ? q.missing : undefined,
  }
}

const address = z.object({
  address1: z.string().min(2).max(120), address2: z.string().max(60).optional(), city: z.string().min(1).max(60),
  province: z.string().min(2).max(40).describe('State, as a two-letter code when you know it'), zip: z.string().min(3).max(12), country: z.string().max(2).default('US'),
})
const orderNumber = z.string().min(4).max(20).describe('The bulk order number, like BULK-0012')

export const bulkTools = [
  {
    name: 'bulk_orders_status',
    title: 'Bulk orders status',
    description: 'Every bulk run not yet sent to Artelo: partner, race, due date, paid or not, who runs it, and how far along the runners are (addresses, research, files). The intake link only for admins and people who approve designs; others see hasIntakeLink. Pass a number for one run, sent ones included.',
    scope: 'read',
    readOnly: true,
    input: { number: z.string().max(20).optional().describe('A run number like BULK-0007 for one run in full.') },
    async handler({ number } = {}, { principal } = {}) {
      const links = await mayHoldLinks(principal)
      if (number) {
        const b = await prisma.bulkOrder.findFirst({ where: { number: { equals: number.trim(), mode: 'insensitive' } }, include: { assignee: { select: { firstName: true } } } })
        if (!b) throw new ToolError(`No bulk run called "${number}".`)
        const runners = await prisma.order.findMany({ where: { bulkOrderId: b.id }, select: { ...RUNNER_SELECT, runnerName: true, runnerNameOverride: true, lineItemIndex: true }, orderBy: { lineItemIndex: 'asc' } })
        return {
          ...shape(b, runners, links),
          runnersMissingAddress: runners.filter(r => !addressComplete(r.shippingAddress)).map(r => r.runnerNameOverride || r.runnerName),
          runnersNotResearched: runners.filter(r => !r.researchedAt).map(r => r.runnerNameOverride || r.runnerName),
        }
      }
      const list = await prisma.bulkOrder.findMany({ where: { status: { not: 'submitted' } }, orderBy: [{ dueDate: 'asc' }, { createdAt: 'desc' }], include: { assignee: { select: { firstName: true } } } })
      const all = list.length ? await prisma.order.findMany({ where: { bulkOrderId: { in: list.map(b => b.id) } }, select: { ...RUNNER_SELECT, bulkOrderId: true } }) : []
      return { open: list.length, runs: list.map(b => shape(b, all.filter(r => r.bulkOrderId === b.id), links)) }
    },
  },
  {
    name: 'create_bulk_order',
    title: 'Create a bulk order',
    description: 'Set up a bulk order from what a buyer asked for (an email, a call, a screenshot): who is buying, which races and how many prints for each, the size and frame, and the terms. One order holds several races; prints the buyer has not assigned yet go in undecidedPrints and can be given to a race later. Before calling, make sure you know the organization, the print count per race, and the frame; ask the person for anything the message does not say rather than guessing, and read the details back to them first. A charity\'s tier follows the total: under 30 our standard print at 20% off, 30 to 99 co-branded at 20%, 100 or more co-branded at 25%; leave printKind and discount out to get the tier\'s. A price we already quoted goes in pricePerPrint with a discountNote saying when. The discount is only taken from someone who invoices bulk orders. This creates the order only: no invoice is built and nothing is sent to the buyer. The invoice needs a billing address and a contact email.',
    scope: 'write',
    readOnly: false,
    input: {
      partnerType: z.enum(['charity', 'race', 'corporate']).describe('charity: a charity team. race: a race buying for its own runners. corporate: a company.'),
      organization: z.string().min(2).max(120),
      contactName: z.string().max(80).optional(),
      contactEmail: z.string().email().optional().describe('Where the invoice goes'),
      billingAddress: address.optional().describe('Needed before the invoice can be built; Shopify charges sales tax from it'),
      races: z.array(z.object({
        race: z.string().min(2).max(120).describe('The race as the buyer wrote it: "Tokyo", "NYC Half". Matched to a print in the store.'),
        year: z.number().int().min(2020).max(2100),
        prints: z.number().int().min(1).max(5000),
        events: z.string().max(300).optional().describe('An internal note when several distances were sold: "Full 5, Half 4"'),
      })).min(1).max(40),
      undecidedPrints: z.number().int().min(0).max(5000).default(0).describe('Prints paid for now and given to a race later'),
      size: z.enum(['8x10', '12x18', '16x24']).default('12x18'),
      frame: z.string().min(3).max(40).describe('black oak, natural oak or unframed: one for the whole order'),
      printKind: z.enum(['standard', 'cobranded']).optional().describe('cobranded puts their logo on the print. Left out: a charity gets its tier\'s, anyone else standard.'),
      newDesign: z.boolean().default(false).describe('Race partner only, one race: we have no design for this race yet, so a design order opens in Partners and the race name is kept as typed'),
      discountPercent: z.number().min(0).max(100).optional(),
      pricePerPrint: z.number().min(1).max(2000).optional().describe('Dollars each, when we quoted a price rather than a percent'),
      discountNote: z.string().max(300).optional().describe('Internal: why the discount, or when the price was quoted. Never on the invoice.'),
      shipping: z.enum(['runner', 'organization']).default('runner').describe('runner: each print to its runner\'s door. organization: all to one address.'),
      shipToAddress: address.optional().describe('Only when shipping is organization'),
      notes: z.string().max(1000).optional().describe('Internal notes'),
    },
    async handler(a, { principal }) {
      if (a.discountPercent != null && a.pricePerPrint != null) throw new ToolError('Give a percent off or a price per print, not both.')
      if (a.shipping === 'organization' && !a.shipToAddress) throw new ToolError('Shipping everything to the organization needs the ship-to address.')
      if (a.newDesign && (a.partnerType !== 'race' || a.races.length !== 1 || a.undecidedPrints)) throw new ToolError('A new design is for a race partner with one race.')
      const money = await seesMoney(principal)
      const frameType = await resolveFrame(a.frame)
      const lines = []
      for (const r of a.races) lines.push({ raceName: a.newDesign ? r.race.trim() : await resolveRace(r.race), raceYear: r.year, quantity: r.prints, eventNote: r.events })
      if (a.undecidedPrints) lines.push({ tbd: true, quantity: a.undecidedPrints })
      const total = lines.reduce((n, l) => n + l.quantity, 0)
      const tier = a.partnerType === 'charity' ? charityTier(total) : null
      const discount = !money ? {}
        : a.pricePerPrint != null ? { discountKind: 'price', unitPriceDollars: a.pricePerPrint, discountNote: a.discountNote }
        : a.discountPercent != null ? (a.discountPercent > 0 ? { discountKind: 'percent', discountPercent: a.discountPercent, discountNote: a.discountNote } : {})
        : tier ? { discountKind: 'percent', discountPercent: tier.discountPercent, discountNote: a.discountNote || `Charity program, tier ${tier.tier}` } : {}
      const withName = (addr, extra) => addr ? { ...addr, ...extra } : null
      const order = await readable(() => createBulkOrder({
        partnerType: a.partnerType, partnerName: a.organization, contactName: a.contactName, contactEmail: a.contactEmail,
        billingAddress: withName(a.billingAddress, { company: a.organization, name: a.contactName || '' }),
        printKind: a.newDesign ? 'standard' : a.printKind || (tier?.cobranded ? 'cobranded' : 'standard'), newDesign: a.newDesign || undefined,
        ...discount, shipping: a.shipping, shipToAddress: a.shipping === 'organization' ? withName(a.shipToAddress, { company: a.organization, name: a.contactName || '' }) : null,
        productSize: a.size, frameType, lines,
        notes: [a.notes, `Created through the MCP by ${principal.name}`].filter(Boolean).join('\n'),
      }, principal.user, { admin: principal.role === 'admin' }))
      const q = money ? await readable(() => quote(order.id)).catch(() => null) : null
      const next = []
      if (!order.contactEmail) next.push('the contact email')
      if (!order.billingAddress) next.push('the billing address')
      return {
        summary: `Created bulk order ${order.number} for ${order.partnerName} (${order.quantity} prints${order.lines.length > 1 ? ` over ${order.lines.filter(l => l.raceName).length} races` : `, ${order.raceName} ${order.raceYear}`})`,
        number: order.number, organization: order.partnerName, prints: order.quantity,
        races: order.lines.map(l => ({ race: l.raceName ? `${l.raceName} ${l.raceYear}` : 'To be decided', prints: l.quantity, raceDate: l.raceDate, namesDue: l.namesDue })),
        product: `${order.productSize} ${order.frameType}`, printKind: order.printKind,
        tier: order.tier ? `Tier ${order.tier.tier}: ${order.tier.name}, ${order.tier.discountPercent}% off` : undefined,
        invoice: q ? quoteShape(q) : undefined,
        discountIgnored: !money && (a.discountPercent != null || a.pricePerPrint != null) ? 'The discount was left off: setting it needs the "Invoice bulk orders" permission.' : undefined,
        stillNeededForInvoice: next.length ? next : undefined,
        link: `${appBaseUrl()}/bulk/${order.number}`,
        nextStep: money ? 'Check the total against what was quoted, then build_bulk_invoice.' : 'Someone who invoices bulk orders builds and sends the invoice from the order.',
      }
    },
  },
  {
    name: 'add_bulk_runners',
    title: 'Add runners to a bulk order',
    description: 'Load runners into a bulk order from a list: a CSV with a header row (First Name, Last Name, Address, Address 2, City, State, Zip, Country, Email), or one full name per line when addresses come later. An order spread over several races needs the race these runners ran. A name already on that race is skipped. Bibs and times are never asked for; we look them up after the race.',
    scope: 'write',
    readOnly: false,
    input: {
      number: orderNumber,
      race: z.string().max(120).optional().describe('Which of the order\'s races, when it has several: "Tokyo"'),
      list: z.string().min(2).max(60000).describe('The runner list as text: CSV with a header row, or one name per line'),
    },
    async handler({ number, race, list }) {
      const bulk = await findOrder(number)
      const named = racesOf(bulk).filter(l => l.raceName)
      let line = null
      if (named.length > 1) {
        const want = norm(race)
        const hits = want ? named.filter(l => norm(`${l.raceName} ${l.raceYear}`).includes(want) || want.split(' ').every(w => norm(`${l.raceName} ${l.raceYear}`).includes(w))) : []
        if (hits.length !== 1) throw new ToolError(`Which race did these runners run? ${bulk.number} has: ${named.map(l => `${l.raceName} ${l.raceYear}`).join('; ')}.`)
        line = hits[0]
      }
      const { rows, problems } = parseRunnerList(list)
      if (!rows.length) throw new ToolError(`No runners could be read from that list.${problems.length ? ` ${problems.slice(0, 5).join(' ')}` : ''}`)
      const created = await readable(() => addRunners(bulk, rows, line ? { raceName: line.raceName, raceYear: line.raceYear } : null))
      const where = line ? `${line.raceName} ${line.raceYear}` : `${bulk.raceName} ${bulk.raceYear}`
      const entered = await prisma.order.count({ where: { bulkOrderId: bulk.id, bulkDnfAt: null, ...(line ? { raceName: line.raceName, raceYear: line.raceYear } : {}) } })
      return {
        summary: `Added ${created.length} runner${created.length === 1 ? '' : 's'} to bulk order ${bulk.number} (${where})`,
        number: bulk.number, race: where, added: created.length, alreadyOnList: rows.length - created.length,
        entered, of: line ? line.quantity : bulk.quantity,
        withoutAddress: rows.filter(r => !addressComplete(r.address)).length || undefined,
        problems: problems.length ? problems.slice(0, 20) : undefined,
      }
    },
  },
  {
    name: 'build_bulk_invoice',
    title: 'Build a bulk order invoice',
    description: 'Build (or rebuild) the Shopify invoice for a bulk order and return what it says: a line per race, the discount, the total, and what we keep after making and shipping every print. Nothing is sent to the buyer; show the person the total and wait for their go-ahead before send_bulk_invoice. Needs the order\'s billing address. A discount past 25% is an admin\'s (30% for a price we quoted, with a discount note). Call with preview: true to see the numbers without touching Shopify.',
    scope: 'write',
    cap: 'bulk.invoice',
    readOnly: false,
    input: { number: orderNumber, preview: z.boolean().default(false).describe('Only work out the numbers; build nothing') },
    async handler({ number, preview }, { principal }) {
      const bulk = await findOrder(number)
      if (bulk.paidAt) throw new ToolError(`${bulk.number} is already paid.`)
      if (preview) {
        const q = await readable(() => quote(bulk.id))
        return { summary: `Previewed the invoice for bulk order ${bulk.number} (nothing built)`, number: bulk.number, built: false, ...quoteShape(q) }
      }
      const out = await readable(() => buildInvoice(bulk.id, { admin: principal.role === 'admin' }))
      return {
        summary: `Built Shopify invoice ${out.draftName} for bulk order ${bulk.number} ($${dollars(out.quote.totalCents).toFixed(2)})`,
        number: bulk.number, built: true, invoice: out.draftName, ...quoteShape(out.quote),
        sendsTo: out.quote.order.contactEmail || null,
        nextStep: out.quote.order.contactEmail ? 'Show the person the total. When they say go, send_bulk_invoice with that total.' : 'The order has no contact email yet, so it cannot be emailed.',
      }
    },
  },
  {
    name: 'send_bulk_invoice',
    title: 'Email a bulk order invoice',
    description: 'Have Shopify email the built invoice to the order\'s contact. This reaches the buyer, so only after the person has seen the total from build_bulk_invoice and said to send it: pass that total back as confirmTotal, and the send is refused if it does not match the invoice. The order turns Paid on its own when they pay. For a charity, the follow-up "what happens next" email is on the order\'s Steps list, to send a minute later.',
    scope: 'write',
    cap: 'bulk.invoice',
    readOnly: false,
    input: {
      number: orderNumber,
      confirmTotal: z.number().min(0).describe('The invoice total in dollars the person approved'),
      message: z.string().max(1000).optional().describe('A short note at the top of Shopify\'s email'),
    },
    async handler({ number, confirmTotal, message }) {
      const bulk = await findOrder(number)
      if (bulk.paidAt) throw new ToolError(`${bulk.number} is already paid.`)
      if (!bulk.shopifyDraftId) throw new ToolError('Build the invoice first (build_bulk_invoice).')
      const q = await readable(() => quote(bulk.id))
      if (Math.abs(dollars(q.totalCents) - confirmTotal) > 0.005) throw new ToolError(`The invoice is for $${dollars(q.totalCents).toFixed(2)}, not $${confirmTotal.toFixed(2)}. Check the total with the person, rebuild the invoice if the order changed, and send again with the right total.`)
      const out = await readable(() => sendInvoice(bulk.id, { message }))
      return {
        summary: `Sent the invoice for bulk order ${bulk.number} to ${out.sentTo} ($${dollars(q.totalCents).toFixed(2)})`,
        number: bulk.number, sentTo: out.sentTo, total: dollars(q.totalCents),
        nextStep: (await loadBilling(bulk.id)).partnerType === 'charity' ? `A minute from now, send the "what happens next" email: Copy email on the Steps list at ${appBaseUrl()}/bulk/${bulk.number}` : undefined,
      }
    },
  },
]
