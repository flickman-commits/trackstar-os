/**
 * Rocky Run, Philadelphia - RaceRoster platform. A Saturday in mid November
 * (the second Saturday), a week before the Philadelphia Marathon; runners who
 * ordered it by mistake as a Philadelphia print are why it is wired up
 * (Nov 2026).
 * Results: https://results.raceroster.com/v3/events/{eventCode}
 *
 * Three distances are sold, each with its own production file in
 * Races/Rocky Run/Illustrator Files:
 *   - the 13.1 "Italian Stallion Challenge": the 5K and the 10 Mile run back
 *     to back, scored as one combined time. Sold and printed as the Half
 *     Marathon (the design says "Half Marathon" with an Italian Stallion
 *     Challenge badge): "Rocky Run / Half Marathon".
 *   - the 10 Mile ("Rocky Run / 10 Miler")
 *   - the 5K ("Rocky Run / 5K")
 * Mount Drago (a timed hill segment inside the 10 mile course) is not sold.
 *
 * A challenge runner has rows in the 5K, the 10 Mile and the 13.1, all under
 * one bib. The scraper keeps one row per bib, the first in eventSearchOrder,
 * so a challenge runner gets the 13.1. Someone who ran the challenge but
 * wants a 10 mile or 5K print has to have the event set by hand.
 *
 * Event codes: the 2026 event (aqv6z9x6wkpp7kfv) came from the results link
 * on raceroster.com/events/2026/166342/rocky-run; the other years from its
 * relatedEvents. Each was confirmed with /v2/api/events/{code} (name "Rocky
 * Run", eventDate in that year), and the sub-event ids read off
 * /v2/api/events/{code}/sub-events/{id} for the ids participant-search
 * returns. Race Roster reports whole seconds (timePrecision full_second), and
 * there is no gun time.
 *   2021 bj2fyj2k5k4ahmwu  5K 113990, 10 Mile 113991, Italian Stallion Challenge (13.1 Miles) 113992
 *   2022 qnuqrvwu9qfax2xk  5K Run 152725, 10 Mile Run 152726, Italian Stallion Challenge (13.1) 152727
 *   2023 23hw2qmr94b99bxu  5K 186145, 10 Mile 186146, 13.1 Italian Stallion Challenge 186147
 *   2024 zttvgp3d2c9drtcx  5K 215931, 10 Mile 215932, 13.1 Italian Stallion Challenge 215933
 *   2025 vnpkx4ghvbmebjce  5K 246685, 10 Mile 246686, 13.1 Italian Stallion Challenge 246687
 *   2026 aqv6z9x6wkpp7kfv  5K Run 385414, 10 Mile Run 385415, 13.1 Italian Stallion Challenge 385416
 * relatedEvents has no 2020 (no in-person race), and years before 2020 are
 * never wired.
 */
export default {
  platform: 'raceroster',
  raceName: 'Rocky Run',
  tag: 'RockyRun',
  location: 'Philadelphia, PA',
  raceDates: {
    2021: '2021-11-13',
    2022: '2022-11-12',
    2023: '2023-11-11',
    2024: '2024-11-09',
    2025: '2025-11-08',
    2026: '2026-11-14',
  },
  raceDateSources: {
    2021: 'results.raceroster.com /v2/api/events/bj2fyj2k5k4ahmwu eventDate 2021-11-13',
    2022: 'results.raceroster.com /v2/api/events/qnuqrvwu9qfax2xk eventDate 2022-11-12',
    2023: 'results.raceroster.com /v2/api/events/23hw2qmr94b99bxu eventDate 2023-11-11',
    2024: 'results.raceroster.com /v2/api/events/zttvgp3d2c9drtcx eventDate 2024-11-09',
    2025: 'results.raceroster.com /v2/api/events/vnpkx4ghvbmebjce eventDate 2025-11-08',
    2026: 'results.raceroster.com /v2/api/events/aqv6z9x6wkpp7kfv eventDate 2026-11-14',
  },
  // The second Saturday of November: true of every edition 2021-2026.
  calculateDate: (year) => {
    const d = new Date(Date.UTC(year, 10, 1))
    const firstSat = 1 + ((6 - d.getUTCDay() + 7) % 7)
    return new Date(Date.UTC(year, 10, firstSat + 7, 12))
  },
  eventTypes: ['Half Marathon', '10 Mile', '5K'],
  // No main design: every distance's file is "Rocky Run / <distance>" (isMainEvent).
  everyEventOwnFile: true,
  eventSearchOrder: ['halfMarathon', 'tenMile', 'fiveK'],
  eventLabels: {
    halfMarathon: 'Half Marathon',
    tenMile: '10 Mile',
    fiveK: '5K',
  },
  distances: { halfMarathon: 13.1, tenMile: 10, fiveK: 3.1 },
  distanceMiles: 13.1,
  aliases: [
    'Rocky Run',
    'Rocky Run Philadelphia',
    'RockyRun',
    'Rocky Run Half Marathon',
    'Rocky Run 13.1',
    'Rocky Run 10 Miler',
    'Rocky Run 10 Mile',
    'Rocky Run 5K',
    'Italian Stallion Challenge',
  ],
  keywords: ['rocky run', 'rockyrun', 'italian stallion'],
  keywordRequiresMarathon: false,
  eventCodes: {
    2021: 'bj2fyj2k5k4ahmwu',
    2022: 'qnuqrvwu9qfax2xk',
    2023: '23hw2qmr94b99bxu',
    2024: 'zttvgp3d2c9drtcx',
    2025: 'vnpkx4ghvbmebjce',
    2026: 'aqv6z9x6wkpp7kfv',
  },
  subEventIds: {
    2021: { halfMarathon: 113992, tenMile: 113991, fiveK: 113990 },
    2022: { halfMarathon: 152727, tenMile: 152726, fiveK: 152725 },
    2023: { halfMarathon: 186147, tenMile: 186146, fiveK: 186145 },
    2024: { halfMarathon: 215933, tenMile: 215932, fiveK: 215931 },
    2025: { halfMarathon: 246687, tenMile: 246686, fiveK: 246685 },
    2026: { halfMarathon: 385416, tenMile: 385415, fiveK: 385414 },
  },
}
