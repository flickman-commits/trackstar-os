/**
 * Marine Corps Marathon - RTRT platform
 * Results: https://track.rtrt.me/e/MCM-{year} (2023 onward; marinemarathon.com/results
 * links the RTRT trackers). RTRT has no MCM event before 2023: api.rtrt.me
 * answers "Invalid Event Name:MCM-2019", and since late 2026 the same for
 * MCM-2022 (it used to answer; every 2022 order came back upstream_error).
 *
 * 2022 is on Xacte, the timer's own historical results, which is where
 * marinemarathon.com/results sends older years ("Historical data" ->
 * results.xacte.com/?mid=119). Discovery: GET feeds.xacte.com/metaeventconfig?kw=mcm
 * lists each edition's Xacte event id and date; results.xacte.com/json/search?
 * eventId=<id>&search=<surname> gives the subeventId. The page that renders is
 * https://results2.xacte.com/#/e/<id>/searchable (the v2 app says "Event not
 * found" for 2022). Xacte has nothing for 2020 or 2021.
 *
 * 2020 and 2021 were virtual only (no race on the course). Athlinks lists them
 * (raceId 940167 dated 2020-10-23, 994636 dated 2021-10-01 with a run window to
 * Nov 11 and 10K / Marathon / 50K "Runner" courses), but those are self-reported
 * virtual times, not timed results, so they are left out: research by hand.
 *
 * 2019 lives on Athlinks, master event 3281 ("Marine Corps Marathon",
 * Washington DC). Discovery: GET alaska.athlinks.com/Events/Race/Api/Find?term=
 * Marine%20Corps%20Marathon lists every edition's raceId and date; wire a year
 * through yearOverrides with the raceId whose eventDate matches.
 */
export default {
  platform: 'rtrt',
  raceName: 'Marine Corps Marathon',
  tag: 'MCM',
  location: 'Arlington, VA',
  eventPrefix: 'MCM',
  yearOverrides: {
    // Xacte event 2528 "47th Marine Corps Marathon", eventdate 2022-10-30 07:55
    // (feeds.xacte.com/metaeventconfig?kw=mcm). Sub-event 6297 "Marathon", finish
    // split 42195 m (is_metric). Net = chip, Clock = gun.
    2022: { platform: 'xacte', eventIds: { 2022: 2528 }, subEvents: { 2022: { marathon: { id: 6297, distance: 42195 } } } },
    // Athlinks raceId 668089, eventDate 2019-10-27, 26,063 finishers. One
    // course ("Marathon", 42164.81 m), one leg, chip-ranked; no splits.
    2019: {
      platform: 'athlinks',
      masterEventId: 3281,
      eventIds: { 2019: 668089 },
      courseMap: { marathon: /^(full )?marathon$/i },
    },
  },
  raceDates: {
    2019: '2019-10-27',
    2022: '2022-10-30',
    2023: '2023-10-29',
    2024: '2024-10-27',
    2025: '2025-10-26',
    2026: '2026-10-25',
  },
  raceDateSources: {
    2019: 'Athlinks race 668089 (master event 3281) eventDate 2019-10-27, the 44th MCM; result entryDate for finishers is the same day',
    2022: 'Washington Post race report published 2022-10-30 ("Kyle King wins 47th Marine Corps Marathon") + RunWashington report dated 2022-10-30',
    2023: 'Stars and Stripes race-day report published 2023-10-29 + Washington Post 2023-10-29 coverage of the 48th MCM',
    2024: 'Stars and Stripes race-day report published 2024-10-27 ("Marine wins the 49th annual") + MarathonGuide 2024 results page',
    2025: 'military.com 50th MCM report published 2025-10-26 + Stars and Stripes gallery dated 2025-10-26',
    2026: 'marinemarathon.com event page giving the 51st MCM as Sunday October 25 2026 + WTOP registration coverage naming that date',
  },
  eventTypes: ['Marathon'],
  defaultEventType: 'Marathon',
  distanceMiles: 26.2,
  // MCM weekend also runs a 10K on the same RTRT event, and a 10K finisher
  // came back labelled "Marathon" (2023, 1:42:35). Declaring the course lets
  // the scraper drop entrants who only ran the 10K. Course id read off the
  // 2025 profile payload ("course":"marathon").
  eventSearchOrder: ['marathon'],
  eventLabels: { marathon: 'Marathon' },
  courseMap: { marathon: 'marathon' },
  distances: { marathon: 26.2 },
  // Public app identifiers observed from the web tracker
  aliases: [
    'Marine Corps Marathon',
    'MCM Marathon',
    'MCM'
  ],
  keywords: ['marine corps', 'mcm'],
  keywordRequiresMarathon: true
}
