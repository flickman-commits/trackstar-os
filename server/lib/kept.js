/**
 * A copy the server keeps ready, so a page never waits on a slow source.
 *
 *   const deals = await kept('race_deals', 10 * 60_000, () => readAttio())
 *
 * The first call ever waits for `compute` and stores the answer (SystemConfig,
 * key `kept:<key>`, so every instance and every cold start shares it). After
 * that a caller always gets the stored copy at once. When the copy is older
 * than `maxAgeMs` the caller still gets it at once, and `compute` runs behind
 * the response (server/lib/background.js) to replace it for the next caller.
 * A `compute` that fails leaves the last good copy in place.
 *
 * `fresh: true` waits for `compute` (a cron, a Refresh button, the read after
 * a save). `putKept` writes a copy directly when a save already knows the
 * new answer; `dropKept` forgets copies whose inputs changed.
 *
 * Use it for answers that are slow to get and fine to be minutes old (a list
 * read from Attio, a figure computed over every order). Not for anything a
 * person is about to act on: read that live.
 */
import prisma from '../db.js'
import { inBackground } from './background.js'

const K = key => `kept:${key}`
const running = new Map()

async function read(key) {
  const row = await prisma.systemConfig.findUnique({ where: { key: K(key) } }).catch(() => null)
  if (!row) return null
  try { const { at, value } = JSON.parse(row.value); return { at: Number(at) || 0, value } } catch { return null }
}

export async function putKept(key, value) {
  const data = JSON.stringify({ at: Date.now(), value })
  await prisma.systemConfig.upsert({ where: { key: K(key) }, update: { value: data }, create: { key: K(key), value: data } })
  return value
}

/** Forget one copy, or every copy whose key starts with `prefix`. */
export async function dropKept(prefix) {
  await prisma.systemConfig.deleteMany({ where: { key: { startsWith: K(prefix) } } }).catch(() => {})
}

function refresh(key, compute) {
  if (running.has(key)) return running.get(key)
  const p = (async () => putKept(key, await compute()))().finally(() => running.delete(key))
  running.set(key, p)
  return p
}

export async function kept(key, maxAgeMs, compute, { fresh = false } = {}) {
  if (fresh) return refresh(key, compute)
  const have = await read(key)
  if (!have) return refresh(key, compute)
  if (Date.now() - have.at > maxAgeMs) {
    inBackground(refresh(key, compute).catch(err => console.warn(`[kept] ${key}: refresh failed, keeping the last copy:`, err?.message)))
  }
  return have.value
}

/** When the copy was made (ms), or null when there is none. */
export async function keptAt(key) { return (await read(key))?.at ?? null }
