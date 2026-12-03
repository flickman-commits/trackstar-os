/**
 * One status per standard order, worked out from everything the tool knows:
 * the research record, the race row, the newest render, the photo. The table
 * shows it and filters by it; the order view explains it. Nothing else should
 * invent a status vocabulary.
 *
 * Five stages, in the order a person cares about them:
 *   review          a design is waiting for a yes or no
 *   hold            approved, in hold: waiting out the customer's 48-hour change window
 *                   (orders/changeWindow.js), or held by an open Support conversation
 *                   (support/holdsPrint.js). Nothing to do; it goes on its own.
 *   attach          approved: on its way to Artelo production (arteloSend.js), held, or approved
 *                   without sending, for a person to send or attach by hand. One Artelo would
 *                   not take is under action, with Artelo's reason.
 *   action          the script is stuck and a person has to do something (reason says what)
 *   needs_research  no result yet and nothing stops the lookup (brief; the import does it)
 *   waiting         nothing to do until something outside happens (race day, results, a worker, a payment)
 *   done            completed
 *
 * `reason` is one short line for the table; `fix` is the sentence for the
 * order view, what to actually do. `kind` groups the actions: data (fix the
 * order's numbers), setup (scraper, production file, race data), render.
 */
import { printBlockers } from '../races/verification.js'
import { isTriathlon, triathlonMissing } from './triathlon.js'
import { resolveTemplate, SIZES, TRI_TEMPLATE, printTitleOf } from '../render/spec.js'
import { sendStateOf } from '../render/sendState.js'
import { noEditionFor, triathlonTitleFor } from '../../scrapers/index.js'
import { awaitingLaterPhoto } from './photoLaterState.js'
import { arteloHoldText } from '../../lib/arteloHolds.js'

const RESULT_STATES = new Set(['found'])
// The oldest race year anyone builds a scraper for (Matt, 2026-10-21).
export const SCRAPER_MIN_YEAR = 2020

/**
 * Has the race happened? Only a clear "not yet" waits: a race date still
 * ahead in this year or later, or no date and a year still ahead. Anything
 * unsure counts as run, so the order shows in Action where someone looks,
 * not in Race not run yet where nobody does (Matt, 2026-11-12). No date and
 * this year used to count as not run, which hid races that had happened.
 */
export function raceRun(race, year, now = new Date()) {
  const thisYear = now.getUTCFullYear()
  if (!race?.raceDate) return !(year && year > thisYear)
  const ahead = new Date(race.raceDate).getTime() > now.getTime()
  return !(ahead && (!year || year >= thisYear))
}

/**
 * @param {object} p
 * @param {object} p.order           the Order row (status, raceName/raceYear + overrides, hadNoTime, photoPath, photoPlacedAt)
 * @param {object|null} p.research   newest RunnerResearch row
 * @param {object|null} p.race       the Race row for the order's race and year
 * @param {object|null} p.render     newest RenderJob (status, review, error, reviewNote)
 * @param {boolean} p.hasScraper
 * @param {Set<string>} p.templates  template keys that are enabled and checked ok
 * @param {Set<string>} p.noTimeGaps "template|size" pairs that cannot print a no-time order
 * @param {boolean} p.photoUnpaid
 * @param {boolean} [p.photoMissing] paid for the Photo Add-On, no photo came with the order
 * @param {boolean} p.workerOnline
 * @param {Date|string|null} [p.waitingOnCustomer] since when Support has been waiting on this customer's reply
 * @param {Date|string|null} [p.emailBounced]      when our last email to this customer came back undeliverable
 */
/** "Thu 3:15 PM", Eastern: when a print in hold goes. */
export function holdUntil(at) {
  return new Date(at).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' })
}

/** An approved print: where it is on the way to production (server/domain/render/sendState.js). */
function approvedStage(render, stage) {
  const s = sendStateOf({ ...render, review: 'approved' })
  if (s?.state === 'support') return stage('hold', 'Support conversation open', { threadId: s.threadId || null, fix: `Approved, and held from production while a Support conversation with ${s.reason.replace(/^Support conversation open with /, '') || 'the customer'} is open, in case they are asking for a change. Closing the conversation releases it within 15 minutes. Send anyway sends it now.` })
  if (s?.state === 'queued' && s.inHold) return stage('hold', `In hold until ${holdUntil(s.at)}`, { fix: `Approved. It waits out the customer's 48-hour window to ask for a change, then goes to Artelo production on its own at ${holdUntil(s.at)} ET, unless a Support conversation about it is open then. Send right away skips the wait; Hold keeps it back.` })
  if (s?.state === 'held') return stage('attach', 'Held', { fix: `Approved, and held from production${s.by ? ` by ${s.by}` : ''}. Send it to production when it is ready, or attach it in Artelo by hand.` })
  if (s?.state === 'waiting') return stage('attach', 'Uploaded, waiting on other prints', { fix: 'Attached to its item in Artelo. The Artelo order goes to production once every print on it has its design. Mark it complete if the rest is handled in Artelo.' })
  if (s?.state === 'manual') return stage('action', 'Expedite shipping in Artelo', { kind: 'artelo', fix: 'Attached in Artelo. Change the shipping to UPS Next Day Air Saver (under $40) and send it to production there. It completes here on its own.' })
  if (s?.state === 'blocked') return stage('action', 'Artelo would not take it', { kind: 'artelo', fix: `${s.reason.replace(/\.$/, '')}. ${s.next ? 'The tool tries again on its own.' : 'Sort it out in Artelo, then Send to production.'}` })
  if (s?.state === 'queued') return stage('attach', 'Sending to production', { fix: 'Approved. It is attached in Artelo and sent to production in a few minutes, unless someone holds it.' })
  return stage('attach', 'Attach in Artelo', { fix: 'The print is approved and in the Artelo library (Orders folder), but was not sent. Send it to production, or attach it in Artelo by hand and mark the order done.' })
}

/** The stages a person can move an order to by hand, as the queues name them. */
export const OVERRIDE_STAGES = { review: 'Review', action: 'Action', waiting: 'Waiting', hold: 'Approved' }

/** What a manual move is checked against: the worked-out stage and reason when it was made. */
export const overrideBasis = p => `${p?.stage || ''}|${p?.reason || ''}`

/**
 * The order's stage, with a manual queue move on top (orders/queueOverride.js,
 * Eli 2026-11-15). The move holds only while the worked-out stage is the one
 * it was made from: new research, a new design, an approval or a send changes
 * that, and the order goes back to its own queue instead of sitting where a
 * person once put it. A completed order is never overridden.
 */
export function pipelineFor(args) {
  const base = computePipeline(args)
  const o = args.order?.queueOverride
  if (!o || !OVERRIDE_STAGES[o.stage] || base.stage === 'done' || o.basis !== overrideBasis(base)) return base
  const when = o.at ? new Date(o.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''
  return {
    stage: o.stage,
    reason: `Moved to ${OVERRIDE_STAGES[o.stage]}`,
    kind: base.kind,
    fix: `${o.note ? `${o.note}. ` : ''}Moved here by ${o.by || 'someone'}${when ? ` on ${when}` : ''} from "${base.reason}". It goes back on its own when the order changes.`,
    overridden: { from: base.stage, fromReason: base.reason, by: o.by || null, at: o.at || null, note: o.note || null },
  }
}

// Paid for the Photo Add-On and no photo came with the order (9643 shipped without it).
const PHOTO_MISSING = { kind: 'data', fix: 'The customer paid for the Photo Add-On but no photo came with the order. Ask them for it (Email customer) and attach it with Add photo. If they want it without a photo, refund the Photo Add-On in Shopify. It does not render until one of those happens.' }

/**
 * A print that came with no personalization at all: no runner name from the
 * order, none typed in, and no result on file. It imports as "Unknown
 * Runner", which no lookup can find, so it used to read as a lookup that
 * missed. Buy again on the customer's account page does this (9643: it
 * rebuilds the cart from the products alone), and so can a cart link.
 */
export function noPersonalization(order, research) {
  if (order.runnerNameOverride?.trim()) return false
  if (research?.researchStatus === 'found') return false
  const n = String(order.runnerName || '').trim()
  return !n || /^unknown runner$/i.test(n)
}

function computePipeline({ order, research, race, render, hasScraper, templates, noTimeGaps, photoUnpaid, photoMissing = false, workerOnline, waitingOnCustomer = null, emailBounced = null }) {
  const raceName = order.raceNameOverride ?? order.raceName
  const year = order.yearOverride ?? order.raceYear
  const stage = (s, reason, extra = {}) => ({ stage: s, reason, ...extra })

  // Artelo is holding it (server/domain/orders/arteloMismatch.js): nothing
  // prints until someone acts there, whatever the tool thinks of the design.
  // Ahead of Completed: an order marked complete here and held in Artelo (its
  // billing failed, an address to review) has not printed, and read as Done,
  // so nobody saw it (Matt, 2026-12-03).
  if (order.arteloHold === 'Missing Designs') return stage('action', 'Not sent in Artelo', { kind: 'artelo', fix: 'This was marked complete, but Artelo still has the order as Missing Designs. Attach the design in Artelo (or Send to production if it was approved here), then complete it.' })
  if (order.arteloHold) { const h = arteloHoldText(order.arteloHold); return stage('action', h.label, { kind: 'artelo', fix: h.fix }) }
  if (order.status === 'completed') return stage('done', 'Completed')
  if (order.status === 'flagged') return stage('action', 'Flagged', { kind: 'data', fix: order.flagReason || 'This order was flagged. Resolve the flag.' })

  // We asked the customer something (Support has the conversation waiting on
  // them): nothing to review or fix until they answer. An approved print
  // already on its way to Artelo keeps its own status. Their reply reopens the
  // conversation, and the order's real status comes back.
  // Our email to them never arrived: nobody is waiting on anything until a person finds the right address.
  if (emailBounced && !(render?.status === 'done' && render.review === 'approved')) return stage('action', 'Email bounced', { kind: 'data', fix: `Our email to ${order.customerEmail || 'the customer'} came back undeliverable (${new Date(emailBounced).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}). Find the right address (the Shopify order, or a phone number), put it under Email in the right-hand panel, then Email customer again.` })
  if (waitingOnCustomer && !(render?.status === 'done' && render.review === 'approved')) return stage('waiting', 'Waiting on customer', { fix: 'Our last email asked the customer something and they have not answered. This goes back to its usual status when they reply. Open the conversation from the order to see what was asked; Not waiting there if it needed no answer.' })
  // A design waiting for review comes first: it is the one thing the tool wants from a person.
  if (render?.status === 'done' && render.review === 'pending') return stage('review', 'Ready for review')
  if (render?.status === 'queued' || render?.status === 'rendering') return stage('waiting', workerOnline ? 'Rendering' : 'Waiting for the renderer', { fix: workerOnline ? 'Illustrator is making the print.' : 'No render worker is online. The print renders when one checks in.' })
  // A design with no photo window cannot take the customer's photo: that is a hand job, not a failure to retry.
  if (render?.status === 'failed' && /no photo window/i.test(render.error || '')) return stage('action', 'Make by hand', { kind: 'setup', fix: 'This design has no photo window, and the order has a customer photo. Make this design by hand.' })
  if (render?.status === 'failed') return stage('action', 'Render failed', { kind: 'render', fix: / failed: /.test(render.error || '') ? `${render.error} It also renders again on its own once the order's data changes.` : `The render failed: ${render.error || 'unknown error'}. Fix the cause; it renders again on its own once the order's data changes, or use Re-render.` })
  if (render?.status === 'done' && render.review === 'approved') return approvedStage(render, stage)
  if (render?.status === 'done' && render.review === 'rejected') return stage('action', 'Design rejected', { kind: 'data', fix: `The design was rejected: ${render.reviewNote || 'no note'}. Fix the data; a new design renders on the next import.` })

  // Nothing to look up until the customer tells us who ran: ask for all of it in one email (Missing details).
  if (noPersonalization(order, research)) {
    const need = ["the runner's name", ...(year ? [] : ['the year']), 'the bib', ...(photoMissing ? ['the photo they paid for'] : [])]
    const list = need.length > 1 ? `${need.slice(0, -1).join(', ')} and ${need[need.length - 1]}` : need[0]
    return stage('action', 'No personalization', { kind: 'data', fix: `The order came with no personalization (often Buy again on the customer's account page, which drops it). Email the customer for ${list} (Email customer > Missing details), then enter them on the order.${photoMissing ? ' Attach the photo with Add photo.' : ''}` })
  }

  // Race and setup problems: things only a person (or a developer) can change.
  if (!raceName) return stage('action', 'Unknown race', { kind: 'setup', fix: 'The tool could not tell which race this is. Set the race on the order.' })
  if (!year || order.status === 'missing_year') return stage('action', 'Year missing', { kind: 'data', fix: 'The order does not say which year. Ask the customer or read it off the order, then set it.' })
  // The race did not run that year (moved, cancelled): the year is wrong, not early.
  const noEdition = noEditionFor(raceName, year)
  if (noEdition) return stage('action', `No ${year} race`, { kind: 'data', fix: `${raceName} did not run in ${year}. ${noEdition.replace(/\.?$/, '.')} Ask the customer which year they ran it, then set the year.` })

  // Triathlons: one design for all of them, no scrapers. A person enters the
  // result; until every field is there it is manual research, never "needs a scraper".
  if (isTriathlon(order)) {
    // Order of work: a known future race waits; otherwise the result comes
    // first (entering it puts the race on file, which Race > Edit needs), then
    // the race date, then the weather.
    if (race?.raceDate && !order.renderBeforeRace && !raceRun(race, year)) return stage('waiting', 'Race not run yet', { fix: `${raceName} ${year} has not happened yet.` })
    const missing = triathlonMissing(research)
    // IRONMAN races have a scraper (IronmanScraper): say what its lookup found.
    // Every other triathlon, and whatever the lookup could not fill, is by hand.
    const triRs = research?.researchStatus || null
    if (missing.length && hasScraper && triRs !== 'no_scraper') {
      if (!research) return stage('needs_research', 'Needs research', { fix: 'No lookup has run for this order yet. It runs on the next import, or run it now.' })
      if (triRs === 'upstream_error') return stage('action', 'Timing site down', { kind: 'data', fix: 'The IRONMAN results site was down when the lookup ran. Run research again.' })
      if (triRs === 'ambiguous') return stage('action', 'Pick a match', { kind: 'data', fix: 'More than one athlete matches. Confirm which one on the IRONMAN results page, then accept the match.' })
      if (triRs === 'not_found') return stage('action', 'Runner not found', { kind: 'data', fix: `The athlete was not among the finishers. ${research.researchNotes && /no finish time/.test(research.researchNotes) ? `${research.researchNotes} ` : ''}Check the name, race and year, research again, or enter the result by hand under Runner > Edit.` })
      if (triRs === 'year_not_configured') return stage('action', year < SCRAPER_MIN_YEAR ? 'Research by hand' : 'Needs a scraper', { kind: year < SCRAPER_MIN_YEAR ? 'data' : 'setup', fix: year < SCRAPER_MIN_YEAR ? `Scrapers only cover ${SCRAPER_MIN_YEAR} and later. Find the athlete on the race's results site and enter the ${missing.join(', ')} under Runner > Edit.` : `The ${raceName} scraper is not wired up for ${year}. A developer adds this year's subevent id, or enter the result by hand.` })
      if (triRs === 'found') return stage('action', 'Needs manual research', { kind: 'data', fix: `The IRONMAN result is in, but it has no ${missing.join(', ')} (a leg shortened or canceled that year shows no distance). Read it off the race's results page and enter it under Runner > Edit.` })
    }
    if (missing.length) return stage('action', 'Needs manual research', { kind: 'data', fix: `Triathlons are researched by hand. Find the athlete on the race's results site and enter the ${missing.join(', ')} under Runner > Edit.` })
    if (!race?.raceDate) return stage('action', 'Needs race date', { kind: 'data', fix: `${raceName} ${year} has no race date. Add it with a source under Race > Edit; the weather follows from it.` })
    const blockers = printBlockers(race)
    if (blockers.length === 1 && /not confirmed/.test(blockers[0])) return stage('action', 'Confirm weather', { kind: 'data', fix: 'The weather for this race year is calculated but nobody has checked it. Open the breakdown (source), then Confirm.' })
    if (blockers.length) return stage('action', 'Needs race data', { kind: 'data', fix: `${blockers.join('. ')}.` })
    // An IRONMAN race renders from the Triathlon design once its file is
    // checked (render/spec.js TRI_TEMPLATE); any other triathlon has no title
    // we can print, so it is made by hand.
    if (!templates.has(TRI_TEMPLATE) || !(printTitleOf(order) || triathlonTitleFor(raceName)) || !SIZES.includes(order.productSize) || order.hadNoTime) return stage('action', 'Make by hand', { kind: 'setup', fix: 'Everything for this triathlon print is here. Make it from the triathlon design, then mark it complete.' })
    if (awaitingLaterPhoto(order)) return stage('waiting', 'Waiting on photo', { fix: 'The customer chose to add their photo after the race. The print renders once it is in.' })
    if (photoUnpaid) return stage('waiting', 'Photo not paid', { fix: 'The customer has not paid for the photo add-on yet. The print renders once Shopify reads paid.' })
    if (photoMissing) return stage('action', 'Photo paid, none sent', PHOTO_MISSING)
    if (!render) return stage('waiting', workerOnline ? 'Render queued' : 'Waiting for the renderer', { fix: workerOnline ? 'The print is queued for the next render run.' : 'No render worker is online. The print renders when one checks in.' })
    if (render.status === 'done' && render.review === 'closed') return stage('waiting', 'Render queued', { fix: 'The last design was closed. A new one renders on the next run.' })
    return stage('waiting', 'In progress')
  }
  // Render before race day (set by hand on the order): it moves on like a race that has run.
  if (!order.renderBeforeRace && !raceRun(race, year)) return stage('waiting', 'Race not run yet', { fix: `${raceName} ${year} has not happened yet. Results are looked up two days after race day.` })

  const rs = research?.researchStatus || null
  // No scraper only matters while the result is missing. A result already on
  // file (the customer typed bib and time, or a person entered it) renders
  // like any other: Richmond 2023, order 9225, sat in Needs a scraper with
  // all its numbers there.
  const haveResult = rs === 'found' && Boolean(research?.officialTime || order.hadNoTime)
  if ((!hasScraper || rs === 'no_scraper') && !haveResult) return stage('action', 'Needs a scraper', { kind: 'setup', fix: `There is no scraper for ${raceName}. A developer adds one, or research the runner by hand.` })
  // The results site itself has no such year (Boston before 2010): nothing to
  // wire up, so this is research by hand or a question for the customer.
  if (rs === 'year_not_configured' && /not available on the results site/.test(research?.researchNotes || '')) return stage('action', 'Results not online', { kind: 'data', fix: `${raceName} ${year} results are not on the timing site. Check the year with the customer, or enter the result by hand from their bib, certificate or another source.` })
  // Scrapers are never built for years before 2020: too few orders to justify
  // one. Those runners are researched by hand.
  if (rs === 'year_not_configured' && year < SCRAPER_MIN_YEAR) return stage('action', 'Research by hand', { kind: 'data', fix: `Scrapers only cover ${SCRAPER_MIN_YEAR} and later, so ${raceName} ${year} is researched by hand. Find the runner on the results site or ask the customer for their bib and time, then enter them under Runner > Edit.` })
  if (rs === 'year_not_configured') return stage('action', 'Needs a scraper', { kind: 'setup', fix: `The ${raceName} scraper is not wired up for ${year}. A developer adds this year's event id, or research the runner by hand.` })

  // The runner's result.
  if (!research) return stage('needs_research', 'Needs research', { fix: 'No lookup has run for this order yet. It runs on the next import, or run it now.' })
  // A site that refuses our server (not down) is looked up through the render worker on the Mac.
  if (rs === 'upstream_error' && /blocks lookups from our server/.test(research.researchNotes || '')) return stage('action', 'Lookup blocked', { kind: 'setup', fix: 'This timing site blocks our server, so its lookups go through the render worker on the Mac. Start the worker, then run research again.' })
  if (rs === 'upstream_error') return stage('action', 'Timing site down', { kind: 'data', fix: 'The timing site was down when the lookup ran. Run research again.' })
  if (rs === 'ambiguous') return stage('action', 'Pick a match', { kind: 'data', fix: 'More than one finisher matches. Confirm which one on the results site, then accept the match.' })
  if (rs === 'time_unavailable') return stage('action', 'Enter the time', { kind: 'data', fix: 'The runner was found but the timing site hides the finish time. Open their result and enter the time by hand.' })
  // The official results are not posted yet (NYRR's list was empty): nothing is
  // wrong, the lookup runs again on its own every couple of hours.
  if (rs === 'not_found' && /has not posted the official/.test(research?.researchNotes || '')) return stage('waiting', 'Results not posted yet', { fix: `The official ${raceName} ${year} results are not posted yet. The tool finds this runner's result on its own once they are.` })
  if (rs === 'not_found') return stage('action', 'Runner not found', { kind: 'data', fix: 'The runner was not in the results. Check the name and year, research again, or look it up by hand.' })
  if (!RESULT_STATES.has(rs)) return stage('needs_research', 'Needs research', { fix: 'The lookup has not finished.' })
  if (!research.bibNumber && !order.noBib) return stage('action', 'No bib', { kind: 'data', fix: 'The result has no bib number. Add it by hand.' })
  if (!order.hadNoTime && (!research.officialTime || !research.officialPace)) return stage('action', 'No time', { kind: 'data', fix: 'The result has no finish time or pace. Add them, or mark the order as no time.' })

  // Everything a design needs is here. What stops the render?
  const template = resolveTemplate(order, raceName, research.eventType, k => templates.has(k))
  if (!templates.has(template)) return stage('action', 'Needs a production file', { kind: 'setup', fix: `There is no checked production file for ${template}. Add it under Settings > Designs, or make the design by hand.` })
  if (!SIZES.includes(order.productSize)) return stage('action', 'Make by hand', { kind: 'setup', fix: `${order.productSize} is not a size the script renders. Make this design by hand.` })
  if (order.photoPath && noTimeGaps.has(`photo|${template}|${order.productSize}`)) return stage('action', 'Make by hand', { kind: 'setup', fix: `The ${template} ${order.productSize} design has no photo window, and this order has a customer photo. Make this design by hand.` })
  if (order.hadNoTime && noTimeGaps.has(`${template}|${order.productSize}`)) return stage('action', 'Needs NO TIME layer', { kind: 'setup', fix: `The ${template} ${order.productSize} design needs a NO TIME layer before a no-time print can render. Ask the designer, or make it by hand.` })
  const blockers = printBlockers(race)
  if (blockers.length && blockers.every(b => /not verified/.test(b) || /not confirmed/.test(b)) && race?.raceDate && (race.raceDateSourceUrl || race.raceDateEvidence) && blockers.some(b => /not verified/.test(b))) return stage('action', 'Confirm race date', { kind: 'data', fix: 'The race date was read off a results page. Check it against the sources beside the date, then Confirm. It confirms every order of this race year.' })
  if (blockers.length === 1 && /not confirmed/.test(blockers[0])) return stage('action', 'Confirm weather', { kind: 'data', fix: 'The weather for this race year is calculated but nobody has checked it. Open the breakdown (source), then Confirm. It confirms every order of this race year.' })
  if (blockers.length) return stage('action', 'Needs race data', { kind: 'setup', fix: `${blockers.join('. ')}. Fix it in the Race Database.` })
  if (awaitingLaterPhoto(order)) return stage('waiting', 'Waiting on photo', { fix: order.photoLaterEmailedAt
    ? 'The customer chose to add their photo after the race and has the upload link. The print renders once it is in. If no photo arrives by the deadline, it prints without one and the Photo Add-On is refunded, on its own.'
    : 'The customer chose to add their photo after the race. The upload link is emailed the day after race day; the print renders once the photo is in.' })
  if (photoUnpaid) return stage('waiting', 'Photo not paid', { fix: 'The customer has not paid for the photo add-on yet. The print renders once Shopify reads paid.' })
  if (photoMissing) return stage('action', 'Photo paid, none sent', PHOTO_MISSING)
  if (!render) return stage('waiting', workerOnline ? 'Render queued' : 'Waiting for the renderer', { fix: workerOnline ? 'The print is queued for the next render run.' : 'No render worker is online. The print renders when one checks in.' })
  if (render.status === 'done' && render.review === 'closed') return stage('waiting', 'Render queued', { fix: 'The last design was closed. A new one renders on the next run.' })
  return stage('waiting', 'In progress')
}
