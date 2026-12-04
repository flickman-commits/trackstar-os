/**
 * /api/bulk - bulk partner orders.
 *
 *   GET                         list, newest due first, with progress counts
 *   GET ?id=                    one order with its runners and readiness
 *   GET ?options=1              frame and size choices for the form
 *   POST { action, ... }
 *     create      { partnerName, raceName, raceYear, quantity, frameType, productSize, partnerOrderId?, stripeInvoiceUrl? }
 *     update      { id, ...fields }          any editable field, assigneeId included
 *     paid        { id, paid: bool }
 *     step        { id, key, done }          tick an onboarding step done by hand (runner link sent, logo in, ...)
 *     intake      { id, text, race? }        paste or CSV, for one of the order's races; returns what was added and any problems
 *     remove-runner { id, orderNumber }
 *     update-runner { id, orderNumber, runnerName?, address? }
 *     research    { id, limit? }             research the next batch of unresearched runners
 *     hold-runner { id, orderNumber }        keep a runner's Artelo order from going
 *     send-runner { id, orderNumber }        send it now (after a fix, or a hold)
 *     new-intake-link { id }                 rotate the partner's intake token
 *     delete      { id }                     admins only; refused if paid; removes the runners and the unpaid Shopify draft
 */
import { syncShopifyBulkOrders } from '../../../server/domain/bulk/shopifyBulk.js'
import { paymentStatus, syncDraftStatus, setPaymentStatus, deleteRun, frameOptions } from '../../../server/domain/bulk/billing.js'
import { shopifyAdminUrl } from '../../../server/lib/links.js'
import prisma from '../../_lib/prisma.js'
import { setCors, requireAdmin } from '../../_lib/auth.js'
import { requireAdminRole, seesBulkMoney, recordAudit } from '../../_lib/users.js'
import {
  nextNumber, dueDateFor, verifiedRaceDate, parseRunnerList, addRunners, readiness, researchPending,
  addressComplete, normalizeZip, FRAME_OPTIONS, SIZE_OPTIONS, isAllowedFileUrl, racesOf, isMultiRace,
} from '../../../server/domain/bulk/bulkOrders.js'
import { queueRunnerSend, queueReadyRunners, holdRunner, sendRunnerNow, notReadyReason, notReadyFrom, sendStateOf, BulkSendError } from '../../../server/domain/bulk/send.js'
import { getCanonicalRaceName } from '../../../server/scrapers/index.js'
import { defaultAssigneeFor } from '../../../server/domain/orders/assignment.js'
import { sendPublicError } from '../../../server/lib/publicError.js'
import { withoutBulkMoney } from '../../_lib/money.js'
import { bulkNeedingAttention } from '../../../server/domain/bulk/attention.js'

const RUNNER_SELECT = {
  id: true, orderNumber: true, lineItemIndex: true, raceName: true, raceYear: true, runnerName: true, runnerNameOverride: true, customerEmail: true,
  shippingAddress: true, productionFileUrl: true, researchedAt: true, status: true, dueDate: true,
  bulkSendAfter: true, bulkSentAt: true, bulkSendError: true, arteloOrderData: true,
  runnerResearch: { select: { bibNumber: true, officialTime: true, officialPace: true, researchStatus: true, eventType: true }, take: 1, orderBy: { createdAt: 'desc' } },
  // The runner's newest render, for the Print column.
  renderJobs: { select: { status: true, review: true, version: true }, take: 1, orderBy: { version: 'desc' } },
}

function shapeRunner(r) {
  const rr = r.runnerResearch?.[0] || null
  return {
    id: r.id,
    orderNumber: r.orderNumber,
    lineItemIndex: r.lineItemIndex,
    runnerName: r.runnerNameOverride || r.runnerName,
    raceName: r.raceName,
    raceYear: r.raceYear,
    email: r.customerEmail,
    address: r.shippingAddress || null,
    addressComplete: addressComplete(r.shippingAddress),
    fileUrl: r.productionFileUrl,
    researched: Boolean(r.researchedAt),
    researchStatus: rr?.researchStatus || null,
    bib: rr?.bibNumber || null,
    time: rr?.officialTime || null,
    pace: rr?.officialPace || null,
    eventType: rr?.eventType || null,
    completed: r.status === 'completed',
    send: r.send || null,
    print: r.renderJobs?.[0] ? { status: r.renderJobs[0].status, review: r.renderJobs[0].review, version: r.renderJobs[0].version } : null,
  }
}

async function loadOne(id) {
  const bulk = await prisma.bulkOrder.findUnique({ where: { id } })
  if (!bulk) return null
  // A DNF runner (bulk/dnf.js) is off the list and the count; they are listed apart, to put back.
  const [runners, dnf] = await Promise.all([
    prisma.order.findMany({ where: { bulkOrderId: id, bulkDnfAt: null }, orderBy: { lineItemIndex: 'asc' }, select: RUNNER_SELECT }),
    prisma.order.findMany({ where: { bulkOrderId: id, bulkDnfAt: { not: null } }, orderBy: { bulkDnfAt: 'desc' }, select: { id: true, orderNumber: true, runnerName: true, runnerNameOverride: true, bulkDnfAt: true, bulkDnfBy: true } }),
  ])
  // Which runners have an approved render, in one read. Asking per runner, one after another, was a query for each of an order's 80 runners.
  const needJob = runners.filter(r => !r.productionFileUrl).map(r => r.id)
  const approved = new Set(needJob.length ? (await prisma.renderJob.findMany({ where: { orderId: { in: needJob }, status: 'done', review: 'approved' }, select: { orderId: true }, distinct: ['orderId'] })).map(j => j.orderId) : [])
  for (const r of runners) r.send = sendStateOf(r, notReadyFrom(r, bulk, Boolean(r.productionFileUrl) || approved.has(r.id)))
  const ready = await readiness(bulk, runners)
  return {
    ...bulk,
    paymentStatus: paymentStatus(bulk),
    shopifyOrderUrl: shopifyAdminUrl(bulk.shopifyOrderId),
    runners: runners.map(shapeRunner),
    dnf: dnf.map(r => ({ id: r.id, orderNumber: r.orderNumber, runnerName: r.runnerNameOverride || r.runnerName, at: r.bulkDnfAt, by: r.bulkDnfBy })),
    readiness: ready,
    progress: progressOf(runners),
  }
}

function progressOf(runners) {
  return {
    total: runners.length,
    withAddress: runners.filter(r => addressComplete(r.shippingAddress)).length,
    researched: runners.filter(r => r.researchedAt).length,
    found: runners.filter(r => r.runnerResearch?.[0]?.researchStatus === 'found').length,
    files: runners.filter(r => r.productionFileUrl).length,
    completed: runners.filter(r => r.status === 'completed').length,
    // Sending through the tool (bulk/send.js).
    sent: runners.filter(r => r.status === 'completed' || r.bulkSentAt).length,
    queued: runners.filter(r => !r.bulkSentAt && r.status !== 'completed' && r.bulkSendAfter).length,
    stuck: runners.filter(r => !r.bulkSentAt && r.status !== 'completed' && !r.bulkSendAfter && r.bulkSendError && !/^Held by /.test(r.bulkSendError)).length,
    held: runners.filter(r => !r.bulkSentAt && r.status !== 'completed' && !r.bulkSendAfter && /^Held by /.test(r.bulkSendError || '')).length,
  }
}

/** Steps of a charity's onboarding that only a person knows are done (src/components/bulk/CharitySteps.tsx). */
const STEP_KEYS = ['runnerLinkSent', 'logoReceived', 'beigeOk', 'designApproved']
const EDITABLE = ['partnerName', 'raceName', 'raceYear', 'quantity', 'frameType', 'productSize', 'stripeInvoiceUrl', 'productionFileUrl', 'previewImageUrl', 'raceDate', 'dueDate', 'status', 'intakeNote', 'notes', 'partnerOrderId', 'assigneeId']

let lastBulkSync = 0

function isHttpsUrl(v) {
  try { return new URL(v).protocol === 'https:' } catch { return false }
}

export default async function handler(req, res) {
  if (setCors(req, res, { methods: 'GET, POST, OPTIONS' })) return
  const actor = (await requireAdmin(req, res))
  if (!actor) return

  // The discount and the invoice links show what the partner paid: admins and whoever invoices bulk orders.
  const money = await seesBulkMoney(actor)
  const noMoney = b => (money ? b : withoutBulkMoney(b))
  try {
    if (req.method === 'GET') {
      if (req.query?.options) return res.status(200).json({ frames: (await frameOptions()).map(f => f.value), sizes: SIZE_OPTIONS })
      // The Standard view's "Bulk orders" panel: runs near or past race day.
      if (req.query?.attention) return res.status(200).json({ runs: await bulkNeedingAttention() })
      if (req.query?.id) {
        // The invoice's state, read back from Shopify each time the order is opened.
        await syncDraftStatus(String(req.query.id))
        const one = await loadOne(String(req.query.id))
        if (!one) return res.status(404).json({ error: 'Bulk order not found' })
        return res.status(200).json({ bulkOrder: noMoney(one) })
      }
      // Pick up bulk runs paid in Shopify since the last import, at most once a
      // minute per instance; a Shopify hiccup never blocks the list.
      if (Date.now() - lastBulkSync > 60_000) {
        lastBulkSync = Date.now()
        await syncShopifyBulkOrders().catch(err => console.warn('[API /bulk] Shopify bulk sync failed:', err.message))
      }
      // One round trip for the list and one for every runner, then group in
      // memory. A query per order is what exhausts the pool on a busy morning.
      const list = await prisma.bulkOrder.findMany({ orderBy: [{ dueDate: 'asc' }, { createdAt: 'desc' }], })
      const all = list.length
        ? await prisma.order.findMany({ where: { bulkOrderId: { in: list.map(b => b.id) }, bulkDnfAt: null }, select: { bulkOrderId: true, shippingAddress: true, researchedAt: true, productionFileUrl: true, status: true, runnerResearch: { select: { researchStatus: true }, take: 1, orderBy: { createdAt: 'desc' } } } })
        : []
      const byBulk = new Map()
      for (const r of all) { if (!byBulk.has(r.bulkOrderId)) byBulk.set(r.bulkOrderId, []); byBulk.get(r.bulkOrderId).push(r) }
      return res.status(200).json({ bulkOrders: list.map(b => ({ ...noMoney(b), paymentStatus: paymentStatus(b), shopifyOrderUrl: shopifyAdminUrl(b.shopifyOrderId), progress: progressOf(byBulk.get(b.id) || []) })) })
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {})
    const action = String(body.action || '')

    if (action === 'create') {
      const partnerName = String(body.partnerName || '').trim()
      const raceName = String(body.raceName || '').trim()
      const raceYear = Number(body.raceYear)
      if (!partnerName || !raceName || !Number.isFinite(raceYear)) return res.status(400).json({ error: 'partnerName, raceName and raceYear are required' })
      const frameType = FRAME_OPTIONS.includes(body.frameType) ? body.frameType : 'Natural Premium Oak'
      const productSize = SIZE_OPTIONS.includes(body.productSize) ? body.productSize : (frameType === 'Unframed' ? '8x10' : '12x18')
      const last = await prisma.bulkOrder.findFirst({ orderBy: { createdAt: 'desc' }, select: { number: true } })
      const canonical = getCanonicalRaceName(raceName) || raceName
      const raceDate = verifiedRaceDate(canonical, raceYear)
      const bulk = await prisma.bulkOrder.create({
        data: {
          number: nextNumber(last?.number),
          partnerName, raceName: canonical, raceYear,
          quantity: Math.max(0, parseInt(body.quantity, 10) || 0),
          frameType, productSize,
          stripeInvoiceUrl: body.stripeInvoiceUrl ? String(body.stripeInvoiceUrl) : null,
          partnerOrderId: body.partnerOrderId ? String(body.partnerOrderId) : null,
          raceDate, dueDate: dueDateFor(raceDate),
          assigneeId: await defaultAssigneeFor('bulk'),
        },
      })
      return res.status(200).json({ bulkOrder: noMoney(await loadOne(bulk.id)) })
    }

    if (!body.id) return res.status(400).json({ error: 'id is required' })
    const bulk = await prisma.bulkOrder.findUnique({ where: { id: String(body.id) } })
    if (!bulk) return res.status(404).json({ error: 'Bulk order not found' })
    const audit = (summary, detail = {}) => recordAudit({ action: `bulk.${action}`, summary, detail: { bulkOrderId: bulk.id, ...detail }, actor })

    if (action === 'update') {
      const data = {}
      // Its races and counts live in `races` once there are several: those change in the order form (billing update).
      const multi = isMultiRace(bulk)
      for (const k of EDITABLE) {
        if (!(k in body)) continue
        if (multi && ['raceName', 'raceYear', 'quantity', 'raceDate'].includes(k)) continue
        let v = body[k]
        if (k === 'raceYear' || k === 'quantity') v = v === null || v === '' ? null : Number(v)
        if (k === 'raceDate' || k === 'dueDate') v = v ? new Date(v) : null
        if (k === 'frameType' && !FRAME_OPTIONS.includes(v)) continue
        if (k === 'productSize' && !SIZE_OPTIONS.includes(v)) continue
        if (k === 'status' && !['collecting', 'fulfillment', 'submitted'].includes(v)) continue
        if (typeof v === 'string') v = v.trim() || null
        if (k === 'productionFileUrl' && v && !isAllowedFileUrl(v)) return res.status(400).json({ error: 'Use a Google Drive link or upload the file here.' })
        if ((k === 'previewImageUrl' || k === 'stripeInvoiceUrl') && v && !isHttpsUrl(v)) return res.status(400).json({ error: 'Links must start with https://' })
        if (k === 'partnerName' && !v) continue
        if (k === 'raceName' && v) v = getCanonicalRaceName(v) || v
        if (k === 'assigneeId' && v) {
          const u = await prisma.user.findUnique({ where: { id: v }, select: { isActive: true } })
          if (!u?.isActive) return res.status(400).json({ error: 'That teammate is not active' })
        }
        data[k] = v
      }
      // A race date set by hand resets the due date unless one was also given.
      if ('raceDate' in data && !('dueDate' in data)) data.dueDate = dueDateFor(data.raceDate)
      // One race, kept in step with `races` when it is there.
      if (Array.isArray(bulk.races) && !multi && ('raceName' in data || 'raceYear' in data || 'quantity' in data)) {
        const [l] = racesOf(bulk)
        data.races = [{ ...l, raceName: data.raceName ?? l.raceName, raceYear: data.raceYear ?? l.raceYear, quantity: data.quantity ?? l.quantity }]
      }
      const updated = await prisma.bulkOrder.update({ where: { id: bulk.id }, data })
      // Runners follow the order's race, year, product and due date.
      const follow = {}
      if (data.raceName) follow.raceName = data.raceName
      if (data.raceYear) follow.raceYear = data.raceYear
      if (data.frameType) follow.frameType = data.frameType
      if (data.productSize) follow.productSize = data.productSize
      // Spread over several races, each runner's date follows their race, not the order's.
      if ('dueDate' in data && !multi) follow.dueDate = data.dueDate
      if (Object.keys(follow).length) await prisma.order.updateMany({ where: { bulkOrderId: bulk.id }, data: follow })
      await audit(`Edited bulk order ${bulk.number} (${Object.keys(data).join(', ') || 'nothing'})`, { fields: Object.keys(data) })
      return res.status(200).json({ bulkOrder: noMoney(await loadOne(updated.id)) })
    }

    // An onboarding step ticked (or unticked) by hand on the order page's checklist.
    if (action === 'step') {
      const key = String(body.key || '')
      if (!STEP_KEYS.includes(key)) return res.status(400).json({ error: 'Unknown step' })
      const steps = { ...(bulk.steps && typeof bulk.steps === 'object' ? bulk.steps : {}) }
      if (body.done) steps[key] = new Date().toISOString()
      else delete steps[key]
      await prisma.bulkOrder.update({ where: { id: bulk.id }, data: { steps } })
      await audit(`${body.done ? 'Ticked' : 'Unticked'} "${key}" on bulk order ${bulk.number}`, { key })
      return res.status(200).json({ bulkOrder: noMoney(await loadOne(bulk.id)) })
    }

    // Invoice not sent / sent / paid. Shopify moves it on its own (syncDraftStatus, the import); this is the hand override.
    if (action === 'payment') {
      if (!(await requireAdminRole(req, res, actor))) return
      await setPaymentStatus(bulk.id, String(body.status || ''))
      await audit(`Set bulk order ${bulk.number} payment to ${body.status}`)
      return res.status(200).json({ bulkOrder: noMoney(await loadOne(bulk.id)) })
    }

    if (action === 'paid') {
      // Paid is what lets research and fulfillment start, so it is an admin's call.
      if (!(await requireAdminRole(req, res, actor))) return
      await prisma.bulkOrder.update({ where: { id: bulk.id }, data: { paidAt: body.paid ? new Date() : null } })
      await audit(`Marked bulk order ${bulk.number} ${body.paid ? 'paid' : 'unpaid'}`)
      // Paid is what lets prints go: everyone already ready is queued.
      if (body.paid) await queueReadyRunners(bulk.id)
      return res.status(200).json({ bulkOrder: noMoney(await loadOne(bulk.id)) })
    }

    if (action === 'intake') {
      const { rows, problems } = parseRunnerList(body.text)
      const created = await addRunners(bulk, rows, body.race?.raceName ? { raceName: String(body.race.raceName), raceYear: Number(body.race.raceYear) } : null)
      if (created.length) await audit(`Added ${created.length} runner${created.length === 1 ? '' : 's'} to bulk order ${bulk.number}`)
      if (created.length && bulk.status === 'collecting' && rows.every(r => addressComplete(r.address))) {
        // Leave status alone; "collecting" ends when the person says so.
      }
      return res.status(200).json({ added: created.length, skipped: rows.length - created.length, problems, bulkOrder: noMoney(await loadOne(bulk.id)) })
    }

    if (action === 'update-runner') {
      const runner = await prisma.order.findFirst({ where: { bulkOrderId: bulk.id, orderNumber: String(body.orderNumber || '') } })
      if (!runner) return res.status(404).json({ error: 'Runner not found' })
      const data = {}
      if (body.runnerName && String(body.runnerName).trim()) data.runnerName = String(body.runnerName).trim()
      if (body.address && typeof body.address === 'object') {
        const a = body.address
        data.shippingAddress = normalizeZip({ line1: String(a.line1 || '').trim(), line2: String(a.line2 || '').trim(), city: String(a.city || '').trim(), state: String(a.state || '').trim(), zip: String(a.zip || '').trim(), country: String(a.country || 'United States').trim() })
      }
      if ('fileUrl' in body) {
        if (body.fileUrl && !isAllowedFileUrl(String(body.fileUrl))) return res.status(400).json({ error: 'Use a Google Drive link or upload the file here.' })
        data.productionFileUrl = body.fileUrl ? String(body.fileUrl) : null
      }
      await prisma.order.update({ where: { id: runner.id }, data })
      await audit(`Edited runner ${runner.orderNumber} on bulk order ${bulk.number}`, { orderNumber: runner.orderNumber, fields: Object.keys(data) })
      // A fixed address or a file may be what they were waiting on.
      if (data.shippingAddress || data.productionFileUrl) await queueRunnerSend(runner.id, { force: Boolean(runner.bulkSendError) && !/^Held by /.test(runner.bulkSendError || '') })
      return res.status(200).json({ bulkOrder: noMoney(await loadOne(bulk.id)) })
    }

    if (action === 'remove-runner') {
      const runner = await prisma.order.findFirst({ where: { bulkOrderId: bulk.id, orderNumber: String(body.orderNumber || '') } })
      if (!runner) return res.status(404).json({ error: 'Runner not found' })
      await prisma.$transaction([
        prisma.runnerResearch.deleteMany({ where: { orderId: runner.id } }),
        prisma.order.delete({ where: { id: runner.id } }),
      ])
      await audit(`Removed runner ${runner.runnerName || runner.orderNumber} from bulk order ${bulk.number}`, { orderNumber: runner.orderNumber, runnerName: runner.runnerName })
      return res.status(200).json({ bulkOrder: noMoney(await loadOne(bulk.id)) })
    }

    if (action === 'research') {
      if (!bulk.paidAt) return res.status(400).json({ error: 'Mark the invoice paid before researching. Nothing ships until it is.' })
      // Small batches: each runner is a live scrape, and the request has to
      // finish well inside the function's time limit.
      const out = await researchPending(bulk, { limit: Math.min(5, Math.max(1, parseInt(body.limit, 10) || 3)) })
      if (bulk.status === 'collecting') await prisma.bulkOrder.update({ where: { id: bulk.id }, data: { status: 'fulfillment' } })
      return res.status(200).json({ ...out, bulkOrder: noMoney(await loadOne(bulk.id)) })
    }

    if (action === 'hold-runner' || action === 'send-runner') {
      const runner = await prisma.order.findFirst({ where: { bulkOrderId: bulk.id, orderNumber: String(body.orderNumber || '') }, select: { id: true, orderNumber: true } })
      if (!runner) return res.status(404).json({ error: 'Runner not found' })
      if (action === 'hold-runner') { await holdRunner(runner.id, actor); await audit(`Held bulk runner ${runner.orderNumber}`) }
      else await sendRunnerNow(runner.id, actor)
      return res.status(200).json({ bulkOrder: noMoney(await loadOne(bulk.id)) })
    }

    if (action === 'new-intake-link') {
      // Kills the link the partner already has, so it is an admin's call.
      if (!(await requireAdminRole(req, res, actor))) return
      const { randomUUID } = await import('crypto')
      await prisma.bulkOrder.update({ where: { id: bulk.id }, data: { intakeToken: randomUUID() } })
      await audit(`Replaced the partner intake link for bulk order ${bulk.number}`)
      return res.status(200).json({ bulkOrder: noMoney(await loadOne(bulk.id)) })
    }

    if (action === 'delete') {
      const admin = await requireAdminRole(req, res, actor)
      if (!admin) return
      const out = await deleteRun(bulk.id)
      await recordAudit({ action: 'bulk.delete', summary: `Deleted bulk order ${out.number} (${out.partnerName}, ${out.runners} runners)${out.draftDeleted ? ` and Shopify draft ${out.draftDeleted}` : ''}`, detail: { bulkOrderId: bulk.id, ...out }, actor: admin })
      return res.status(200).json({ success: true, ...out })
    }

    return res.status(400).json({ error: 'Unknown action' })
  } catch (error) {
    if (error instanceof BulkSendError) return res.status(error.status).json({ error: error.message })
    console.error('[API /bulk]', error)
    return sendPublicError(res, error)
  }
}
