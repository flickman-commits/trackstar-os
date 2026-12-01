/**
 * GET /api/cron/custom-statements - 14, 15 and 16 UTC on the 28th to the
 * 31st; from 10am Eastern on the last day of the month Matt gets each
 * designer's custom statement in his Slack DM to forward, once (server/domain/orders/customStatements.js). Cron only.
 */
import { isCronRequest } from '../../_lib/auth.js'
import { sendCustomStatements } from '../../../server/domain/orders/customStatements.js'
import { alertError } from '../../_lib/alerts.js'

export default async function handler(req, res) {
  if (!isCronRequest(req)) return res.status(401).json({ error: 'Unauthorized' })
  try {
    const out = await sendCustomStatements()
    console.log(`[cron/custom-statements] ${JSON.stringify(out)}`)
    return res.status(200).json(out)
  } catch (error) {
    console.error('[cron/custom-statements]', error)
    await alertError('custom-statements', error)
    return res.status(500).json({ error: 'Statements failed' })
  }
}
