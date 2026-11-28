/**
 * What goes on the print, and whether an order is ready to be rendered.
 *
 * The render worker never looks anything up: it gets a spec and fills the
 * template. So the spec is the whole contract, and buildSpec is the one
 * place that decides an order qualifies. An order qualifies only when the
 * tool already has everything: a verified or hand-entered result (or the
 * customer asked for no time), the race's date and weather, a size we have
 * artboards for, a template for the race, and a paid photo if there is one.
 * Everything else stays with the designers, as today.
 */
import { formatRaceDate, formatTemp, formatTime, formatPace, formatCondition } from '../../lib/printFormat.js'
import { unpaidPhotoRows, paidPhotoMissing } from '../orders/photoPayment.js'
import { awaitingLaterPhoto } from '../orders/photoLaterState.js'
import { printBlockers, WEATHER_SET_EARLY } from '../races/verification.js'
import { raceForEvent } from '../races/eventRaces.js'
import { isMainEvent, getCanonicalRaceName, namedEventsFor, triathlonTitleFor } from '../../scrapers/index.js'
import { isTriathlon, TRI_FIELDS } from '../orders/triathlon.js'
import { pickResearch } from '../research/pickResearch.js'
import { originalKeyFor } from './designSwitch.js'

export const SIZES = ['8x10', '12x18', '16x24']

/**
 * Every triathlon prints from one design, whatever the race: the Triathlon
 * Generic production file, with the race's title and the three legs filled in
 * (worker/illustrator lib.jsx triFrames). Its PrintTemplate row carries
 * rules.triathlon so the worker reads it that way.
 */
export const TRI_TEMPLATE = 'Triathlon'

/**
 * Which design a print uses. The World Majors edition is a different design
 * sold as its own product ("Personalized Chicago World Major Race Poster"),
 * rendered from its own template, so it is its own template key:
 * "Chicago Marathon / World Majors". Everything else is the race's standard print.
 */
function isBulkCobranded(order) {
  return order.trackstarOrderType === 'bulk' && order.bulkOrder?.printKind === 'cobranded' && Boolean(order.bulkOrder?.number)
}

export function editionOf(order) {
  const items = Array.isArray(order.shopifyOrderData?.line_items) ? order.shopifyOrderData.line_items : []
  // The row's position is in Artelo's item list; Artelo's item id is the Shopify
  // line id. Match by id: after an order edit Shopify still lists the removed
  // line, so its positions no longer line up with Artelo's.
  const itemId = order.arteloOrderData?.orderItems?.[order.lineItemIndex]?.orderItemId
  const li = (itemId && items.find(l => String(l.id) === String(itemId))) || items[order.lineItemIndex] || null
  const title = String(li?.title || li?.name || '')
  return /world\s*major/i.test(title) ? 'World Majors' : null
}

export function templateKey(raceName, edition) {
  return edition ? `${raceName} / ${edition}` : raceName
}

/** The standard name for an event, as template keys spell it. */
export function eventLabel(eventType) {
  const e = String(eventType || '').trim()
  if (/half/i.test(e)) return 'Half Marathon'
  if (/^10\s*k$/i.test(e)) return '10K'
  if (/^5\s*k$/i.test(e)) return '5K'
  if (/10\s*mile/i.test(e)) return '10 Miler'
  return e
}

/** The event in a template key: null for the race's main event. */
export function eventPart(raceName, eventType) {
  if (!eventType || isMainEvent(raceName, eventType)) return null
  // A named event (Detroit's International / Motor City halves) keeps its own name, so each gets its own file.
  return namedEventsFor(raceName).some(e => e.label === eventType) ? eventType : eventLabel(eventType)
}

/** Whether a co-branded runner's design was made from another event's file. */
export function wrongEventFile(order, template) {
  if (!isBulkCobranded(order) || !template) return false
  const raceName = order.raceNameOverride ?? order.raceName
  const research = pickResearch(order.runnerResearch, raceName, order.yearOverride ?? order.raceYear, getCanonicalRaceName)
  if (!research?.eventType) return false
  const suffix = t => t.slice(t.indexOf(' / '))
  return suffix(template) !== suffix(templateFor(order, raceName, research.eventType))
}

/**
 * Which production file a print uses. A race's main event (the marathon, or
 * the event a race is named for) is "<race>"; any other event at the race has
 * its own file, "<race> / Half Marathon", "<race> / 10K". The World Majors
 * edition stacks in front: "Chicago Marathon / World Majors".
 */
/**
 * The production file for an order, given the files that exist: its race name
 * as written first, then the race's standard name, so an order that says
 * "Chicago" finds the "Chicago Marathon" file. Exact names win, so a race
 * keyed by its own spelling never moves.
 */
export function resolveTemplate(order, raceName, eventType, has) {
  const key = baseTemplate(order, raceName, eventType, has)
  // Bought before the race's design changed: the old design, and never the
  // new one in its place (designSwitch.js). No old file yet means it waits.
  return originalKeyFor(order, key) || key
}

function baseTemplate(order, raceName, eventType, has) {
  const exact = templateFor(order, raceName, eventType)
  if (has(exact)) return exact
  const canonical = getCanonicalRaceName(raceName)
  if (canonical && canonical !== raceName) {
    const alt = templateFor(order, canonical, eventType)
    if (has(alt)) return alt
  }
  return exact
}

export function templateFor(order, raceName, eventType) {
  const ev = eventPart(raceName, eventType)
  // A co-branded bulk line renders from its own uploaded file, keyed by its run and, off the
  // main event, the runner's event: "Philadelphia Marathon / BULK-0005 / Half Marathon"
  // (templates.js). No file for that event holds the print; the main file never stands in.
  if (isBulkCobranded(order)) return templateKey(raceName, [order.bulkOrder.number, ev].filter(Boolean).join(' / '))
  const edition = editionOf(order)
  return templateKey(raceName, [edition, ev].filter(Boolean).join(' / ') || null)
}

/** The order fields buildSpec reads. Use this select so callers cannot forget one. */
/** The triathlon title set by hand on the order, as two lines, or null. */
export function printTitleOf(order) {
  const a = String(order?.printTitle1 || '').trim(), b = String(order?.printTitle2 || '').trim()
  return a || b ? [a, b] : null
}

export const SPEC_SELECT = {
  id: true, orderNumber: true, parentOrderNumber: true, lineItemIndex: true, trackstarOrderType: true, status: true,
  // When they bought decides the design for a race whose design changed (designSwitch.js).
  source: true, createdAt: true, designChoice: true, renderBeforeRace: true,
  raceName: true, raceNameOverride: true, raceYear: true, yearOverride: true,
  runnerName: true, runnerNameOverride: true, productSize: true, hadNoTime: true, noBib: true, printTitle1: true, printTitle2: true,
  photoPath: true, photoAddedManually: true, photoFree: true, photoLater: true, photoLaterClosedAt: true, shopifyOrderData: true, arteloOrderData: true,
  bulkOrder: { select: { number: true, paidAt: true, printKind: true } },
  runnerResearch: { orderBy: { id: 'desc' }, select: { researchStatus: true, bibNumber: true, officialTime: true, officialPace: true, eventType: true, swimTime: true, swimDistance: true, bikeTime: true, bikeDistance: true, runTime: true, runDistance: true, race: { select: { id: true, raceName: true, year: true, raceDate: true, raceDateSource: true, raceDateSourceUrl: true, raceDateEvidence: true, raceDateVerifiedAt: true, raceDateConfirmedByPerson: true, location: true, weatherCondition: true, weatherTemp: true, weatherFetchedAt: true, weatherConfirmedAt: true, firstPrintedAt: true } } } },
}

/**
 * @param order  an order loaded with SPEC_SELECT
 * @param templates  race names some online worker has a template for
 * @param noTimeGaps  "template|size" pairs that cannot print a no-time order yet (templates.js noTimeGaps)
 * @param opts.raceLookup  (name, year) => a loaded Race row or null, for a distance's own row (races/eventRaces.js)
 * @param raceRow  the Race row for this order's race and year, for orders that were never
 *                 researched (Instant Lookup verified them at checkout) and so have no
 *                 research record to reach the race through
 * @returns {{ ok: boolean, reasons: string[], spec: object|null }}
 */
export function buildSpec(order, templates = [], raceRow = null, noTimeGaps = new Set(), { allowUnpaidPhoto = false, raceLookup = () => null, photosOnOrder = 0 } = {}) {
  const reasons = []
  const raceName = order.raceNameOverride ?? order.raceName
  const raceYear = order.yearOverride ?? order.raceYear
  const name = (order.runnerNameOverride ?? order.runnerName ?? '').trim()

  // A bulk order of standard prints (our race design) renders like a shop order;
  // a co-branded one from its own production file (server/domain/bulk/billing.js).
  // It renders once the order has an uploaded production file (templates.js).
  const bulkStandard = order.trackstarOrderType === 'bulk' && ['standard', 'cobranded'].includes(order.bulkOrder?.printKind)
  // An overseas sample (server/domain/samples/sampleDesign.js) is our standard race print too.
  if (!['standard', 'sample'].includes(order.trackstarOrderType) && !bulkStandard) reasons.push('Only standard race prints are rendered')
  if (!SIZES.includes(order.productSize)) reasons.push(`No artboard for size "${order.productSize}"`)
  const edition = editionOf(order)
  // Only research for the order's own race and year: a row left from before the race was corrected never prints.
  const research0 = pickResearch(order.runnerResearch, raceName, raceYear, getCanonicalRaceName)
  const triathlon = isTriathlon(order)
  const template = triathlon ? TRI_TEMPLATE : resolveTemplate(order, raceName, research0?.eventType, k => templates.includes(k))
  const eventTag = template.includes(' / ') && !edition && !isBulkCobranded(order) ? eventLabel(research0?.eventType) : null
  if (!templates.includes(template)) reasons.push(isBulkCobranded(order) ? `No checked co-branded production file for ${template.split(' / ').slice(1).join(' ')} yet` : `No prepared template for ${template}`)
  if (!name) reasons.push('No runner name')

  const research = research0
  // A distance run on its own day (Philadelphia's Saturday half and 8K) prints its own date and weather (races/eventRaces.js).
  const race = raceForEvent(research?.race || raceRow, research?.eventType, raceLookup)
  // The research record is the only source of a result (customerResults.js).
  const bib = research?.bibNumber || null
  const time = formatTime(research?.officialTime)
  const pace = formatPace(research?.officialPace)
  // No bib by choice: the bib frame prints empty.
  if (!bib && !order.noBib) reasons.push('No bib number yet')
  // A triathlon print has no pace; it has a title and three legs instead.
  // A title set by hand on the order wins (Eli, 2026-11-20: manual adjustments); else the IRONMAN config's.
  const title = triathlon ? (printTitleOf(order) || triathlonTitleFor(raceName)) : null
  const legs = {}
  if (triathlon) {
    if (order.hadNoTime) reasons.push('A triathlon print always has its times')
    else if (!time) reasons.push('No finish time yet')
    if (!title) reasons.push(`No print title for ${raceName}: only IRONMAN races have one, so this triathlon is made by hand`)
    for (const k of TRI_FIELDS) legs[k] = research?.[k] ? String(research[k]).trim() : null
    const noLeg = TRI_FIELDS.filter(k => !legs[k])
    if (noLeg.length) reasons.push(`No ${noLeg.map(k => k.replace(/(Time|Distance)$/, ' $1').toLowerCase()).join(', ')} yet`)
  } else if (!order.hadNoTime && (!time || !pace)) reasons.push('No finish time and pace yet')
  if (order.photoPath && noTimeGaps.has(`photo|${template}|${order.productSize}`)) reasons.push(`The ${order.productSize} design has no photo window, so a print with a customer photo is made by hand`)
  if (order.hadNoTime && noTimeGaps.has(`${template}|${order.productSize}`)) reasons.push(`This ${order.productSize} design has details to the right of pace, so a no-time print needs a NO TIME layer in the file first`)

  const date = formatRaceDate(race?.raceDate)
  const condition = formatCondition(race?.weatherCondition)
  const temp = formatTemp(race?.weatherTemp)
  // Hard gate: a date prints only with evidence on file, and weather only when computed for that date.
  // Render before race day, set by hand (a creator's print): only the "not happened" gate lifts.
  // Weather typed in before the race is for exactly these prints and no other (races/weatherWindow.js).
  for (const b of printBlockers(race)) if (!(order.renderBeforeRace && (b === 'Race has not happened yet' || b === WEATHER_SET_EARLY))) reasons.push(b)
  if (order.renderBeforeRace && (!condition || !temp)) reasons.push('Weather has not been computed')

  // Paid at checkout for a photo they upload after the race (orders/photoLater.js).
  if (awaitingLaterPhoto(order)) reasons.push('Waiting for the customer to upload their photo')

  // A person may render it anyway, to show the customer before they pay
  // (6783): the send to Artelo still waits for the payment (arteloSend.js).
  // Automatic renders wait for it.
  if (order.photoPath && order.shopifyOrderData && !allowUnpaidPhoto) {
    const unpaid = unpaidPhotoRows([order], order.shopifyOrderData)
    if (unpaid.size) reasons.push('Photo add-on is not paid yet')
  }
  // Paid for a photo and none came with the order (9643): never print without it.
  if (paidPhotoMissing(order, photosOnOrder)) reasons.push('The customer paid for a photo but none came with the order: get it from them and Add photo, or refund the Photo Add-On')

  if (reasons.length) return { ok: false, reasons, spec: null }
  return {
    ok: true,
    reasons: [],
    spec: {
      orderId: order.id,
      orderNumber: order.orderNumber,
      displayNumber: displayNumber(order),
      race: raceName,
      edition,
      template,
      raceYear,
      size: order.productSize,
      name,
      bib: order.noBib ? '' : bib,
      noBib: Boolean(order.noBib),
      time: order.hadNoTime ? null : time,
      pace: order.hadNoTime ? null : pace,
      noTime: Boolean(order.hadNoTime),
      date,
      condition,
      temp,
      photoPath: order.photoPath || null,
      ...(triathlon ? { triathlon: true, pace: null, title1: title[0], title2: title[1], ...legs } : {}),
      raceId: race?.id || null,
      // Carried on the render so the review shows what the print was made from.
      dateSource: race?.raceDateSource || null,
      dateSourceUrl: race?.raceDateSourceUrl || null,
      // The filename convention the shop uses: 4551_Chicago_Bogard
      file: `${displayNumber(order)}${order.lineItemIndex ? `-${order.lineItemIndex + 1}` : ''}_${shortRace(raceName)}${edition ? '_WM' : ''}${eventTag ? `_${eventTag.replace(/ Marathon$/, '').replace(/\s+/g, '')}` : ''}_${lastName(name)}`,
    },
  }
}

function displayNumber(order) {
  const n = order.shopifyOrderData && typeof order.shopifyOrderData === 'object' && order.shopifyOrderData.name
  return String(n || order.parentOrderNumber).replace('#', '')
}

function shortRace(raceName) {
  return String(raceName || '').replace(/\s+Marathon$/i, '').replace(/[^A-Za-z0-9]+/g, '')
}

function lastName(name) {
  const parts = name.split(/\s+/)
  return parts[parts.length - 1].replace(/[^A-Za-z\-]/g, '') || 'Runner'
}
