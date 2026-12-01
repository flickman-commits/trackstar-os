/**
 * /api/support/sync - bring the mirror up to date with the mailbox.
 *
 * Runs every 5 minutes from the cron (vercel.json), and on demand when a
 * rep presses Refresh on the Support page. One history.list call when
 * nothing changed. See server/domain/support/mailbox.js. Then any open
 * conversation still with someone who left is handed on (routing.js), the automatic
 * "we got your message" goes to new conversations (autoReply.js, when on), and
 * Claude drafts replies for the conversations that need one (draft.js).
 *
 * The cron calls it with GET (that is what Vercel sends). A person's Refresh
 * is a POST: a GET from a browser, which any link or image tag can make,
 * runs nothing.
 */
import { setCors, isCronRequest } from '../../_lib/auth.js'
import { recordCronSuccess } from '../../../server/lib/cronJobs.js'
import { alertCronFailure } from '../../_lib/alerts.js'
import { requireCapability } from '../../_lib/users.js'
import { sync, isConnected, alertMailboxDown, clearMailboxDownAlert } from '../../../server/domain/support/mailbox.js'
import { refreshTokenIfDue, ensureSubscribed, catchUpIfDue } from '../../../server/domain/support/instagram.js'
import { draftPending } from '../../../server/domain/support/draft.js'
import { sendAutoReplies } from '../../../server/domain/support/autoReply.js'
import { tagPendingCases } from '../../../server/domain/support/cases.js'
import { handOffStranded } from '../../../server/domain/support/routing.js'

export default async function handler(req, res) {
  if (setCors(req, res, { methods: 'GET, POST, OPTIONS' })) return
  const cron = isCronRequest(req)
  if (!cron) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
    const user = await requireCapability(req, res, 'support')
    if (!user) return
  }
  try {
    // Instagram needs no sync (the webhook delivers), only its long-lived token kept alive.
    try {
      const ig = await refreshTokenIfDue()
      if (ig.refreshed) console.log('[support.instagram] token refreshed')
      // Without a webhook subscription Meta sends nothing; check it hourly, and catch up on anything missed.
      const sub = await ensureSubscribed()
      if (sub.subscribed) console.warn('[support.instagram] webhook subscription was missing; subscribed again')
      const caught = await catchUpIfDue()
      if (caught.seen) console.log(`[support.instagram] hourly catch-up read ${caught.seen} recent DMs (already-stored ones are left as they are)`)
    } catch (err) {
      console.warn(`[support.instagram] upkeep: ${err.message}`)
    }
    if (!(await isConnected())) {
      // Every five minutes, so the quiet inbox is noticed within the hour, not next Monday.
      if (cron) await alertMailboxDown('The support mailbox is not connected: no new email comes in and nothing goes out from fast@ (proofs, designer questions, Support replies) until an admin presses Connect on the Support page.')
      if (cron) await recordCronSuccess(req.url)  // a disconnected mailbox is alerted on its own (alertMailboxDown)
      return res.status(200).json({ skipped: 'not_connected' })
    }
    const out = await sync()
    await clearMailboxDownAlert()
    if (out.imported || out.failed) console.log(`[support.sync] ${out.mode}: imported ${out.imported}, failed ${out.failed}`)
    // Open conversations still with someone who left go to whoever routing picks (routing.js). Never fails the sync.
    try {
      const stranded = await handOffStranded()
      if (stranded.handedOff) console.log(`[support.routing] handed on ${stranded.handedOff} open conversations from people no longer on the team`)
    } catch (err) {
      console.warn(`[support.routing] ${err.message}`)
    }
    // "We got your message" to new conversations, when switched on (autoReply.js). Never fails the sync.
    try {
      const ack = await sendAutoReplies()
      if (ack.sent || ack.failed) console.log(`[support.autoReply] sent ${ack.sent}, failed ${ack.failed}`)
    } catch (err) {
      console.warn(`[support.autoReply] ${err.message}`)
    }
    // Claude's drafts for what just came in (and anything still waiting on one). Never fails the sync.
    let drafts = null
    try {
      // The cron drafts four at a time for up to three minutes of this
      // five-minute function; a person's Refresh only waits for a couple.
      drafts = cron
        ? await draftPending({ limit: 30, concurrency: 4, budgetMs: 180_000 })
        : await draftPending({ limit: 2, concurrency: 2 })
      if (drafts.drafted || drafts.failed) console.log(`[support.draft] drafted ${drafts.drafted}, failed ${drafts.failed}, waiting ${drafts.waiting}`)
    } catch (err) {
      console.warn(`[support.draft] ${err.message}`)
    }
    // Closed conversations filed as cases (cases.js): a few each run, newest first. Never fails the sync.
    let cases = null
    if (cron) {
      try {
        cases = await tagPendingCases({ limit: 12, budgetMs: 40_000 })
        if (cases.tagged || cases.failed) console.log(`[support.cases] tagged ${cases.tagged}, failed ${cases.failed}`)
      } catch (err) {
        console.warn(`[support.cases] ${err.message}`)
      }
    }
    if (cron) await recordCronSuccess(req.url)
    return res.status(200).json({ ...out, drafts, cases })
  } catch (error) {
    console.error('[API /support/sync]', error)
    // Only the cron's failures: a person's Refresh sees its own error.
    if (cron) await alertCronFailure('support-sync', error)
    return res.status(500).json({ error: 'The mailbox sync failed. Try again in a minute.' })
  }
}
