/**
 * Render jobs: the queue between TrackstarOS and the render workers.
 *
 * The tool creates a job; a worker claims it, renders, uploads and completes
 * it; a person reviews the result. Workers check in every 30 seconds with the
 * races they have templates for, which is how the tool knows which orders can
 * offer "Create Design" at all.
 */
import prisma from '../../db.js'
import { paidPhotoMissing } from '../orders/photoPayment.js'
import { photosOnOrders } from '../orders/photosOnOrder.js'
import { buildSpec, SPEC_SELECT, SIZES, TRI_TEMPLATE, wrongEventFile } from './spec.js'
import { isTriathlon } from '../orders/triathlon.js'
import { availableTemplateKeys, noTimeGaps, onlineWorkers as onlineWorkersList } from './templates.js'
import { getCanonicalRaceName, separateDayEvents } from '../../scrapers/index.js'
import { ensureEventRaceRows } from '../races/eventRaces.js'
import { computeRaceWeather, weatherSetEarly, weatherWindowClosed } from '../races/verification.js'
import { storage as sharedStorage, storedSince } from '../../lib/storage.js'
import { isConnectionOn } from '../../lib/connections.js'
import { printedDiffers } from './printed.js'
import { isStoredPhotoPath } from '../../lib/photoPath.js'

export const BUCKET = 'production-files'
const ONLINE_MS = 90_000
const STALE_CLAIM_MS = 10 * 60_000

function storage() {
  return sharedStorage()
}

/** Workers seen in the last minute and a half. */
export async function onlineWorkers() { return onlineWorkersList() }

/** Template keys a render can be queued for (enabled, check passed, a known worker has the file). */
export async function availableTemplates() { return availableTemplateKeys() }

export async function heartbeat({ workerId, name, templates, files }) {
  const id = String(workerId || '').slice(0, 80)
  if (!id) throw new Error('workerId is required')
  const list = (Array.isArray(templates) ? templates : []).map(String).slice(0, 500)
  const fileMap = files && typeof files === 'object' ? files : undefined
  return prisma.renderWorker.upsert({
    where: { id },
    update: { name: String(name || id).slice(0, 80), templates: list, ...(fileMap ? { files: fileMap } : {}), lastSeenAt: new Date() },
    create: { id, name: String(name || id).slice(0, 80), templates: list, files: fileMap || {}, lastSeenAt: new Date() },
  })
}

/**
 * Whether an order can be rendered now, and the spec if so.
 *
 * `ctx` lets a caller checking many orders load the shared parts once: the
 * order rows (selected with SPEC_SELECT), the templates, the no-time gaps,
 * and a cache of Race rows. Checked one by one, each order cost five or six
 * queries, every ten minutes, for every candidate.
 */
export async function checkOrder(orderId, ctx = {}) {
  const order = ctx.order || await prisma.order.findUnique({ where: { id: String(orderId) }, select: SPEC_SELECT })
  if (!order) throw new Error('Order not found')
  const templates = ctx.templates || await availableTemplates()
  const raceRow = await raceRowFor(order, ctx.raceCache)
  const eventRows = await eventRowsFor(order, raceRow, ctx.raceCache)
  const raceLookup = (name, year) => eventRows.find(r => r.raceName === name && r.year === year) || null
  // Looks short a paid photo on its own: count the photos on its other prints (12183).
  const photosOnOrder = paidPhotoMissing(order) ? (await photosOnOrders([order.parentOrderNumber])).get(order.parentOrderNumber) || 0 : 0
  const result = buildSpec(order, templates, raceRow, ctx.gaps || await noTimeGaps(), { allowUnpaidPhoto: Boolean(ctx.allowUnpaidPhoto), raceLookup, photosOnOrder })
  if (!result.ok && !templates.length) result.reasons.unshift('No render worker has checked in for 30 days')
  return { order, ...result }
}

/** The Race row by name and year, trying the canonical name too. */
async function raceRowFor(order, cache) {
  const row = await raceRowForInner(order, cache)
  return await refreshEarlyWeather(row, cache)
}

async function raceRowForInner(order, cache) {
  const name = order.raceNameOverride ?? order.raceName, year = order.yearOverride ?? order.raceYear
  if (!name || !year) return null
  const key = `${name}|${year}`
  if (cache?.has(key)) return cache.get(key)
  const row = await raceRowLookup(name, year)
  cache?.set(key, row)
  return row
}

/**
 * The race year's rows for distances run on their own day (races/eventRaces.js),
 * made on first need. Weather typed in before the race is recalculated here
 * once race day's window has closed, so the year does not sit on it.
 */
/**
 * Weather typed in before the race (for a print made early) is recalculated
 * from race day as soon as the window has closed. A person still confirms it.
 */
async function refreshEarlyWeather(row, cache) {
  if (!row?.id || !weatherSetEarly(row) || !weatherWindowClosed(row.raceDate)) return row
  const key = `early|${row.id}`
  if (cache?.has(key)) return cache.get(key)
  let out = row
  try { out = await computeRaceWeather(row.id, { by: 'system', reason: 'Weather had been typed in before the race; recalculated from race day' }) }
  catch (err) { console.warn(`[render] recalculating early weather for ${row.raceName} ${row.year}: ${err.message}`) }
  cache?.set(key, out)
  return out
}

async function eventRowsFor(order, raceRow, cache) {
  const name = raceRow?.raceName || (order.raceNameOverride ?? order.raceName), year = raceRow?.year || (order.yearOverride ?? order.raceYear)
  if (!name || !year || !separateDayEvents(name, year).length) return []
  const key = `events|${name}|${year}`
  if (cache?.has(key)) return cache.get(key)
  let rows = []
  try { rows = await ensureEventRaceRows(name, year, { mainRace: raceRow }) } catch (err) { console.warn(`[render] event rows for ${name} ${year}: ${err.message}`) }
  cache?.set(key, rows)
  return rows
}

async function raceRowLookup(name, year) {
  const canonical = getCanonicalRaceName(name) || name
  return await prisma.race.findUnique({ where: { raceName_year: { raceName: name, year } } })
    || (canonical !== name ? prisma.race.findUnique({ where: { raceName_year: { raceName: canonical, year } } }) : null)
}

/**
 * `size` renders the same print at another size (8x10, 12x18, 16x24), for a
 * customer who wants a second size (theirs already out, or still open). It
 * never stands in for the print in the pipeline: the job is marked altSize,
 * whatever picks "the newest approved render" to send, deliver or show the
 * order's status skips it, approving it never sends it to production (review.js), and
 * Support's New Artelo order uses it when the rep picks that size
 * (support/arteloOrder.js).
 */
export async function createJob({ orderId, requestedBy = 'admin', requestedById = null, size = null }) {
  // A person's render may go ahead of an unpaid photo add-on; the send to Artelo waits for it.
  let ctx = { allowUnpaidPhoto: requestedBy === 'admin' }
  if (size) {
    if (!SIZES.includes(size)) throw new Error(`No artboard for size "${size}"`)
    const order = await prisma.order.findUnique({ where: { id: String(orderId) }, select: SPEC_SELECT })
    if (!order) throw new Error('Order not found')
    if (order.trackstarOrderType !== 'standard') throw new Error('Another size is for standard prints')
    if (order.productSize === size) throw new Error(`This order is already ${size}. Use Re-render for the same size.`)
    ctx = { ...ctx, order: { ...order, productSize: size } }
  }
  const { ok, reasons, spec: built } = await checkOrder(orderId, ctx)
  if (!ok) throw new Error(reasons.join('. '))
  const spec = size ? { ...built, altSize: true } : built
  // One open render per kind: the print, or each other size.
  const open = (await prisma.renderJob.findMany({ where: { orderId: String(orderId), status: { in: ['queued', 'rendering'] } } }))
    .find(j => (j.spec?.altSize ? j.spec.size : null) === (size || null))
  if (open) return open
  // The next version number; if another render took it a moment ago (unique
  // orderId + version), take the one after.
  for (let attempt = 1; ; attempt++) {
    const last = await prisma.renderJob.findFirst({ where: { orderId: String(orderId) }, orderBy: { version: 'desc' }, select: { version: true } })
    try {
      return await prisma.renderJob.create({
        data: { orderId: String(orderId), version: (last?.version || 0) + 1, spec, requestedBy, requestedById },
      })
    } catch (e) {
      if (e.code !== 'P2002' || attempt >= 3) throw e
    }
  }
}

/**
 * The render the order view shows: the newest one, except a render at another
 * size that has been reviewed, so approving a 12x18 for Support puts the
 * order's own print back in view.
 */
/** Every finished render of the order, newest first, for the version picker (small: no files). */
export async function renderVersions(orderId) {
  const jobs = await prisma.renderJob.findMany({ where: { orderId: String(orderId), status: 'done' }, orderBy: { version: 'desc' }, take: 30, select: { id: true, version: true, createdAt: true, review: true, reviewNote: true, requestedBy: true, spec: true } })
  return jobs.map(j => ({ id: j.id, version: j.version, createdAt: j.createdAt, review: j.review, reviewNote: j.reviewNote, requestedBy: j.requestedBy, size: j.spec?.size || null, altSize: Boolean(j.spec?.altSize) }))
}

/** One render of this order, by id, for looking back at an earlier version. */
export async function jobOfOrder(orderId, jobId) {
  const job = await prisma.renderJob.findUnique({ where: { id: String(jobId) }, include: { reviewer: { select: { firstName: true, lastName: true } } } })
  return job && job.orderId === String(orderId) ? job : null
}

export async function latestJob(orderId) {
  const jobs = await prisma.renderJob.findMany({ where: { orderId: String(orderId) }, orderBy: { version: 'desc' }, take: 10, include: { reviewer: { select: { firstName: true, lastName: true } } } })
  return jobs.find(j => !(j.spec?.altSize && ['approved', 'rejected', 'closed'].includes(j.review))) || jobs[0] || null
}

/** The oldest queued job, now owned by this worker. A claim left hanging is handed out again. */
export async function claimNext(workerId) {
  // Paused in Settings > Connections: the worker keeps checking in, gets nothing.
  if (!(await isConnectionOn('render_worker'))) return null
  const stale = new Date(Date.now() - STALE_CLAIM_MS)
  await prisma.renderJob.updateMany({ where: { status: 'rendering', claimedAt: { lt: stale } }, data: { status: 'queued', workerId: null, claimedAt: null } })
  const worker = await prisma.renderWorker.findUnique({ where: { id: String(workerId) } })
  const templates = Array.isArray(worker?.templates) ? worker.templates.map(String) : []
  // The job carries the template rules it should render with, resolved here from the table.
  const candidates = await prisma.renderJob.findMany({ where: { status: 'queued' }, orderBy: { createdAt: 'asc' }, take: 20 })
  for (const job of candidates) {
    if (!templates.includes(String(job.spec?.template || job.spec?.race))) continue
    const claimed = await prisma.renderJob.updateMany({ where: { id: job.id, status: 'queued' }, data: { status: 'rendering', workerId: String(workerId), claimedAt: new Date() } })
    if (claimed.count === 1) {
      const t = await prisma.printTemplate.findUnique({ where: { key: String(job.spec?.template || job.spec?.race) } })
      const fresh = await prisma.renderJob.findUnique({ where: { id: job.id } })
      return { ...fresh, template: t ? { key: t.key, file: t.file, rules: t.rules || {}, ...(t.storagePath ? { uploaded: true, version: t.fileVersion } : {}) } : null }
    }
  }
  return null
}

/** Where this job's files go. Versioned, so nothing is ever overwritten. */
export function pathsFor(job) {
  const base = `renders/${job.orderId}/v${job.version}`
  return { pdf: `${base}.pdf`, preview: `${base}.png` }
}

/** Signed upload slots for the worker, and a signed read of the photo if the order has one. */
export async function uploadSlots(job) {
  const sb = storage()
  const paths = pathsFor(job)
  const pdf = await sb.storage.from(BUCKET).createSignedUploadUrl(paths.pdf, { upsert: true })
  const preview = await sb.storage.from(BUCKET).createSignedUploadUrl(paths.preview, { upsert: true })
  if (pdf.error || preview.error) throw new Error(`Could not open upload slots: ${(pdf.error || preview.error).message}`)
  let photoUrl = null
  if (job.spec?.photoPath) {
    // Only an upload's own path shape is ever signed (lib/photoPath.js).
    if (!isStoredPhotoPath(job.spec.photoPath)) throw new Error('The photo on this order is not an uploaded photo path')
    const { data, error } = await sb.storage.from('personalization-photos').createSignedUrl(job.spec.photoPath, 600)
    if (error) throw new Error(`Could not read the customer photo: ${error.message}`)
    photoUrl = data.signedUrl
  }
  return { pdfUploadUrl: pdf.data.signedUrl, previewUploadUrl: preview.data.signedUrl, pdfPath: paths.pdf, previewPath: paths.preview, photoUrl }
}

// Below this an image in the print is visibly soft at arm's length.
export const LOW_PPI = 200

/** What is wrong with the PDF the worker measured, in plain words. Empty when it is print ready. */
export function outputProblems(output, size) {
  if (!output) return []
  const out = []
  if (output.trimIn && size && output.trimIn !== size) out.push(`trim is ${output.trimIn}, not ${size}`)
  const b = output.bleedIn
  if (b && [b.left, b.right, b.top, b.bottom].some(v => Math.abs(v - 0.25) > 0.01)) out.push('bleed is not 0.25" on every side')
  if (output.color && output.color !== 'CMYK') out.push(`color is ${output.color}, not CMYK`)
  // A logo or photo with too few pixels for its printed size prints soft (BULK-0001's logo went out at 71 ppi).
  for (const img of output.images || []) if (img.ppi < LOW_PPI) out.push(`a ${img.widthIn}" x ${img.heightIn}" image prints at only ${img.ppi} ppi and will look blurry (needs ${LOW_PPI}+)`)
  return out
}

export async function completeJob({ jobId, workerId, notes, output }) {
  const job = await prisma.renderJob.findUnique({ where: { id: String(jobId) } })
  if (!job || job.workerId !== String(workerId) || job.status !== 'rendering') throw new Error('That job is not yours to complete')
  const paths = pathsFor(job)
  // The worker carries on when Storage saves a file but never answers; make
  // sure both files really landed during this attempt before calling it done.
  const since = job.claimedAt || job.createdAt
  for (const p of [paths.pdf, paths.preview]) {
    if (!(await storedSince(BUCKET, p, since))) {
      await prisma.renderJob.update({ where: { id: job.id }, data: { status: 'failed', finishedAt: new Date(), error: `Upload failed: ${p.split('/').pop()} never reached storage` } })
      throw new Error(`${p} never reached storage`)
    }
  }
  const measured = output && typeof output === 'object' ? {
    trimIn: output.trimIn ? String(output.trimIn).slice(0, 20) : null,
    bleedIn: output.bleedIn && typeof output.bleedIn === 'object' ? { left: Number(output.bleedIn.left), right: Number(output.bleedIn.right), top: Number(output.bleedIn.top), bottom: Number(output.bleedIn.bottom) } : null,
    color: ['CMYK', 'RGB', 'mixed'].includes(output.color) ? output.color : null,
    images: Array.isArray(output.images) ? output.images.slice(0, 20).map(i => ({ ppi: Number(i.ppi) || 0, widthIn: Number(i.widthIn) || 0, heightIn: Number(i.heightIn) || 0 })) : undefined,
  } : null
  // A print that is not print ready says so where the reviewer reads it.
  const problems = outputProblems(measured, job.spec?.size)
  const allNotes = [notes, problems.length ? `Check the PDF: ${problems.join('; ')}` : null].filter(Boolean).join('; ')
  const done = await prisma.renderJob.update({ where: { id: job.id }, data: { status: 'done', finishedAt: new Date(), pdfPath: paths.pdf, previewPath: paths.preview, notes: allNotes ? allNotes.slice(0, 2000) : null, output: measured ?? undefined } })
  // The order may have changed while this rendered: 9202 (Nov 11) rendered
  // with one bib, the right match was accepted 86 seconds later, and the old
  // design was approved and printed. One that no longer matches is closed
  // here, before anyone reviews it; the import renders the new one.
  if (!job.spec?.altSize) {
    const closed = await closeOutdatedDesigns(job.orderId, 'The order changed while this design was rendering; a new design replaces it').catch(e => { console.error('[render] closing outdated', job.id, e.message); return 0 })
    if (closed) return prisma.renderJob.findUnique({ where: { id: job.id } })
  }
  return done
}

export async function failJob({ jobId, workerId, error }) {
  const job = await prisma.renderJob.findUnique({ where: { id: String(jobId) } })
  if (!job || job.workerId !== String(workerId)) throw new Error('That job is not yours')
  return prisma.renderJob.update({ where: { id: job.id }, data: { status: 'failed', finishedAt: new Date(), error: String(error || 'Render failed').slice(0, 2000) } })
}

/** Short-lived links to the files, for the review panel and downloads. */
export async function signedFiles(job, ttl = 600) {
  if (job.status !== 'done') return { pdfUrl: null, previewUrl: null }
  const sb = storage()
  // A custom final PDF has no preview. Storage (since storage-js 2.119, the
  // 2026-11-10 npm audit fix) throws on a null path instead of answering with
  // an error, which failed every custom print's Drive and Artelo copy (6441).
  const sign = (path, opts) => path ? sb.storage.from(BUCKET).createSignedUrl(path, ttl, opts) : { data: null }
  const [pdf, preview] = await Promise.all([
    sign(job.pdfPath, { download: `${job.spec?.file || job.orderId}.pdf` }),
    sign(job.previewPath),
  ])
  return { pdfUrl: pdf.data?.signedUrl || null, previewUrl: preview.data?.signedUrl || null }
}

export async function reviewJob({ jobId, decision, note, reviewerId }) {
  if (!['approved', 'rejected'].includes(decision)) throw new Error('Decision must be approved or rejected')
  const job = await prisma.renderJob.findUnique({ where: { id: String(jobId) } })
  if (!job) throw new Error('Job not found')
  if (job.status !== 'done') throw new Error('Only a finished render can be reviewed')
  if (decision === 'rejected' && !String(note || '').trim()) throw new Error('Say what is wrong, so the designer knows')
  // Only a design waiting for review. A tab left open can still show one that
  // was closed because the order changed, or one someone else already answered;
  // approving that would send an outdated design and close the right one.
  if (job.review !== 'pending') throw new Error(reviewedAlready(job.review))
  const answered = await prisma.renderJob.updateMany({ where: { id: job.id, review: 'pending' }, data: { review: decision, reviewNote: note ? String(note).slice(0, 2000) : null, reviewedById: reviewerId || null, reviewedAt: new Date() } })
  if (!answered.count) throw new Error(reviewedAlready('answered'))
  return prisma.renderJob.findUnique({ where: { id: job.id } })
}

function reviewedAlready(review) {
  if (review === 'closed') return 'This design was replaced (the order changed since it was made). Reload the order to see the current design.'
  return `This design was already ${review === 'answered' ? 'reviewed' : review}. Reload the order to see where it stands.`
}


/**
 * Queue renders for open orders that have everything and no render yet.
 * Runs on every auto-import, so a print is usually waiting for review by
 * the time anyone looks at the order. Only orders a known worker has the
 * template for are queued (createJob refuses the rest); one queued while
 * every Mac is asleep renders when a Mac checks in. A person still approves
 * every render.
 */
export const AUTO_SINCE_KEY = 'render_auto_since'

export async function autoQueueRenders({ limit = 25 } = {}) {
  const templates = await availableTemplates()
  if (!templates.length) return { queued: 0, skipped: 0, reason: 'no render worker has checked in for 30 days' }
  // Only orders placed after the switch was turned on. The backlog is rendered
  // on purpose, later, once the automatic renders have earned trust.
  const since = await prisma.systemConfig.findUnique({ where: { key: AUTO_SINCE_KEY } })
  const from = since?.value ? new Date(since.value) : new Date()
  const candidates = await prisma.order.findMany({
    where: {
      // Shop orders since the switch, and runners in a paid bulk order
      // (billing.js): those render like shop orders.
      OR: [
        { trackstarOrderType: 'standard', createdAt: { gte: from } },
        // Co-branded lines too: spec.js only lets one through once its uploaded file is checked.
        { trackstarOrderType: 'bulk', bulkOrder: { paidAt: { not: null }, printKind: { in: ['standard', 'cobranded'] } } },
      ],
      status: { notIn: ['completed', 'flagged'] },
      renderJobs: { none: {} },
    },
    orderBy: { createdAt: 'asc' },
    // Every candidate, not a window: many open orders cannot render yet (race
    // not run, data missing), and a capped window of the oldest ones starved
    // the ready orders behind them. Checking an order is a cheap read.
    take: 1000,
    select: SPEC_SELECT,
  })
  const ctx = { templates, gaps: await noTimeGaps(), raceCache: new Map() }
  // Match on the canonical race: Etsy calls NYC "New York City Map Marathon",
  // and an exact-name filter left those orders queued forever.
  const races = new Set(templates.map(t => t.split(' / ')[0]))
  let queued = 0, skipped = 0
  for (const o of candidates) {
    const name = o.raceNameOverride ?? o.raceName
    // Every triathlon prints from the one Triathlon design (spec.js TRI_TEMPLATE).
    if (!races.has(name) && !races.has(getCanonicalRaceName(name)) && !(isTriathlon(o) && races.has(TRI_TEMPLATE))) continue
    if (queued >= limit) break
    const { ok } = await checkOrder(o.id, { ...ctx, order: o })
    if (!ok) { skipped++; continue }
    await createJob({ orderId: o.id, requestedBy: 'system' })
    queued++
  }
  await closeWrongEventDesigns()
  const again = await rerenderChanged({ limit })
  return { queued, skipped, rerendered: again.queued }
}

// What a print is made from (printed.js): two specs that agree on those fields print the same.
export { printedDiffers }

/**
 * After an edit to what prints (the runner's name, the race, the result):
 * close the designs that no longer match the order, waiting for review or
 * approved and still waiting to go to Artelo, so an old design is neither
 * approved nor sent. The import's re-render (rerenderChanged) brings a new
 * one. A design that still matches stays open. If the order cannot be
 * checked now, nothing is closed here; the sender checks again before it
 * sends (arteloSend.js). Returns how many were closed.
 */
export async function closeOutdatedDesigns(orderId, note) {
  const open = (await prisma.renderJob.findMany({ where: { orderId: String(orderId), status: 'done', review: { in: ['pending', 'approved'] }, arteloSentAt: null } }))
    .filter(j => j.spec?.template && !j.spec?.altSize)
  if (!open.length) return 0
  const { ok, spec } = await checkOrder(orderId, { allowUnpaidPhoto: true }).catch(() => ({ ok: false }))
  if (!ok) return 0
  const stale = open.filter(j => printedDiffers(spec, j.spec, { renderedAt: j.createdAt }))
  if (!stale.length) return 0
  await prisma.renderJob.updateMany({ where: { id: { in: stale.map(j => j.id) }, arteloSentAt: null }, data: { review: 'closed', reviewNote: note, reviewedAt: new Date(), sendAfter: null } })
  return stale.length
}

/**
 * A co-branded runner's unsent design made from another event's file (a half
 * runner's from the marathon file, BULK-0005) is closed, so it cannot be
 * approved. rerenderChanged makes the right one once that event's file is in.
 */
export async function closeWrongEventDesigns() {
  const jobs = await prisma.renderJob.findMany({
    where: {
      status: 'done', review: { in: ['pending', 'approved'] }, arteloSentAt: null,
      order: { trackstarOrderType: 'bulk', status: { not: 'completed' }, bulkSentAt: null, bulkOrder: { printKind: 'cobranded' } },
    },
    select: { id: true, orderId: true, spec: true, order: { select: SPEC_SELECT } },
  })
  const wrong = jobs.filter(j => wrongEventFile(j.order, j.spec?.template))
  if (!wrong.length) return 0
  const out = await prisma.renderJob.updateMany({ where: { id: { in: wrong.map(j => j.id) }, arteloSentAt: null, order: { bulkSentAt: null } }, data: { review: 'closed', reviewNote: "Made from another distance's production file", reviewedAt: new Date(), sendAfter: null } })
  await prisma.order.updateMany({ where: { id: { in: wrong.map(j => j.orderId) }, bulkSentAt: null }, data: { bulkSendAfter: null } })
  return out.count
}

/**
 * A rejected or failed design renders again on its own once the data it was
 * made from has changed (a corrected name, a new time, a fixed race date),
 * and not before: the same data would only make the same print. This is the
 * path back from Reject, so the reviewer fixes the order and the next
 * import brings a new design to review.
 */
export async function rerenderChanged({ limit = 10 } = {}) {
  const rows = await prisma.order.findMany({
    where: { trackstarOrderType: { in: ['standard', 'bulk'] }, status: { notIn: ['completed', 'flagged'] }, renderJobs: { some: {} } },
    select: { id: true, renderJobs: { orderBy: { version: 'desc' }, take: 1, select: { status: true, review: true, spec: true, createdAt: true } } },
  })
  let queued = 0
  for (const o of rows) {
    if (queued >= limit) break
    const last = o.renderJobs[0]
    // Failed, rejected, or closed because the weather changed under it (closed by
    // hand-completion never gets here: that order is completed).
    if (!last || last.spec?.altSize || !(last.status === 'failed' || (last.status === 'done' && (last.review === 'rejected' || last.review === 'closed')))) continue
    const { ok, spec } = await checkOrder(o.id).catch(() => ({ ok: false }))
    if (!ok || !printedDiffers(spec, last.spec, { renderedAt: last.createdAt })) continue
    await createJob({ orderId: o.id, requestedBy: 'system' })
    queued++
  }
  return { queued }
}
