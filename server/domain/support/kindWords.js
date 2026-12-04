/**
 * Kind words: what customers say about the work, marked from a conversation
 * and scrolled across the top of Support so the team remembers people like
 * what we make (Matt, 2026-12-04). Anyone on Support marks one; the person
 * who marked it, or an admin, takes it off.
 */
import prisma from '../../db.js'
import { UserError } from './errors.js'

const MAX_QUOTE = 300

function actorName(actor) {
  return [actor?.firstName, actor?.lastName].filter(Boolean).join(' ') || 'Someone'
}

/** "Mary Kay Jones" -> "Mary J.", "mary" -> "Mary". For the strip: first name and last initial. Pure. */
export function shortName(name) {
  const parts = String(name || '').replace(/[<"].*$/, '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length || parts[0].includes('@')) return ''
  const cap = w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
  return parts.length > 1 ? `${cap(parts[0])} ${parts[parts.length - 1].charAt(0).toUpperCase()}.` : cap(parts[0])
}

/**
 * The customer's own words from a message: no quoted reply under it, no
 * signature, one paragraph, cut at a sentence near MAX_QUOTE. What the box
 * opens with; the rep trims it to the kind part. Pure.
 */
export function suggestQuote(bodyText) {
  const lines = []
  for (const line of String(bodyText || '').split(/\r?\n/)) {
    if (/^\s*>/.test(line)) break
    if (/^\s*On .+wrote:\s*$/i.test(line) || /^\s*-{2,}\s*(Original Message)?/i.test(line) || /^\s*Sent from my /i.test(line)) break
    lines.push(line)
  }
  let text = lines.join(' ').replace(/\s+/g, ' ').trim()
  if (text.length <= MAX_QUOTE) return text
  text = text.slice(0, MAX_QUOTE)
  const end = Math.max(text.lastIndexOf('. '), text.lastIndexOf('! '), text.lastIndexOf('? '))
  return end > 60 ? text.slice(0, end + 1) : `${text.slice(0, text.lastIndexOf(' '))}...`
}

/** Clean a quote as typed: one line, no wrapping quote marks, at most MAX_QUOTE. Pure. */
export function cleanQuote(q) {
  return String(q || '').replace(/\s+/g, ' ').trim().replace(/^["“”']+|["“”']+$/g, '').trim().slice(0, MAX_QUOTE)
}

const SELECT = { id: true, messageId: true, threadId: true, quote: true, customerName: true, saidAt: true, markedById: true, markedByName: true }
const shape = k => ({ ...k, name: shortName(k.customerName) })

/** Newest said first. */
export async function listKindWords({ limit = 60 } = {}) {
  const rows = await prisma.supportKindWord.findMany({ orderBy: { saidAt: 'desc' }, take: Math.min(Math.max(Number(limit) || 60, 1), 200), select: SELECT })
  return rows.map(shape)
}

/** The messages in a thread already marked, by message id, for the hearts. */
export async function kindInThread(threadId) {
  const rows = await prisma.supportKindWord.findMany({ where: { threadId: String(threadId || '') }, select: SELECT })
  return rows.map(shape)
}

/** Mark a customer's message as kind, with the part worth keeping. Marking again updates the quote. */
export async function markKind({ messageId, quote, actor }) {
  const m = await prisma.supportMessage.findUnique({ where: { id: String(messageId || '') }, select: { id: true, threadId: true, direction: true, fromName: true, sentAt: true, thread: { select: { customerName: true } } } })
  if (!m) throw new UserError('That message is gone.', { status: 404 })
  if (m.direction !== 'in') throw new UserError('Only a customer\'s message can be marked as kind.')
  const q = cleanQuote(quote)
  if (q.length < 3) throw new UserError('Keep the kind part of what they said.')
  const data = { quote: q, customerName: m.fromName || m.thread?.customerName || '', saidAt: m.sentAt, threadId: m.threadId }
  const row = await prisma.supportKindWord.upsert({
    where: { messageId: m.id },
    update: { quote: q },
    create: { messageId: m.id, ...data, markedById: actor?.id || null, markedByName: actorName(actor) },
    select: SELECT,
  })
  return shape(row)
}

/** Take a kind word off the strip: whoever marked it, or an admin. */
export async function unmarkKind({ messageId, actor }) {
  const row = await prisma.supportKindWord.findUnique({ where: { messageId: String(messageId || '') }, select: { id: true, markedById: true } })
  if (!row) return { removed: false }
  if (actor?.role !== 'admin' && row.markedById && row.markedById !== actor?.id) throw new UserError('Only the person who marked it, or an admin, can take it off.', { status: 403 })
  await prisma.supportKindWord.delete({ where: { id: row.id } })
  return { removed: true }
}
