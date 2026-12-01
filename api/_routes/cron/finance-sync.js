/**
 * GET /api/cron/finance-sync - each morning on the hour, 10:00 to 18:00 UTC
 * (Vercel crons run on UTC, so there is a 6am Eastern run in winter and in
 * summer and the numbers are in by 7). Fill the Trybe tab from the Trybe API
 * (trybeSync.js), then read the Daily Tracker's raw tabs into the ledger
 * (server/domain/finance/sheetSync.js). The whole year every time; only
 * changed days are written. Then keep each partner race's payout current
 * while its window is open (racePayouts.refreshLive), and write what they
 * earn each day to the sheet's Race Payouts tab (racePayoutSheet.js), and what
 * the hourly team's time cost each day to its Hourly Labor tab
 * (hourlyLaborSheet.js), and what the designers earned on customs to its
 * Custom Payouts tab (customPayoutSheet.js). Cron only.
 */
import { isCronRequest } from '../../_lib/auth.js'
import { syncFromSheet } from '../../../server/domain/finance/sheetSync.js'
import { refreshLive } from '../../../server/domain/finance/racePayouts.js'
import { syncTrybe } from '../../../server/domain/finance/trybeSync.js'
import { refreshRecent } from '../../../server/domain/finance/replacements.js'
import { syncRacePayoutSheet } from '../../../server/domain/finance/racePayoutSheet.js'
import { syncHourlyLaborSheet } from '../../../server/domain/finance/hourlyLaborSheet.js'
import { syncCustomPayoutSheet } from '../../../server/domain/finance/customPayoutSheet.js'
import { alertError } from '../../_lib/alerts.js'

export default async function handler(req, res) {
  if (!isCronRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
  try {
    // Trybe first, so the sheet read below picks up today's rows. On its own: a Trybe hiccup must not stop the sheet sync.
    let trybe
    try { trybe = await syncTrybe() }
    catch (err) { console.warn('[cron/finance-sync] trybe:', err?.message); trybe = { error: 'trybe sync failed' } }
    const out = await syncFromSheet()
    out.trybe = trybe
    // The races second, and on their own: a Shopify or Attio hiccup must not fail the sheet sync.
    try { out.races = await refreshLive({ maxAgeMinutes: 45, freshDeals: true }) }
    catch (err) { console.warn('[cron/finance-sync] race payouts:', err?.message); out.races = { error: 'refresh failed' } }
    // What Artelo billed for recent replacements, so the Replacements page never waits on Artelo.
    try { await refreshRecent(); out.replacements = 'read' }
    catch (err) { console.warn('[cron/finance-sync] replacements:', err?.message); out.replacements = { error: 'refresh failed' } }
    try { out.racesSheet = await syncRacePayoutSheet() }
    catch (err) { console.warn('[cron/finance-sync] race payouts sheet:', err?.message); out.racesSheet = { error: 'sheet write failed' } }
    try { out.laborSheet = await syncHourlyLaborSheet() }
    catch (err) { console.warn('[cron/finance-sync] hourly labor sheet:', err?.message); out.laborSheet = { error: 'sheet write failed' } }
    try { out.customsSheet = await syncCustomPayoutSheet() }
    catch (err) { console.warn('[cron/finance-sync] custom payouts sheet:', err?.message); out.customsSheet = { error: 'sheet write failed' } }
    console.log(`[cron/finance-sync] ${JSON.stringify(out)}`)
    return res.status(200).json(out)
  } catch (error) {
    console.error('[cron/finance-sync]', error)
    await alertError('finance-sync', error)
    return res.status(500).json({ error: 'Sync failed' })
  }
}
