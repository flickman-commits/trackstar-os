/**
 * Builds server/scrapers/ironmanCatalog.data.js: every IRONMAN and IRONMAN 70.3
 * race on ironman.com, with each year's results id, so an order for any of
 * them ("IRONMAN 70.3 Little Elm", "Santa Cruz 70.3") is researched without a
 * hand-written config (server/scrapers/ironmanCatalog.js turns it into
 * configs).
 *
 * Read for each race, all from IRONMAN's own sites:
 *   1. the race list: https://www.ironman.com/sitemap.xml?page=1..N, every
 *      /races/im-<x> and /races/im703-<x> page;
 *   2. the race page's JSON-LD: its name and address (the location weather uses);
 *   3. the race's /results page: the parent event id of its results embed;
 *   4. https://labs-v2.competitor.com/results/event/<parent>: __NEXT_DATA__
 *      subevents, one per year (wtc_eventid, wtc_name, wtc_eventdate).
 * Years from 2020 that have already run, one subevent each; a year with two
 * subevents of the race's own name is left out for a person.
 *
 * Races with a hand config (configs/ironman*.js, by ironman.slug) are skipped:
 * those stay as they are. Read-only; writes only the JSON file.
 *
 *   node scripts/build-ironman-catalog.mjs            # write the catalog
 *   node scripts/build-ironman-catalog.mjs --dry-run  # print, do not write
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'server/scrapers/ironmanCatalog.data.js')
const UA = { 'user-agent': 'Mozilla/5.0 (Trackstar results lookup)' }
const DRY = process.argv.includes('--dry-run')
const MIN_YEAR = 2020
const today = new Date().toISOString().slice(0, 10)

async function get(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) })
      if (res.status === 404) return null
      if (res.ok) return await res.text()
    } catch { /* retry */ }
    await new Promise(r => setTimeout(r, 1500 * (attempt + 1)))
  }
  return null
}

function handSlugs() {
  const dir = path.join(ROOT, 'server/scrapers/configs')
  const out = new Set()
  for (const f of fs.readdirSync(dir)) {
    const m = fs.readFileSync(path.join(dir, f), 'utf8').match(/platform:\s*'ironman'[\s\S]*?slug:\s*'([^']+)'/)
    if (m) out.add(m[1])
  }
  return out
}

async function raceSlugs() {
  const slugs = new Set()
  for (let page = 1; page <= 20; page++) {
    const xml = await get(`https://www.ironman.com/sitemap.xml?page=${page}`)
    if (!xml || !xml.includes('<loc>')) break
    for (const m of xml.matchAll(/<loc>https:\/\/www\.ironman\.com\/races\/(im(?:703)?-[a-z0-9-]+)<\/loc>/g)) slugs.add(m[1])
  }
  return [...slugs].sort()
}

function jsonLd(html) {
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      const d = JSON.parse(m[1])
      const ev = (d['@graph'] || [d]).find(x => x['@type'] === 'SportsEvent')
      if (ev) return ev
    } catch { /* next */ }
  }
  return null
}

function locationOf(ev) {
  const a = ev?.location?.address || {}
  const city = String(a.addressLocality || '').trim()
  const region = String(a.addressRegion || '').trim()
  const country = String(a.addressCountry || '').trim()
  const us = /^(united states|usa|us)$/i.test(country)
  const parts = [city, us ? region : (region && region !== city ? region : null), us ? null : country].filter(Boolean)
  return parts.length ? parts.join(', ') : null
}

async function subevents(parent) {
  const html = await get(`https://labs-v2.competitor.com/results/event/${parent}`)
  const m = html && html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)
  if (!m) return null
  try { return JSON.parse(m[1])?.props?.pageProps?.subevents || [] } catch { return null }
}

/** One year per subevent of the race's own name; two in a year is left out. */
function yearsOf(subs, half, dropped = []) {
  const byYear = new Map()
  for (const s of subs) {
    const date = String(s.wtc_eventdate || '').slice(0, 10)
    const year = Number(date.slice(0, 4))
    if (!year || year < MIN_YEAR || date > today) continue
    const name = String(s.wtc_name || '')
    if (!/ironman/i.test(name) || /\b70\.3\b/.test(name) !== half) continue
    if (/relay|aquabike|kids|5150|sprint|olympic|virtual|vr\b/i.test(name)) continue
    byYear.set(year, [...(byYear.get(year) || []), { id: s.wtc_eventid, date, name }])
  }
  const out = {}
  for (const [year, list] of [...byYear].sort((a, b) => a[0] - b[0])) {
    // A separate pro field ("2026 IRONMAN 70.3 Dallas-Little Elm - Pros") beside
    // the age-group race: the age-group one, which is who orders prints.
    const field = list.length > 1 ? list.filter(s => !/\bpros?\b|professional/i.test(s.name)) : list
    if (field.length === 1) out[year] = { id: field[0].id, date: field[0].date }
    else dropped.push(`${year} (${list.length} subevents)`)
  }
  return out
}

async function one(slug) {
  const half = slug.startsWith('im703-')
  const page = await get(`https://www.ironman.com/races/${slug}`)
  const ev = page && jsonLd(page)
  const name = String(ev?.name || '').trim()
  if (!name) return { slug, skip: 'no race page' }
  if (/championship/i.test(name) && /world/i.test(name)) return { slug, skip: 'world championship moves every year' }
  const results = await get(`https://www.ironman.com/races/${slug}/results`)
  const parent = results?.match(/results\/event\/([0-9a-f-]{36})/)?.[1]
  if (!parent) return { slug, skip: 'no results embed' }
  const subs = await subevents(parent)
  if (!subs) return { slug, skip: 'no subevents' }
  const dropped = []
  const years = yearsOf(subs, half, dropped)
  if (dropped.length) console.log(`\n  ${slug}: left out ${dropped.join(', ')}`)
  if (!Object.keys(years).length) return { slug, skip: `no ${MIN_YEAR}+ year run yet` }
  return { slug, name, half, eventId: parent, location: locationOf(ev), years }
}

const skipHand = handSlugs()
const slugs = (await raceSlugs()).filter(s => !skipHand.has(s))
console.log(`${slugs.length} races on ironman.com without a hand config`)
const races = [], skipped = []
for (let i = 0; i < slugs.length; i += 4) {
  const batch = await Promise.all(slugs.slice(i, i + 4).map(s => one(s).catch(e => ({ slug: s, skip: e.message }))))
  for (const r of batch) (r.skip ? skipped : races).push(r)
  process.stdout.write(`\r${Math.min(i + 4, slugs.length)}/${slugs.length}`)
}
console.log(`\n${races.length} races in the catalog, ${skipped.length} skipped`)
for (const s of skipped) console.log(`  skipped ${s.slug}: ${s.skip}`)
const doc = { readOn: today, source: 'ironman.com sitemap, race pages and results embeds; labs-v2.competitor.com subevents', races }
if (DRY) console.log(JSON.stringify(races.slice(0, 3), null, 2))
else {
  const head = '// Generated by scripts/build-ironman-catalog.mjs. Do not edit by hand: run the script again.\n'
  fs.writeFileSync(OUT, `${head}export default ${JSON.stringify(doc, null, 1)}\n`)
  console.log(`wrote ${path.relative(ROOT, OUT)}`)
}
