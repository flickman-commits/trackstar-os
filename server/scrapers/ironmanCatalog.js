/**
 * Every IRONMAN and IRONMAN 70.3 race on ironman.com as an IronmanScraper
 * config, from ironmanCatalog.data.js (written by
 * scripts/build-ironman-catalog.mjs; run it again for a new year or race).
 *
 * Why: customers name the race however they like ("IRONMAN 70.3 Little Elm",
 * "Ironman 70.3 Santa Cruz"), and IRONMAN runs about 150 races that all read
 * the same results service. A hand config per race left most of them as
 * "Needs a scraper". These configs are used only to match an order's race
 * name (findIronmanConfig in index.js), after the hand configs. They are not
 * in the sweep, the coverage report or the race lists: those stay the races
 * someone set up.
 *
 * The platform is the one the hand configs use and their fixtures verify
 * (Wisconsin, Waco, New York, Lake Placid, Eagleman); every year id here was
 * read off IRONMAN's own results embed, never guessed.
 */
import catalog from './ironmanCatalog.data.js'

/** Lowercase, accents and apostrophes gone: "Hawai`i" and "Hawaii", "Málaga" and "Malaga" match. */
export function foldName(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/['`‘’ʼ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

/**
 * The words that name the place: the race name after "IRONMAN [70.3]", whole
 * and in its parts ("Dallas-Little Elm" -> "dallas-little elm", "dallas",
 * "little elm"). Parts shorter than 3 letters are dropped.
 */
export function placesOf(name) {
  const base = foldName(name).replace(/^iron\s*man\s+(70\.3\s+)?/, '').trim()
  if (!base) return []
  const parts = base.split(/\s*[-–,/]\s*|\s+-\s+/).map(p => p.trim())
  return [...new Set([base, ...parts])].filter(p => p.length >= 3)
}

function tagOf(name, half) {
  const base = String(name).replace(/^IRONMAN\s+(70\.3\s+)?/i, '')
  const words = foldName(base).replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter(Boolean)
  return `${half ? 'IM703' : 'IM'}${words.map(w => w[0].toUpperCase() + w.slice(1)).join('')}`
}

/** One catalog race as a config in the shape of configs/ironmanMaryland.js. */
export function configOf(race) {
  const years = Object.entries(race.years || {}).sort((a, b) => Number(a[0]) - Number(b[0]))
  const label = race.half ? 'IRONMAN 70.3' : 'IRONMAN'
  return {
    platform: 'ironman',
    raceName: race.name,
    tag: tagOf(race.name, race.half),
    location: race.location || null,
    ironman: { slug: race.slug, eventId: race.eventId, half: Boolean(race.half), places: placesOf(race.name), fromCatalog: true },
    eventTypes: [label],
    defaultEventType: label,
    distanceMiles: race.half ? 70.3 : 140.6,
    aliases: [race.name],
    raceDates: Object.fromEntries(years.map(([y, v]) => [y, v.date])),
    raceDateSources: Object.fromEntries(years.map(([y, v]) => [y, `labs-v2.competitor.com subevent ${v.id} wtc_eventdate ${v.date} (catalog read ${catalog.readOn})`])),
    eventIds: Object.fromEntries(years.map(([y, v]) => [y, v.id])),
  }
}

export const CATALOG_CONFIGS = (catalog.races || []).map(configOf)
