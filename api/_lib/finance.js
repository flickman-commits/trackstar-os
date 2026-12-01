import { inBackground } from '../../server/lib/background.js'
import { forgetNeeds } from '../../server/domain/finance/needs.js'

/** What every Finance handler answers with when a domain call throws. */
export function answerError(res, error, tag) {
  if (error?.expose) return res.status(error.status || 400).json({ error: error.message })
  console.error(`[API ${tag}]`, error)
  return res.status(500).json({ error: 'Something went wrong. Try again, and tell Matt if it keeps happening.' })
}

/** A Finance save's body. Every save passes through here, so this is also where the kept Needs you cards are forgotten (needs.js). */
export function body(req) {
  if (req.method === 'POST') inBackground(forgetNeeds())
  return typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {}
}
