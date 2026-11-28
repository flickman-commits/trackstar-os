/**
 * Everything pipelineFor (./pipeline.js) needs to know about the world, and
 * the pipeline for a set of standard orders by id. The orders list
 * (api/_routes/orders/index.js) loads the context once per request; the MCP tools
 * use pipelinesFor for a page of orders or the whole open backlog.
 */
import prisma from '../../db.js'
import { pipelineFor } from './pipeline.js'
import { waitingOnCustomers, bouncedCustomers } from '../support/compose.js'
import { unpaidPhotoRows, paidPhotoMissing } from './photoPayment.js'
import { photosOnOrders } from './photosOnOrder.js'
import { noTimeGaps, onlineWorkers } from '../render/templates.js'
import { getCanonicalRaceName, hasScraperForRace } from '../../scrapers/index.js'
import { ensureOverridesLoaded } from '../../scrapers/scraperOverrides.js'
import { pickResearch } from '../research/pickResearch.js'
import { raceForEvent } from '../races/eventRaces.js'

/** Race rows, checked production files, NO TIME gaps, and whether a render worker is on. */
export async function loadPipelineContext() {
  const [raceRows, okTemplates, gaps, workers] = await Promise.all([
    prisma.race.findMany(),
    prisma.printTemplate.findMany({ where: { enabled: true, lastCheckOk: true }, select: { key: true } }),
    noTimeGaps(),
    onlineWorkers(),
  ])
  const raceByKey = new Map(raceRows.map(r => [`${r.raceName}|${r.year}`, r]))
  const raceFor = (name, year) => {
    if (!name || !year) return null
    return raceByKey.get(`${name}|${year}`) || raceByKey.get(`${getCanonicalRaceName(name) || name}|${year}`) || null
  }
  // The row an order prints its date and weather from: its distance's own row
  // when that distance runs on another day (races/eventRaces.js).
  const raceForOrder = (o, research) => raceForEvent(
    research?.race || raceFor(o.raceNameOverride ?? o.raceName, o.yearOverride ?? o.raceYear),
    research?.eventType,
    (name, year) => raceByKey.get(`${name}|${year}`) || null,
  )
  return { raceFor, raceForOrder, templateKeys: new Set(okTemplates.map(t => t.key)), gaps, workerOnline: workers.length > 0 }
}

/**
 * The pipeline ({ stage, reason, kind?, fix? }) of each standard order in
 * `ids`, computed the way the orders list computes it. Other types are left out.
 * @returns {Promise<Map<string, object>>}
 */
export async function pipelinesFor(ids) {
  const out = new Map()
  if (!ids.length) return out
  await ensureOverridesLoaded()
  const [ctx, orders] = await Promise.all([
    loadPipelineContext(),
    prisma.order.findMany({
      where: { id: { in: ids }, trackstarOrderType: 'standard' },
      include: {
        runnerResearch: { include: { race: true }, orderBy: { createdAt: 'desc' } },
        renderJobs: { orderBy: { version: 'desc' }, take: 1, select: { status: true, review: true, error: true, reviewNote: true, sendAfter: true, sendHeldAt: true, sendHeldBy: true, sendError: true, arteloSentAt: true } },
      },
      omit: { shopifyOrderData: true, etsyOrderData: true, arteloOrderData: true },
    }),
  ])

  // A photo attached by hand is unpaid until Shopify carries a paid add-on for it.
  // Only the orders with such a photo need their siblings and the Shopify payment.
  const parents = [...new Set(orders.filter(o => o.photoAddedManually).map(o => o.parentOrderNumber))]
  const unpaid = new Set()
  if (parents.length) {
    const siblings = await prisma.order.findMany({
      where: { parentOrderNumber: { in: parents } },
      select: { id: true, parentOrderNumber: true, photoPath: true, photoAddedManually: true, photoFree: true, lineItemIndex: true, trackstarOrderType: true },
      orderBy: { lineItemIndex: 'asc' },
    })
    const pay = await prisma.$queryRaw`SELECT DISTINCT ON ("parentOrderNumber") "parentOrderNumber" AS p, "shopifyOrderData"::jsonb->'financial_status' AS fs, "shopifyOrderData"::jsonb->'line_items' AS li FROM "Order" WHERE "parentOrderNumber" = ANY(${parents}) ORDER BY "parentOrderNumber", "lineItemIndex" ASC`
    const payment = new Map(pay.map(r => [r.p, { financial_status: r.fs, line_items: r.li }]))
    for (const p of parents) {
      const rows = siblings.filter(s => s.parentOrderNumber === p && (s.photoAddedManually || s.photoPath))
      for (const id of unpaidPhotoRows(rows, payment.get(p) || null)) unpaid.add(id)
    }
  }

  // Paid for a photo and none came with the order (9643). Only Shopify rows with no photo can be short one.
  const noPhoto = orders.filter(o => o.source === 'shopify' && !o.photoPath && !o.photoLater && o.status !== 'completed').map(o => o.id)
  const missing = new Set()
  if (noPhoto.length) {
    const pay = await prisma.$queryRaw`SELECT id, "shopifyOrderData"::jsonb->'financial_status' AS fs, "shopifyOrderData"::jsonb->'line_items' AS li FROM "Order" WHERE id = ANY(${noPhoto})`
    const short = pay.map(r => ({ o: orders.find(x => x.id === r.id), data: { financial_status: r.fs, line_items: r.li } })).filter(x => paidPhotoMissing({ ...x.o, shopifyOrderData: x.data }))
    const photos = await photosOnOrders(short.map(x => x.o.parentOrderNumber))
    for (const x of short) if (paidPhotoMissing({ ...x.o, shopifyOrderData: x.data }, photos.get(x.o.parentOrderNumber) || 0)) missing.add(x.o.id)
  }

  // Support conversations waiting on these customers' replies.
  const openEmails = orders.filter(o => o.status !== 'completed').map(o => o.customerEmail)
  const waiting = await waitingOnCustomers(openEmails).catch(() => new Map())
  const bounced = await bouncedCustomers(openEmails).catch(() => new Map())

  for (const o of orders) {
    // Only research for the order's own race and year (pickResearch.js), as the render does.
    const research = pickResearch(o.runnerResearch, o.raceNameOverride ?? o.raceName, o.yearOverride ?? o.raceYear, getCanonicalRaceName)
    const race = ctx.raceForOrder(o, research)
    out.set(o.id, pipelineFor({
      order: o, research, race, render: o.renderJobs?.[0] || null,
      hasScraper: hasScraperForRace(o.raceNameOverride ?? o.raceName),
      templates: ctx.templateKeys, noTimeGaps: ctx.gaps, photoUnpaid: unpaid.has(o.id), photoMissing: missing.has(o.id), workerOnline: ctx.workerOnline,
      waitingOnCustomer: o.status !== 'completed' ? waiting.get(String(o.customerEmail || '').trim().toLowerCase()) || null : null,
      emailBounced: o.status !== 'completed' ? bounced.get(String(o.customerEmail || '').trim().toLowerCase()) || null : null,
    }))
  }
  return out
}
