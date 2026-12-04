/**
 * IRONMAN 70.3 Eagleman (Cambridge, MD). IRONMAN platform (IronmanScraper).
 * Official results: https://www.ironman.com/races/im703-eagleman/results
 * Parent event d26b290a-86fe-e111-aa75-005056956277 on labs-v2.competitor.com (the id in that
 * page's results embed). Each year below is a subevent read off
 * https://labs-v2.competitor.com/results/event/d26b290a-86fe-e111-aa75-005056956277 (__NEXT_DATA__
 * subevents: wtc_eventid, wtc_name, wtc_eventdate), read 2026-12-04. To add a
 * year, read the new subevent there; never guess an id.
 */
export default {
  platform: 'ironman',
  raceName: "IRONMAN 70.3 Eagleman",
  tag: 'IM703Eagleman',
  location: "Cambridge, MD",
  ironman: { slug: 'im703-eagleman', eventId: 'd26b290a-86fe-e111-aa75-005056956277', half: true, places: ["eagleman"] },
  eventTypes: ['IRONMAN 70.3'],
  defaultEventType: 'IRONMAN 70.3',
  distanceMiles: 70.3,
  aliases: ["IRONMAN 70.3 Eagleman", "Ironman 70.3 Eagleman", "Eagleman 70.3", "Eagleman"],
  raceDates: {
    2022: '2022-06-12',
    2023: '2023-06-11',
    2024: '2024-06-09',
    2025: '2025-06-08',
    2026: '2026-06-14',
  },
  raceDateSources: {
    2022: "labs-v2.competitor.com subevent \"2022 IRONMAN 70.3 Eagleman\" wtc_eventdate 2022-06-12",
    2023: "labs-v2.competitor.com subevent \"2023 IRONMAN 70.3 Eagleman\" wtc_eventdate 2023-06-11",
    2024: "labs-v2.competitor.com subevent \"2024 IRONMAN 70.3 Eagleman\" wtc_eventdate 2024-06-09",
    2025: "labs-v2.competitor.com subevent \"2025 IRONMAN 70.3 Eagleman\" wtc_eventdate 2025-06-08",
    2026: "labs-v2.competitor.com subevent \"2026 IRONMAN 70.3 Eagleman\" wtc_eventdate 2026-06-14",
  },
  eventIds: {
    2022: '3c80e4ce-e1ce-4cf7-ab46-be0ac547ef9c',
    2023: '492f4a98-d43f-4f8d-8817-05e59893d155',
    2024: 'ede48026-ea03-4c1e-8ed2-7ab6ecacac48',
    2025: 'cf9bf8c9-1321-49a6-a9a8-e5acdef75c35',
    2026: 'f8a995ff-b881-4d9f-b869-51426c020ba1',
  },
}
