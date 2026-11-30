/**
 * Dallas Marathon (BMW Dallas Marathon) — marathon, half and 50K ultra, mid-December.
 * MyChipTime platform. Each distance has its own event id; the per-year
 * "landing" id holds no finishers (results live under the per-distance child ids).
 * Results: https://www.mychiptime.com/searchevent.php?id={id}
 *
 * Marathon results use the wide gun+chip column layout -> parseMode 'columns'.
 * Verified finisher: Travis Dowd, bib 22, 2:26:08 (2024 Marathon, id 16249).
 *
 * The 50K ultra (Nov 2026: its own design, "Dallas Marathon / Ultra
 * Marathon") is another child of the same landing page, run the same Sunday.
 * Its ids were read off each landing page's links ("50K Ultra Marathon
 * Results", "Ultra", "50K ULTRA MARATHON") and each event page checked for
 * its date: 12/11/2022, 12/10/2023, 12/15/2024, 12/14/2025. The race's press
 * releases send runners to dallas.mychiptime.com for results.
 */
export default {
  platform: 'mychiptime',
  raceName: 'Dallas Marathon',
  tag: 'Dallas',
  location: 'Dallas, TX',
  parseMode: 'columns',
  endpoint: 'searchResultGen.php',
  raceDates: {
    2022: '2022-12-11',
    2023: '2023-12-10',
    2024: '2024-12-15',
    2025: '2025-12-14',
    2026: '2026-12-13',
  },
  raceDateSources: {
    2022: 'mychiptime.com results + wikipedia.org',
    2023: 'raceroster.com + goandrace.com + dallasnews.com',
    2024: 'mychiptime.com results + goandrace.com',
    2025: 'dallasnews.com race report dated 2025-12-14 (Steven Fahy 2:23:50, a local winning his debut for the second year running) + fox4news.com "54th BMW Dallas Marathon draws 19,000 runners"',
    2026: 'endurancesportswire.com "BMW Dallas Marathon Opens 2026 Registration Ahead of Milestone 55th Year" (weekend Dec 11-13; the full is the Sunday, 8:00 a.m. CT) + 13milers.com "Dallas BMW Marathon - Sun 13th Dec 2026"',
  },
  eventTypes: ['Marathon', 'Half Marathon', 'Ultra Marathon'],
  eventSearchOrder: ['marathon', 'halfMarathon', 'ultraMarathon'],
  eventLabels: {
    marathon: 'Marathon',
    halfMarathon: 'Half Marathon',
    ultraMarathon: 'Ultra Marathon',
  },
  // 50K. The page prints its own Total Pace, which is used as shown.
  distances: { ultraMarathon: 31.07 },
  aliases: [
    'Dallas Marathon',
    'BMW Dallas Marathon',
    'Dallas Half Marathon',
    'Dallas Ultra Marathon',
    'Dallas 50K',
  ],
  keywords: ['dallas'],
  keywordRequiresMarathon: true,
  // Per-distance child event ids. These are NOT derivable from the per-year
  // landing id (the offset varies: 2022 +127, 2023 +56, 2024 +117), so each
  // one is read off the landing page's own child links rather than guessed.
  //   2022 landing 14672, 2023 landing 15463, 2024 landing 16132, 2025 landing 16544
  eventIds: {
    2022: { marathon: '14799', halfMarathon: '14798', ultraMarathon: '14800' },
    2023: { marathon: '15519', halfMarathon: '15518', ultraMarathon: '15522' },
    2024: { marathon: '16249', halfMarathon: '16248', ultraMarathon: '16250' },
    2025: { marathon: '16993', halfMarathon: '16991', ultraMarathon: '16995' },
  }
}
