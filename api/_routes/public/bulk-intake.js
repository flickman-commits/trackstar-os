/**
 * /api/public/bulk-intake - the partner's side of a bulk order.
 *
 *   GET  ?token=            who this is for, its races, how many are in so far for each
 *   POST { token, race?: { raceName, raceYear }, runners: [{ firstName, lastName, email?, address:{...} }] }
 *        `race` says which of the order's races these runners ran; needed when it has more than one
 *   POST { token, action: 'remove', id }                         partner link only
 *   POST { token, action: 'edit', id, firstName?, lastName?, address? }  partner link only
 *
 * A partner manages their own list (remove someone, fix a name or an
 * address) until that runner's print is in production: their order exists at
 * Artelo (inProduction). After that it is ours to sort out, by email.
 *
 * The link is the credential. It says nothing about who has already been
 * entered beyond a count, and it never returns an error message from
 * underneath; a partner sees "something went wrong", the log sees why.
 */
import prisma from '../../_lib/prisma.js'
import { setCors } from '../../_lib/auth.js'
import { recordAudit } from '../../_lib/users.js'
import { checkRateLimitDurable } from '../../../server/lib/publicRateLimit.js'
import { addRunners, addressComplete, orgShipTo, normalizeZip, usZipProblem, inProduction, racesOf, isMultiRace, onLine, withRaceDates } from '../../../server/domain/bulk/bulkOrders.js'

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for']
  return (Array.isArray(fwd) ? fwd[0] : String(fwd || '').split(',')[0]).trim() || req.socket?.remoteAddress || 'unknown'
}

const MAX_PER_SUBMIT = 500

/** A charity's list opens once its invoice is paid: the prints are theirs to hand out from then. */
const waitingOnPayment = bulk => bulk.partnerType === 'charity' && !bulk.paidAt
/** Runner names are due this long before race day. */
const NAMES_DUE_DAYS = 14

const LOCK_SELECT = { id: true, orderNumber: true, raceName: true, raceYear: true, runnerName: true, status: true, bulkSentAt: true, arteloOrderData: true, shippingAddress: true, customerEmail: true }

function cleanAddress(a = {}) {
  return normalizeZip({
    line1: String(a.line1 || '').trim().slice(0, 150),
    line2: String(a.line2 || '').trim().slice(0, 150),
    city: String(a.city || '').trim().slice(0, 80),
    state: String(a.state || '').trim().slice(0, 80),
    zip: String(a.zip || '').trim().slice(0, 20),
    country: String(a.country || 'United States').trim().slice(0, 60),
  })
}

export default async function handler(req, res) {
  if (setCors(req, res, { methods: 'GET, POST, OPTIONS', allowPublic: true })) return

  const limit = await checkRateLimitDurable(clientIp(req), { bucket: 'bulk_intake', max: 60 })
  if (!limit.allowed) {
    res.setHeader('Retry-After', Math.ceil(limit.retryAfterMs / 1000))
    return res.status(429).json({ error: 'rate_limited' })
  }

  try {
    const body = req.method === 'POST' ? (typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {})) : {}
    const token = String((req.method === 'GET' ? req.query?.token : body.token) || '')
    if (!token || token.length > 80) return res.status(404).json({ error: 'not_found' })
    // Two links: the partner's (whole list) and the runner's (one person,
    // their own address). The runner link never reveals the count.
    const kind = String((req.method === 'GET' ? req.query?.kind : body.kind) || 'partner') === 'runner' ? 'runner' : 'partner'
    const bulk = await prisma.bulkOrder.findUnique({ where: kind === 'runner' ? { runnerToken: token } : { intakeToken: token } })
    if (!bulk || bulk.status === 'submitted') return res.status(404).json({ error: 'not_found' })

    if (req.method === 'GET') {
      const count = kind === 'runner' ? null : await prisma.order.count({ where: { bulkOrderId: bulk.id } })
      // The partner sees who is on the list, names only; nobody's address
      // is echoed back over a link.
      const received = kind === 'runner' ? null : (await prisma.order.findMany({ where: { bulkOrderId: bulk.id }, orderBy: { lineItemIndex: 'asc' }, select: { orderNumber: true, runnerName: true, raceName: true, raceYear: true, bulkDnfAt: true, shippingAddress: true, createdAt: true, status: true, bulkSentAt: true, arteloOrderData: true } }))
        .map(r => ({ id: r.orderNumber, name: r.runnerName, raceName: r.raceName, raceYear: r.raceYear, city: r.shippingAddress?.city || null, at: r.createdAt, locked: inProduction(r) }))
      let previewImageUrl = null
      if (kind === 'partner') {
        previewImageUrl = bulk.previewImageUrl || null
        if (!previewImageUrl && bulk.partnerOrderId) {
          const proof = await prisma.proof.findFirst({ where: { orderId: bulk.partnerOrderId, status: 'approved' }, select: { thumbnailUrl: true, imageUrl: true } })
          previewImageUrl = proof?.imageUrl || proof?.thumbnailUrl || null
        }
      }
      // Its races, with how many prints each has and how many runners are in.
      // The runner link gets the names only, to choose from.
      const multi = isMultiRace(bulk)
      const all = racesOf(bulk)
      const onRace = kind === 'runner' ? [] : await prisma.order.findMany({ where: { bulkOrderId: bulk.id, bulkDnfAt: null }, select: { raceName: true, raceYear: true } })
      const races = (await withRaceDates(all.filter(l => l.raceName))).map(l => kind === 'runner'
        ? { raceName: l.raceName, raceYear: l.raceYear }
        : {
            raceName: l.raceName, raceYear: l.raceYear, quantity: l.quantity,
            entered: multi ? onRace.filter(r => onLine(l, r)).length : onRace.length,
            raceDate: l.raceDate ? new Date(l.raceDate).toISOString() : null,
            namesDue: l.raceDate ? new Date(new Date(l.raceDate).getTime() - NAMES_DUE_DAYS * 864e5).toISOString() : null,
          })
      return res.status(200).json({
        waitingOnPayment: waitingOnPayment(bulk),
        races,
        undecided: kind === 'runner' ? null : all.filter(l => !l.raceName).reduce((n, l) => n + l.quantity, 0),
        received,
        previewImageUrl,
        partnerName: bulk.partnerName,
        raceName: bulk.raceName,
        raceYear: bulk.raceYear,
        quantity: kind === 'runner' ? null : bulk.quantity,
        entered: count,
        note: bulk.intakeNote || null,
        product: `${bulk.productSize} ${bulk.frameType === 'Unframed' ? 'unframed' : `framed in ${bulk.frameType.toLowerCase()}`}`,
        event: bulk.eventType || null,
        // Every print ships to the organization: the list is names only.
        namesOnly: Boolean(await orgShipTo(bulk)),
        runnerLink: kind === 'partner' ? `/runner/${bulk.runnerToken}` : null,
      })
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' })
    if (waitingOnPayment(bulk)) return res.status(409).json({ error: 'not_paid' })

    // The partner can take someone off their own list. Partner link only,
    // and only a runner that belongs to this order and has no print yet.
    if (body.action === 'remove') {
      if (kind !== 'partner') return res.status(404).json({ error: 'not_found' })
      const runner = await prisma.order.findFirst({ where: { bulkOrderId: bulk.id, orderNumber: String(body.id || '') }, select: LOCK_SELECT })
      if (!runner) return res.status(404).json({ error: 'not_found' })
      if (inProduction(runner)) return res.status(409).json({ error: 'in_production' })
      await prisma.runnerResearch.deleteMany({ where: { orderId: runner.id } })
      await prisma.order.delete({ where: { id: runner.id } })
      await recordAudit({ action: 'bulk.intake_remove', summary: `${bulk.partnerName} removed a runner from ${bulk.number} through the partner intake link`, detail: { bulkOrderId: bulk.id, orderNumber: String(body.id) }, actor: { isSystem: true, email: 'partner intake link' } })
      const count = await prisma.order.count({ where: { bulkOrderId: bulk.id } })
      return res.status(200).json({ removed: true, entered: count })
    }

    // The partner fixes a runner: a name typo or a new address. A new name
    // is a different print (research and design start over), so the runner
    // is replaced; an address is changed in place. Blank address = keep it.
    if (body.action === 'edit') {
      if (kind !== 'partner') return res.status(404).json({ error: 'not_found' })
      const runner = await prisma.order.findFirst({ where: { bulkOrderId: bulk.id, orderNumber: String(body.id || '') }, select: LOCK_SELECT })
      if (!runner) return res.status(404).json({ error: 'not_found' })
      if (inProduction(runner)) return res.status(409).json({ error: 'in_production' })
      const namesOnly = Boolean(await orgShipTo(bulk))
      const first = String(body.firstName || '').trim().slice(0, 60)
      const last = String(body.lastName || '').trim().slice(0, 60)
      if (!first || !last) return res.status(400).json({ error: 'name' })
      const typed = cleanAddress(body.address || {})
      const anyAddress = Boolean(typed.line1 || typed.city || typed.zip)
      let address = runner.shippingAddress
      if (!namesOnly && anyAddress) {
        if (!addressComplete(typed)) return res.status(400).json({ error: 'address' })
        if (usZipProblem(typed)) return res.status(400).json({ error: 'zip' })
        address = typed
      }
      const name = `${first} ${last}`
      const renamed = name.toLowerCase() !== String(runner.runnerName || '').trim().toLowerCase()
      let id = runner.orderNumber
      if (renamed) {
        const taken = await prisma.order.findFirst({ where: { bulkOrderId: bulk.id, runnerName: { equals: name, mode: 'insensitive' }, NOT: { id: runner.id } }, select: { id: true } })
        if (taken) return res.status(409).json({ error: 'duplicate' })
        await prisma.$transaction([
          prisma.runnerResearch.deleteMany({ where: { orderId: runner.id } }),
          prisma.order.delete({ where: { id: runner.id } }),
        ])
        const [created] = await addRunners(bulk, [{ runnerName: name, email: runner.customerEmail || null, address: address || {} }], { raceName: runner.raceName, raceYear: runner.raceYear })
        id = created?.orderNumber || null
      } else if (address !== runner.shippingAddress) {
        await prisma.order.update({ where: { id: runner.id }, data: { shippingAddress: address } })
      }
      await recordAudit({ action: 'bulk.intake_edit', summary: `${bulk.partnerName} ${renamed ? 'changed a runner\'s name' : 'changed a runner\'s address'} on ${bulk.number} through the partner intake link`, detail: { bulkOrderId: bulk.id, orderNumber: runner.orderNumber, newOrderNumber: id, renamed, addressChanged: address !== runner.shippingAddress }, actor: { isSystem: true, email: 'partner intake link' } })
      return res.status(200).json({ edited: true, id, name, city: address?.city || null })
    }

    const list = Array.isArray(body.runners) ? body.runners.slice(0, kind === 'runner' ? 1 : MAX_PER_SUBMIT) : []
    const namesOnly = Boolean(await orgShipTo(bulk))
    const rows = []
    const rejected = []
    for (const r of list) {
      const first = String(r?.firstName || '').trim().slice(0, 60)
      const last = String(r?.lastName || '').trim().slice(0, 60)
      const a = r?.address || {}
      const address = {
        line1: String(a.line1 || '').trim().slice(0, 150),
        line2: String(a.line2 || '').trim().slice(0, 150),
        city: String(a.city || '').trim().slice(0, 80),
        state: String(a.state || '').trim().slice(0, 80),
        zip: String(a.zip || '').trim().slice(0, 20),
        country: String(a.country || 'United States').trim().slice(0, 60),
      }
      const email = String(r?.email || '').trim().slice(0, 120) || null
      if (!first || !last) { rejected.push({ row: rows.length + rejected.length + 1, reason: 'name' }); continue }
      if (!namesOnly && !addressComplete(address)) { rejected.push({ row: rows.length + rejected.length + 1, reason: 'address', name: `${first} ${last}` }); continue }
      rows.push({ runnerName: `${first} ${last}`, email, address })
    }
    // The runner link is shared widely: once the order is invoiced it takes no
    // more runners than were paid for. The partner link can still add more.
    if (kind === 'runner' && bulk.quantity > 0 && rows.length) {
      const entered = await prisma.order.count({ where: { bulkOrderId: bulk.id } })
      if (entered >= bulk.quantity) return res.status(409).json({ error: 'full' })
    }
    // Which race they ran. An order with one race needs no answer; one spread
    // over several takes no more runners for a race than it has prints there.
    const multi = isMultiRace(bulk)
    let race = null
    if (multi) {
      const line = racesOf(bulk).find(l => l.raceName && l.raceName === String(body.race?.raceName || '') && l.raceYear === Number(body.race?.raceYear))
      if (!line) return res.status(400).json({ error: 'race' })
      const entered = await prisma.order.count({ where: { bulkOrderId: bulk.id, bulkDnfAt: null, raceName: line.raceName, raceYear: line.raceYear } })
      if (entered + rows.length > line.quantity) return res.status(409).json({ error: 'race_full', room: Math.max(0, line.quantity - entered) })
      race = { raceName: line.raceName, raceYear: line.raceYear }
    }
    const created = await addRunners(bulk, rows, race)
    // Who entered what is otherwise invisible: a partner's whole list arrives in one request.
    if (created.length) {
      const via = kind === 'runner' ? 'runner self-serve link' : 'partner intake link'
      await recordAudit({ action: 'bulk.intake', summary: `${kind === 'runner' ? 'A runner' : bulk.partnerName} added ${created.length} runner${created.length === 1 ? '' : 's'} to ${bulk.number} through the ${via}`, detail: { bulkOrderId: bulk.id, added: created.length, duplicates: rows.length - created.length, rejected: rejected.length }, actor: { isSystem: true, email: via } })
    }
    const count = kind === 'runner' ? null : await prisma.order.count({ where: { bulkOrderId: bulk.id } })
    return res.status(200).json({ added: created.length, duplicates: rows.length - created.length, rejected, entered: count })
  } catch (error) {
    console.error('[API /public/bulk-intake]', error)
    return res.status(500).json({ error: 'server_error' })
  }
}
