/**
 * /api/support/kind - kind words from customers, for the strip across the top of Support.
 *
 *   GET                         { kind: [...] } newest said first
 *   GET  ?threadId=             { kind: [...] } the ones marked in this conversation
 *   POST { messageId, quote }   mark a customer's message as kind (again: update the quote)
 *   POST { messageId, remove }  take it off (whoever marked it, or an admin)
 */
import { setCors } from '../../_lib/auth.js'
import { requireCapability, recordAudit } from '../../_lib/users.js'
import { listKindWords, kindInThread, markKind, unmarkKind } from '../../../server/domain/support/kindWords.js'
import { sendPublicError } from '../../../server/lib/publicError.js'

export default async function handler(req, res) {
  if (setCors(req, res, { methods: 'GET, POST, OPTIONS' })) return
  if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })
  const user = await requireCapability(req, res, 'support')
  if (!user) return
  try {
    if (req.method === 'GET') {
      const threadId = String(req.query?.threadId || '')
      return res.status(200).json({ kind: threadId ? await kindInThread(threadId) : await listKindWords() })
    }
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {}
    if (body.remove) {
      const out = await unmarkKind({ messageId: body.messageId, actor: user })
      if (out.removed) await recordAudit({ action: 'support.kind_unmark', summary: 'Took a kind message off the Support strip', detail: { messageId: body.messageId }, actor: user })
      return res.status(200).json(out)
    }
    const kind = await markKind({ messageId: body.messageId, quote: body.quote, actor: user })
    await recordAudit({ action: 'support.kind_mark', summary: `Marked a message from ${kind.name || 'a customer'} as kind`, detail: { messageId: kind.messageId, threadId: kind.threadId }, actor: user })
    return res.status(200).json({ kind })
  } catch (error) {
    console.error('[API /support/kind]', error?.message)
    return sendPublicError(res, error)
  }
}
