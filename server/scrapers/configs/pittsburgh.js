/**
 * Pittsburgh Marathon (DICK'S Sporting Goods Pittsburgh Marathon Weekend)
 * RaceRoster platform
 * Results: https://results.raceroster.com/v3/events/{eventCode}
 *
 * Sub-events (2026):
 *   261999 = DICK'S Sporting Goods Pittsburgh Marathon
 *   262000 = UPMC Health Plan Pittsburgh Half Marathon
 *   262001 = UPMC Health Plan Pittsburgh BACK Half Marathon
 *
 * Sub-events (2025):
 *   225165 = DICK'S Sporting Goods Pittsburgh Marathon
 *   225166 = UPMC Health Plan Pittsburgh Half Marathon
 *   225167 = KeyBank | UPMC Health Plan Pittsburgh BACK Half Marathon
 *
 * Race Roster only holds the in-person races from 2025. Its 2023 event
 * (vmp6zh6e7u6t4ry2, resultsType VIRTUAL) and 2024 event (5xqmgmgt9fmkx9dq,
 * every sub-event "VIRTUAL ...") are the virtual races, and it lists no 2022.
 *
 * 2022-2024 were timed by ChronoTrack and are read from Athlinks (master 6620,
 * events from alaska.athlinks.com/MasterEvents/Api/6620). The race's own
 * results page (thepittsburghmarathon.com/pages/results-pittsburgh-marathon)
 * links 2022 and 2023 to ChronoTrack (events 66258, 73251) and 2024 to
 * Athlinks 1078629. ChronoTrack prints pace rounded UP (2022 marathon: of
 * 1,314 finishers where up and nearest differ, 1,276 show up), so 2022 and
 * 2023 use pagePace ceil; Athlinks rounds to nearest (2024 bib 4755: 3:40:35
 * shows 8:25, ChronoTrack's copy 8:26). Courses are anchored so the relay,
 * 5K, Back-Half Half and Fitness Challenge stay out.
 *
 * Race weekend falls in early May, but do not derive a date from a "first
 * Sunday of May" rule — every year needs a source naming the day.
 */
const PITTSBURGH_COURSES = { marathon: /^marathon$/i, halfMarathon: /^half marathon$/i }

export default {
  platform: 'raceroster',
  raceName: 'Pittsburgh Marathon',
  yearOverrides: {
    2022: { platform: 'athlinks', masterEventId: 6620, eventIds: { 2022: 1010828 }, courseMap: PITTSBURGH_COURSES, pagePace: { 2022: { rule: 'ceil' } } },
    2023: { platform: 'athlinks', masterEventId: 6620, eventIds: { 2023: 1047178 }, courseMap: PITTSBURGH_COURSES, pagePace: { 2023: { rule: 'ceil' } } },
    2024: { platform: 'athlinks', masterEventId: 6620, eventIds: { 2024: 1078629 }, courseMap: PITTSBURGH_COURSES },
  },
  tag: 'Pittsburgh',
  location: 'Pittsburgh, PA',
  raceDates: {
    2022: '2022-05-01',
    2023: '2023-05-07',
    2024: '2024-05-05',
    2025: '2025-05-04',
    2026: '2026-05-03',
  },
  raceDateSources: {
    2022: 'findmymarathon.com per-year race archive (2,606 finishers) + marathonguide.com Pittsburgh Marathon results',
    2023: 'findmymarathon.com per-year race archive (3,004 finishers) + marathonguide.com Pittsburgh Marathon results',
    2024: 'marathonguide.com 2024 Pittsburgh Marathon results page + findmymarathon.com archive (3,587 finishers)',
    2025: 'findmymarathon.com per-year race archive (3,784 finishers) + marathonscout.com Pittsburgh results',
    2026: 'cbsnews.com/pittsburgh race-day results report naming Sun May 3 + results.raceroster.com official 2026 Pittsburgh Marathon Weekend results',
  },
  eventTypes: ['Marathon', 'Half Marathon'],
  eventSearchOrder: ['marathon', 'halfMarathon'],
  eventLabels: {
    marathon: 'Marathon',
    halfMarathon: 'Half Marathon',
  },
  // Athlinks (2022-2024) paces each distance from here; without it a half
  // was paced over 26.2 (1:39:09 came back 3:47/mi).
  distances: { marathon: 26.2, halfMarathon: 13.1 },
  aliases: [
    'Pittsburgh Marathon',
    "DICK'S Sporting Goods Pittsburgh Marathon",
    'Pittsburgh Half Marathon',
    'UPMC Health Plan Pittsburgh Half Marathon',
  ],
  keywords: ['pittsburgh'],
  keywordRequiresMarathon: true,
  eventCodes: {
    2025: 'a3kqfszb4xt5edr9',
    2026: '3m45g2s35y7abrk5',
  },
  subEventIds: {
    2025: {
      marathon: 225165,
      halfMarathon: 225166,
    },
    2026: {
      marathon: 261999,
      halfMarathon: 262000,
    },
  }
}
