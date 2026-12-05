/**
 * The research agent: works through the Action queue's research items (Runner
 * not found, Timing site down, No time, No bib, Needs a scraper...) the way a
 * person would, and either fills in the result or leaves a note on the order
 * saying what it found and why a person has to finish it.
 *
 * Per order, in this order:
 *   1. Before 2020 there is never a scraper (none is built for those years),
 *      so those orders go straight to step 3.
 *   2. The race has a scraper: run research again (ResearchService, the same
 *      lookup the import runs). A result the scraper reads is the official
 *      page through code that passed the add-race-scraper gates. Still not
 *      found: try other spellings of the name (no middle name, nickname), and
 *      save any finisher they turn up as a suggestion with an Accept button.
 *      A suggestion is never saved as the result: it is not the name ordered.
 *   3. No scraper, a year before 2020, or a year not wired up: ask the model to find the
 *      official results page and the runner's row (server/lib/llm.js, so the
 *      provider can change; web search needs Anthropic). The server fetches
 *      that page itself and agentRules.checkRowOnPage decides. Only a pass is
 *      written; anything else is a note with the evidence.
 *   4. Last resort, for a race with a scraper: the customer's photo. A bib
 *      read off it (photoBib.js) is looked up in the results, and the row is
 *      taken only when its name agrees with the order's runner (bib and name,
 *      the rule for a typed bib). A row under another name is a suggestion.
 *
 * Every note is an order comment from "Research agent", so a person sees it
 * where they work, and the agent does not try the same order again for a
 * week unless asked to by number. Runs from the daily cron
 * (api/_routes/cron/research-agent.js), the MCP tool run_research_agent, and
 * scripts/research-agent.js.
 */
import prisma from '../../db.js'
import { pipelinesFor } from '../orders/pipelineStatus.js'
import { hasScraperForRace, getCanonicalRaceName } from '../../scrapers/index.js'
import { ensureOverridesLoaded } from '../../scrapers/scraperOverrides.js'
import { checkRateLimitDurable } from '../../lib/publicRateLimit.js'
import { fetchTimingPage } from '../../lib/scraperTrace.js'
import { complete, canSearch, isLlmConfigured } from '../../lib/llm.js'
import { recordAudit } from '../../../api/_lib/users.js'
import { RESEARCH_REASONS, planFor, nameVariants, sameName, fold, isSeveralRunners, checkRowOnPage, notesDoubt, typedTime, sameClock } from './agentRules.js'
import { KNOWN_YEAR } from '../orders/yearUnknown.js'
import { readBibsFromPhoto } from './photoBib.js'

export const AGENT_NAME = 'Research agent'
const DAY = 24 * 60 * 60 * 1000
const QUIET_DAYS = 7
// Shared with the MCP research tools (server/services/mcp/tools/research.js):
// one budget per race, so no caller can hammer a timing site.
const PER_RACE_PER_HOUR = 10

const effective = o => ({
  runner: o.runnerNameOverride || o.runnerName,
  race: o.raceNameOverride ?? o.raceName,
  year: o.yearOverride ?? o.raceYear,
})

/**
 * The open standard orders whose Action-queue reason is a result to look up,
 * with what is known about each. Newest research row only.
 */
export async function researchQueue() {
  await ensureOverridesLoaded()
  const rows = await prisma.order.findMany({
    where: { trackstarOrderType: 'standard', status: { not: 'completed' }, ...KNOWN_YEAR },
    select: {
      id: true, orderNumber: true, parentOrderNumber: true, lineItemIndex: true, runnerName: true, runnerNameOverride: true,
      raceName: true, raceNameOverride: true, raceYear: true, yearOverride: true, customerBib: true, hadNoTime: true, photoPath: true,
      runnerResearch: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, researchStatus: true, source: true, researchNotes: true, resultsUrl: true, bibNumber: true, officialTime: true, officialPace: true, eventType: true, possibleMatches: true } },
      comments: { where: { authorName: AGENT_NAME }, orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true, text: true } },
    },
  })
  const pipelines = await pipelinesFor(rows.map(r => r.id))
  const names = new Map((await prisma.$queryRaw`SELECT id, "shopifyOrderData"::jsonb->>'name' AS name FROM "Order" WHERE id = ANY(${rows.map(r => r.id)})`).map(r => [r.id, r.name]))
  const out = []
  for (const o of rows) {
    const p = pipelines.get(o.id)
    if (p?.stage !== 'action' || !RESEARCH_REASONS.has(p.reason)) continue
    const e = effective(o)
    const r = o.runnerResearch[0] || null
    out.push({
      id: o.id,
      orderNumber: o.orderNumber,
      display: String(names.get(o.id) || o.parentOrderNumber).replace(/^#/, '') + (o.lineItemIndex ? `-${o.lineItemIndex + 1}` : ''),
      reason: p.reason,
      ...e,
      hasScraper: e.race ? hasScraperForRace(e.race) : false,
      customerBib: o.customerBib || null,
      photoPath: o.photoPath || null,
      research: r && {
        status: r.researchStatus, source: r.source, notes: r.researchNotes || null, resultsUrl: r.resultsUrl || null,
        bib: r.bibNumber || null, time: r.officialTime || null, pace: r.officialPace || null, eventType: r.eventType || null,
        candidates: Array.isArray(r.possibleMatches) ? r.possibleMatches.length : 0,
      },
      lastAgentNote: o.comments[0] ? { at: o.comments[0].createdAt, text: o.comments[0].text } : null,
    })
  }
  return out
}

async function raceBudget(race) {
  const limit = await checkRateLimitDurable(String(race || 'unknown').trim().toLowerCase(), { bucket: 'mcp-research-race', max: PER_RACE_PER_HOUR, windowMs: 60 * 60 * 1000 })
  return limit.allowed
}

// One agent note per order: a new pass replaces the last pass's note rather
// than stacking a third paragraph on it. The author shows under the note, so
// the text does not start with "Research agent:" any more.
async function note(orderId, text, dryRun) {
  if (dryRun) return
  await prisma.orderComment.deleteMany({ where: { orderId, authorName: AGENT_NAME } })
  await prisma.orderComment.create({ data: { orderId, text: String(text).slice(0, 600), authorId: null, authorName: AGENT_NAME } })
}

/** Step 2: research again through the race's scraper, then other spellings of the name. */
async function viaScraper(item, { dryRun }) {
  const { researchService } = await import('../../services/ResearchService.js')
  let status, r
  if (dryRun) {
    r = await researchService.findRunner(item.race, item.year, item.runner, { bib: item.research?.bib || item.customerBib || null })
    status = r.researchStatus || (r.found ? 'found' : r.ambiguous ? 'ambiguous' : 'not_found')
  } else {
    const res = await researchService.researchOrder(item.orderNumber)
    r = res.runnerResearch
    status = r.researchStatus
  }
  const after = dryRun ? null : (await pipelinesFor([item.id])).get(item.id)
  const cleared = dryRun ? (status === 'found' && (r.officialTime || r.bibNumber)) : !(after?.stage === 'action' && RESEARCH_REASONS.has(after.reason))
  if (cleared) return { outcome: 'cleared', detail: `research ran again: ${r.bibNumber ? `bib ${r.bibNumber}, ` : ''}${r.officialTime || 'no time'}${r.officialPace ? `, ${r.officialPace}/mi` : ''}`, url: r.resultsUrl || null }
  if (status === 'year_not_configured' || status === 'no_scraper') return { outcome: 'no_scraper_year' }

  // What the site says now, for the note. The saved row keeps its candidates
  // only when the search itself ran; a timeless result refilled in place does not.
  const bib = r.bibNumber || item.research?.bib || item.customerBib || null
  let look = dryRun || Array.isArray(r.possibleMatches) ? r : null
  if (!look) {
    // Out of lookups for this race this hour: come back next run rather than leave a note built on nothing.
    if (!(await raceBudget(item.race))) return { outcome: 'untouched', detail: `${item.race} is out of lookups this hour; research ran, the follow-up search did not.` }
    look = await researchService.findRunner(item.race, item.year, item.runner, { bib }).catch(() => null)
  }
  const lookStatus = look?.researchStatus || status
  if (lookStatus === 'upstream_error' || status === 'upstream_error') return { outcome: 'person', text: `Ran research again and the timing site answered with an error: ${(look?.researchNotes || r.researchNotes || 'no detail').slice(0, 200)} If it keeps failing, the scraper may be pointed at the wrong event for ${item.year}.`, quiet: status === 'upstream_error' && /unreachable|slow|503|timed out/i.test(look?.researchNotes || r.researchNotes || '') }

  // The same name (or the same bib) in the results, but not as this order's
  // result: often another event of the same race weekend (the 8K, the half).
  const candidates = Array.isArray(look?.possibleMatches) ? look.possibleMatches : []
  const same = candidates.filter(c => sameName(c?.name, item.runner) || (bib && String(c?.bib || '') === String(bib)))
  if (same.length) {
    const list = same.slice(0, 3).map(c => `"${c.name}"${c.bib ? `, bib ${c.bib}` : ''}${c.eventType ? `, ${c.eventType}` : ''}${c.time ? `, ${c.time}` : ''}`).join('; ')
    const otherEvent = same.some(c => c.eventType && !/^marathon$/i.test(c.eventType) && !fold(item.race).includes(fold(c.eventType)))
    await saveSuggestions(item, same, dryRun)
    const next = otherEvent ? ' That looks like another event of the race weekend: check with the customer which race the print is for.'
      : same.length > 1 ? ' Several finishers share the name: pick the right one (ask the customer for their bib if unsure), then Accept.' : ' Check it is the same person, then Accept.'
    return { outcome: 'suggested', text: `The ${item.race} ${item.year} results have ${list}, but research did not take it as this order's result.${next}` }
  }
  // A result already on file (often the customer's own numbers) that cannot
  // print: no pace, or a time typed as "03:12.07". The official result for
  // the same name and bib replaces it, only when it says the same thing.
  if (status === 'found' && look?.found && look.officialTime && sameName(look.runnerName || look.rawData?.name || item.runner, item.runner)
    && (!bib || String(look.bibNumber || '') === String(bib))) {
    const typed = String(r.officialTime || '').replace(/\D/g, '').replace(/^0+/, '')
    const official = String(look.officialTime).replace(/\D/g, '').replace(/^0+/, '')
    if (!typed || typed === official) {
      if (!dryRun) {
        await prisma.runnerResearch.update({ where: { id: r.id }, data: {
          officialTime: look.officialTime, officialPace: look.officialPace || null, bibNumber: r.bibNumber || look.bibNumber || null,
          eventType: r.eventType || look.eventType || null, resultsUrl: r.resultsUrl || look.resultsUrl || null,
          researchNotes: `${r.researchNotes || ''} Time and pace from the official results (research agent)${typed ? `; the customer typed "${r.officialTime}"` : ''}.`.trim(),
        } })
        await prisma.order.update({ where: { id: item.id }, data: { status: 'ready', researchedAt: new Date() } })
      }
      return { outcome: 'cleared', detail: `official result for bib ${look.bibNumber || bib}: ${look.officialTime}${look.officialPace ? `, ${look.officialPace}/mi` : ''}${typed ? ` (customer typed "${r.officialTime}")` : ''}`, url: look.resultsUrl || null }
    }
    return { outcome: 'person', text: `The customer's time on file is "${r.officialTime}" but the official results give ${look.officialTime} for ${item.runner}${bib ? ` (bib ${bib})` : ''}. A person decides which prints.` }
  }
  if (status === 'found') return { outcome: 'person', text: `Ran research again: the timing site gives no finish time for ${item.runner}${bib ? ` (bib ${bib})` : ''}. ${after?.fix || ''}`.trim() }
  if (status !== 'not_found') return { outcome: 'person', text: `Ran research again: ${status}. ${after?.fix || r.researchNotes || ''}`.trim() }

  // Other spellings. Each is one more search on the timing site, so the budget applies.
  const found = []
  for (const v of nameVariants(item.runner)) {
    if (!(await raceBudget(item.race))) break
    const hit = await researchService.findRunner(item.race, item.year, v, { skipLastNameFallback: true }).catch(() => null)
    if (hit?.found) found.push({ name: hit.runnerName || hit.rawData?.name || v, bib: hit.bibNumber || null, time: hit.officialTime || null, pace: hit.officialPace || null, eventType: hit.eventType || null, resultsUrl: hit.resultsUrl || null, searched: v })
  }
  const surnames = candidates.length ? ` ${candidates.length} finisher${candidates.length === 1 ? '' : 's'} with a similar name ${candidates.length === 1 ? 'is' : 'are'} on the order to check.` : ''
  if (!found.length) return { outcome: 'person', text: `Ran research again and tried ${nameVariants(item.runner).join(', ') || 'no other spellings'}: ${item.runner} is not in the ${item.race} ${item.year} results under those names.${surnames} Check the name and year with the customer.` }
  await saveSuggestions(item, found.map(({ searched: _s, ...m }) => m), dryRun)
  const list = found.map(f => `"${f.name}" (searched as ${f.searched})${f.bib ? `, bib ${f.bib}` : ''}${f.time ? `, ${f.time}` : ''}`).join('; ')
  return { outcome: 'suggested', text: `${item.runner} is not in the results under that name, but ${list} is. It is on the order as a suggestion: confirm it is the same person (ask the customer if unsure), then Accept.` }
}

/**
 * Step 4: the bib on the customer's photo. Only after the name (and its other
 * spellings) found nobody, and only for a race with a scraper, because the
 * bib is looked up in the scraper's results, never taken from the photo alone.
 */
async function viaPhoto(item, { dryRun }) {
  if (!item.photoPath || !item.hasScraper || !isLlmConfigured()) return null
  const { researchService, bibNameAgrees, sameBib } = await import('../../services/ResearchService.js')
  const { bibs } = await readBibsFromPhoto(item.photoPath)
  if (!bibs.length) return null
  const others = []
  for (const bib of bibs) {
    if (!(await raceBudget(item.race))) break
    const r = await researchService.findRunner(item.race, item.year, item.runner, { bib }).catch(() => null)
    const official = r?.officialName || r?.runnerName || r?.rawData?.name || null
    if (r?.found && sameBib(r.bibNumber, bib) && r.officialTime && official && bibNameAgrees(item.runner, official)) {
      // A bib row with no name to check is never taken: the rule is bib AND name.
      if (dryRun) return { outcome: 'cleared', detail: `bib ${bib} read off the customer's photo: ${official}, ${r.officialTime}${r.officialPace ? `, ${r.officialPace}/mi` : ''}`, url: r.resultsUrl || null }
      // Put the bib on the research row under this runner's name, so research
      // itself (pace, legs, status) runs with it as the known bib.
      const latest = await prisma.runnerResearch.findFirst({ where: { orderId: item.id }, orderBy: { createdAt: 'desc' }, select: { id: true } })
      if (!latest) return null
      await prisma.runnerResearch.update({ where: { id: latest.id }, data: { bibNumber: bib, runnerName: item.runner, researchStatus: 'not_found' } })
      const res = await researchService.researchOrder(item.orderNumber, { force: true })
      const row = res?.runnerResearch
      if (row?.researchStatus === 'found' && sameBib(row.bibNumber, bib) && row.officialTime) {
        await prisma.runnerResearch.update({ where: { id: row.id }, data: { researchNotes: `Bib ${bib} read off the customer's photo by the research agent; the official results list it as "${official}". ${row.researchNotes || ''}`.trim() } })
        return { outcome: 'cleared', detail: `bib ${bib} read off the customer's photo: ${official}, ${row.officialTime}${row.officialPace ? `, ${row.officialPace}/mi` : ''}`, url: row.resultsUrl || null }
      }
      return { outcome: 'person', text: `Read bib ${bib} off the customer's photo and the results list it as "${official}", ${r.officialTime}, but research did not take it. Check it and enter it under Runner > Edit.` }
    }
    const row = (Array.isArray(r?.possibleMatches) ? r.possibleMatches : []).find(m => sameBib(m?.bib, bib))
    if (row) others.push(row)
  }
  if (!others.length) return null
  await saveSuggestions(item, others, dryRun)
  const list = others.map(o => `bib ${o.bib} is "${o.name}"${o.time ? `, ${o.time}` : ''}`).join('; ')
  return { outcome: 'suggested', text: `Read the bib off the customer's photo: in the ${item.race} ${item.year} results ${list}, not ${item.runner}, so it was not used. It is on the order as a suggestion: check the photo and the name (ask the customer if unsure), then Accept.` }
}

/** Put finishers on the newest research row as candidates, so the order shows them with Accept. */
async function saveSuggestions(item, list, dryRun) {
  if (dryRun) return
  const latest = await prisma.runnerResearch.findFirst({ where: { orderId: item.id }, orderBy: { createdAt: 'desc' }, select: { id: true, possibleMatches: true } })
  if (!latest) return
  const have = Array.isArray(latest.possibleMatches) ? latest.possibleMatches : []
  const merged = [...list, ...have.filter(h => !list.some(f => (f.bib && f.bib === h.bib) || (f.pid && f.pid === h.pid)))]
  await prisma.runnerResearch.update({ where: { id: latest.id }, data: { possibleMatches: merged.slice(0, 15) } })
}

const SYSTEM = `You find one runner's race result on the race's official results page.
Rules:
- Only the official results: the timing company the race uses that year (Athlinks, RunSignup, ChronoTrack, MikaTiming, mychiptime, Race Roster, SportStats and the like) or the race's own results site. Never MarathonGuide, Strava, news, blogs or social media.
- Timing companies change from year to year. Search "<race> <year> results" first. Older years (before 2020) are often only on the race's own results archive or the timer's archive; those count, a copy elsewhere does not.
- The time is the chip (net) finish time, never gun or clock time. If the page only shows one time and does not say which, say so in notes.
- Copy the time, pace and bib exactly as the page shows them. If the page shows no pace, leave pace empty. Never calculate anything.
- resultsUrl must be the page that shows this runner's row: their individual result page if there is one, otherwise the results list filtered to them.
- If you are not sure it is the same person, set found to false and explain in notes.`

/** Step 3: the web, checked on our own fetch of the page. */
async function viaWeb(item, { dryRun }) {
  if (!isLlmConfigured() || !canSearch()) return { outcome: 'untouched', detail: 'no model with web search configured' }
  const prompt = `Race: ${item.race}
Year: ${item.year}
Runner: ${item.runner}${item.customerBib || item.research?.bib ? `\nBib the customer gave: ${item.customerBib || item.research.bib}` : ''}${item.research?.time ? `\nTime the customer gave (unverified): ${item.research.time}` : ''}

Return JSON: { "found": boolean, "resultsUrl": string|null, "nameOnPage": string|null, "bib": string|null, "chipTime": string|null, "pace": string|null, "eventType": "Marathon"|"Half Marathon"|"10K"|"5K"|null, "timingCompany": string|null, "notes": string }`
  let claim, sources = []
  try {
    const res = await complete({ system: SYSTEM, prompt, json: true, webSearch: true, maxSearches: 6, effort: 'medium', maxTokens: 3000, purpose: 'research.agent', cacheSystem: true, timeoutMs: 240_000 })
    claim = res.json || {}
    sources = res.sources || []
  } catch (e) {
    console.warn(`[research-agent] ${item.orderNumber}: model call failed: ${e.message}`)
    return { outcome: 'untouched', detail: 'the model call failed' }
  }
  const seen = sources.slice(0, 2).join(', ')
  if (!claim.found || !claim.resultsUrl) {
    // Short: the person needs the verdict and where to look, not the search log.
    return { outcome: 'person', text: `No official result found on the web for ${item.runner}, ${item.race} ${item.year}.${seen ? ` Looked at ${seen}.` : ''} Research by hand or ask the customer.` }
  }
  return checkFinding(item, claim, { dryRun, by: 'Model' })
}

/**
 * A finding from whoever looked (the model above, a Claude routine through
 * the MCP tool submit_research_finding, a script): the official page and what
 * it says about the runner. Our server fetches the page and checkRowOnPage
 * decides; the finding's word alone never writes a time.
 */
export async function checkFinding(item, claim, opts = {}) {
  const res = await checkClaim(item, claim, opts)
  // Not entered, but a person should only have to look and click: the
  // finding goes on the order as a candidate with Accept beside the note.
  if (res.outcome === 'person' && claim.chipTime && claim.nameOnPage) {
    // from: 'finder' marks a claim that failed the page check: a person may
    // Accept it in the order view, an agent may not (mcp accept_match).
    await saveSuggestions(item, [{ name: claim.nameOnPage, bib: claim.bib || null, time: claim.chipTime, pace: claim.pace || null, eventType: claim.eventType || null, resultsUrl: claim.resultsUrl, from: 'finder' }], opts.dryRun)
    return { ...res, outcome: 'suggested', text: `${res.text} It is on the order as a suggestion to Accept once checked.` }
  }
  return res
}

async function checkClaim(item, claim, { dryRun = false, by = 'Finder' } = {}) {
  const said = `${claim.nameOnPage || item.runner}${claim.bib ? `, bib ${claim.bib}` : ''}, ${claim.chipTime || 'no time'}${claim.pace ? `, ${claim.pace}/mi` : ''}${claim.eventType ? ` (${claim.eventType})` : ''}`
  const handOff = why => ({ outcome: 'person', text: `Found what looks like the result: ${said}, at ${claim.resultsUrl}${claim.timingCompany ? ` (${claim.timingCompany})` : ''}. Not entered because ${why.charAt(0).toLowerCase()}${why.slice(1)} Check it on that page and enter it under Runner > Edit.${claim.notes ? ` ${String(claim.notes).slice(0, 160)}` : ''}` })
  if (isSeveralRunners(item.runner)) return handOff(`"${item.runner}" is more than one runner, and a person decides whose result prints.`)
  if (!sameName(claim.nameOnPage || '', item.runner)) return handOff(`the page lists "${claim.nameOnPage}", not "${item.runner}".`)
  if (!claim.chipTime) return handOff('it has no chip time.')
  // The finder said it was not sure (gun or chip, same person, the page): a person looks.
  if (notesDoubt(claim.notes)) return handOff('the finder was not sure of it (see its note).')

  const page = await fetchTimingPage({ url: claim.resultsUrl, limit: 400_000 })
  if (!page.ok) return handOff(`our server could not read that page (${page.error || `HTTP ${page.status}`}).`)
  const check = checkRowOnPage({ text: page.body, url: page.finalUrl || claim.resultsUrl, runner: item.runner, raceName: item.race, year: item.year, time: claim.chipTime, pace: claim.pace, bib: claim.bib, eventType: claim.eventType })
  if (!check.ok) return handOff(`${check.why.replace(/\.$/, '')}.${check.row ? ` The row: "${check.row.slice(0, 200)}"` : ''}`)

  // The customer's own time on the order prints as typed (agentRules.typedTime).
  // The page agreeing is fine; the page disagreeing is a person's call.
  const latest = await prisma.runnerResearch.findFirst({ where: { orderId: item.id }, orderBy: { id: 'desc' }, select: { source: true, officialTime: true } })
  const typed = typedTime(latest)
  if (typed && !sameClock(typed, claim.chipTime)) return handOff(`the customer typed ${typed} for this order and the page shows ${claim.chipTime}. The customer's time prints as typed unless a person decides otherwise.`)

  if (!dryRun) await writeVerified(item, { bib: claim.bib, time: claim.chipTime, pace: claim.pace, eventType: claim.eventType, url: page.finalUrl || claim.resultsUrl, row: check.row })
  return { outcome: 'cleared', detail: `read off ${page.finalUrl || claim.resultsUrl}: ${said}`, url: page.finalUrl || claim.resultsUrl }
}

/**
 * Hand in one finding for one queue item: checked, then written or noted.
 * A finding of "not found" (no resultsUrl) is a note with what was searched.
 */
export async function submitFinding(orderNumber, claim, { dryRun = false, by = 'Finder' } = {}) {
  const n = String(orderNumber).replace(/^#/, '').trim()
  const item = (await researchQueue()).find(i => i.display === n || i.orderNumber === n || i.display.split('-')[0] === n)
  if (!item) return null
  const res = claim.resultsUrl
    ? await checkFinding(item, claim, { dryRun, by })
    : { outcome: 'person', text: `No official result found for ${item.runner}, ${item.race} ${item.year}. Research by hand or ask the customer.` }
  await note(item.id, res.outcome === 'cleared' ? `Filled in the result: ${res.detail}.` : res.text, dryRun)
  return { order: item.display, runner: item.runner, race: `${item.race} ${item.year}`, outcome: res.outcome, detail: res.detail || res.text }
}

/** The race row for an order's race and year, the way hand entry finds it (api/_routes/orders/update.js). */
async function raceRowFor(name, year) {
  const canonical = getCanonicalRaceName(name) || name
  return await prisma.race.findUnique({ where: { raceName_year: { raceName: name, year } } })
    || (canonical !== name && await prisma.race.findUnique({ where: { raceName_year: { raceName: canonical, year } } }))
    || prisma.race.create({ data: { raceName: canonical, year, raceDate: null, eventTypes: ['Marathon'] } })
}

/** A result that passed checkRowOnPage: on the research row, with where it was read. */
async function writeVerified(item, { bib, time, pace, eventType, url, row }) {
  const data = {
    bibNumber: bib || null, officialTime: time, officialPace: pace, eventType: eventType || null, resultsUrl: url,
    researchStatus: 'found', source: 'research_agent', possibleMatches: null,
    researchNotes: `Read off the official results page by the research agent: ${url}. Row: "${row.slice(0, 300)}"`,
  }
  const latest = await prisma.runnerResearch.findFirst({ where: { orderId: item.id }, orderBy: { id: 'desc' }, select: { id: true } })
  if (latest) await prisma.runnerResearch.update({ where: { id: latest.id }, data })
  else await prisma.runnerResearch.create({ data: { ...data, orderId: item.id, raceId: (await raceRowFor(item.race, item.year)).id, runnerName: item.runner } })
  await prisma.order.update({ where: { id: item.id }, data: { status: 'ready', researchedAt: new Date() } })
}

/**
 * Work the queue. Returns what it cleared, what it suggested, what it left
 * for a person and why, and what it skipped.
 * @param {{ limit?: number, dryRun?: boolean, orderNumbers?: string[]|null, actor?: object }} opts
 */
export async function runResearchAgent({ limit = 15, dryRun = false, orderNumbers = null, actor = { isSystem: true, email: 'research-agent' } } = {}) {
  const queue = await researchQueue()
  const wanted = orderNumbers?.length ? new Set(orderNumbers.map(n => String(n).replace(/^#/, '').trim())) : null
  const out = { dryRun, queue: queue.length, cleared: [], suggested: [], person: [], untouched: [], skipped: [] }
  let worked = 0
  for (const item of queue) {
    if (wanted && !wanted.has(item.display) && !wanted.has(item.display.split('-')[0]) && !wanted.has(item.orderNumber)) continue
    const tag = { order: item.display, runner: item.runner, race: `${item.race} ${item.year}`, reason: item.reason }
    const plan = planFor(item)
    if (plan.action === 'skip') { out.skipped.push({ ...tag, why: plan.why }); continue }
    if (!wanted && item.lastAgentNote && Date.now() - new Date(item.lastAgentNote.at).getTime() < QUIET_DAYS * DAY) { out.skipped.push({ ...tag, why: 'Noted by the agent this week already.' }); continue }
    if (worked >= limit) { out.untouched.push({ ...tag, why: 'Over this run\'s limit.' }); continue }
    if (plan.action === 'person') {
      worked++
      await note(item.id, `${plan.why} Not researched automatically.`, dryRun)
      out.person.push({ ...tag, why: plan.why })
      continue
    }
    if (!(await raceBudget(item.race))) { out.untouched.push({ ...tag, why: `${item.race} has had ${PER_RACE_PER_HOUR} lookups this hour.` }); continue }
    worked++
    let res
    try {
      res = plan.action === 'rerun' ? await viaScraper(item, { dryRun }) : { outcome: 'no_scraper_year' }
      if (res.outcome === 'no_scraper_year') res = await viaWeb(item, { dryRun })
      // Nothing under the name: the bib on the customer's photo, if there is one.
      if (res.outcome === 'person' && !res.quiet && plan.action === 'rerun') {
        const fromPhoto = await viaPhoto(item, { dryRun }).catch(e => { console.warn(`[research-agent] ${item.orderNumber}: photo step: ${e.message}`); return null })
        if (fromPhoto) res = fromPhoto
      }
    } catch (e) {
      console.warn(`[research-agent] ${item.orderNumber}: ${e.message}`)
      res = { outcome: 'untouched', detail: 'the lookup threw an error' }
    }
    if (res.outcome === 'cleared') { await note(item.id, `Filled in the result: ${res.detail}.`, dryRun); out.cleared.push({ ...tag, result: res.detail, url: res.url || undefined }) }
    else if (res.outcome === 'suggested') { await note(item.id, res.text, dryRun); out.suggested.push({ ...tag, why: res.text }) }
    else if (res.outcome === 'person') { if (!res.quiet) await note(item.id, res.text, dryRun); out.person.push({ ...tag, why: res.text }) }
    else out.untouched.push({ ...tag, why: res.detail })
  }
  out.summary = `Research agent${dryRun ? ' (dry run)' : ''}: ${out.cleared.length} cleared, ${out.suggested.length} suggested, ${out.person.length} left for a person, ${out.untouched.length} untouched, ${out.skipped.length} skipped of ${queue.length} in the queue`
  if (!dryRun && (out.cleared.length || out.suggested.length || out.person.length)) {
    await recordAudit({ action: 'research.agent', summary: out.summary, detail: { cleared: out.cleared, suggested: out.suggested.map(s => s.order), person: out.person.map(p => p.order) }, actor })
  }
  return out
}
