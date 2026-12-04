/**
 * IRONMAN Lake Placid (Lake Placid, NY). IRONMAN platform (IronmanScraper).
 * Official results: https://www.ironman.com/races/im-lake-placid/results
 * Parent event c398aa20-f278-e111-b16a-005056956277 on labs-v2.competitor.com (the id in that
 * page's results embed). Each year below is a subevent read off
 * https://labs-v2.competitor.com/results/event/c398aa20-f278-e111-b16a-005056956277 (__NEXT_DATA__
 * subevents: wtc_eventid, wtc_name, wtc_eventdate), read 2026-12-04. To add a
 * year, read the new subevent there; never guess an id.
 */
export default {
  platform: 'ironman',
  raceName: "IRONMAN Lake Placid",
  tag: 'IMLakePlacid',
  location: "Lake Placid, NY",
  ironman: { slug: 'im-lake-placid', eventId: 'c398aa20-f278-e111-b16a-005056956277', half: false, places: ["lake placid", "placid"] },
  eventTypes: ['IRONMAN'],
  defaultEventType: 'IRONMAN',
  distanceMiles: 140.6,
  aliases: ["IRONMAN Lake Placid", "Ironman Lake Placid", "Lake Placid Ironman", "Lake Placid Triathlon"],
  raceDates: {
    2022: '2022-07-24',
    2023: '2023-07-23',
    2024: '2024-07-21',
    2025: '2025-07-20',
    2026: '2026-07-19',
  },
  raceDateSources: {
    2022: "labs-v2.competitor.com subevent \"2022 IRONMAN Lake Placid\" wtc_eventdate 2022-07-24",
    2023: "labs-v2.competitor.com subevent \"2023 IRONMAN Lake Placid\" wtc_eventdate 2023-07-23",
    2024: "labs-v2.competitor.com subevent \"2024 IRONMAN Lake Placid\" wtc_eventdate 2024-07-21",
    2025: "labs-v2.competitor.com subevent \"2025 IRONMAN Lake Placid\" wtc_eventdate 2025-07-20",
    2026: "labs-v2.competitor.com subevent \"2026 IRONMAN Lake Placid\" wtc_eventdate 2026-07-19",
  },
  eventIds: {
    2022: 'a008904e-57a7-4da8-a7e9-d7da56635040',
    2023: '757a8a81-51f7-4c0c-a7f7-d240e8271a73',
    2024: '708d7255-c4fa-4ed2-96a4-5a350f1dacb0',
    2025: 'b22a23ca-da28-464a-9dbe-89d86510c4ab',
    2026: 'a20c39b2-2f1b-40dc-ae85-3e2f41e5ab07',
  },
}
