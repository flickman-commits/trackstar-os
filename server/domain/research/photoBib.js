/**
 * Read a race bib off the customer's own photo: the research agent's last
 * resort when the name finds nobody in the results.
 *
 * Customers often upload a finish-line or race photo with the bib in view
 * (order 13097: Richmond 2026, bib 3906 on the photo). The number read here is
 * only a key to look up. It never becomes the result by itself: the bib's row
 * in the official results has to carry a name that agrees with the order's
 * runner (ResearchService.bibNameAgrees, the same rule as a typed bib). A row
 * under another name is a suggestion for a person.
 *
 * The photo goes to the model through server/lib/llm.js (requireConnection
 * there), downscaled so a phone photo stays well inside the image limits.
 */
import sharp from 'sharp'
import { storage } from '../../lib/storage.js'
import { isStoredPhotoPath } from '../../lib/photoPath.js'
import { complete, isLlmConfigured } from '../../lib/llm.js'

const BUCKET = 'personalization-photos'
const MAX_EDGE = 2000

const SYSTEM = `You read race bib numbers in photos of runners.
Rules:
- Only a number printed on a race bib (the paper number pinned to the runner's front). Never a time on a clock, a street number, a jersey or shirt number, or a medal.
- Copy the digits exactly. If any digit is hidden, blurred or could be another digit, set sure to false.
- If several runners wear bibs, list each, and say which one is most prominent (largest, centred, the person the photo is of).
- No bib visible: return an empty list.`

/** The photo as a JPEG small enough to send, or null when it cannot be read. */
async function photoForModel(photoPath) {
  if (!isStoredPhotoPath(photoPath)) return null
  const { data, error } = await storage().storage.from(BUCKET).download(photoPath)
  if (error || !data) return null
  const buf = Buffer.from(await data.arrayBuffer())
  const out = await sharp(buf).rotate().resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer()
  return { mediaType: 'image/jpeg', data: out.toString('base64') }
}

/** Digits only, 1 to 6 of them, leading zeros dropped; anything else is not a bib we look up. */
export function cleanBib(raw) {
  const s = String(raw ?? '').trim()
  if (!/^\d{1,6}$/.test(s)) return null
  return s.replace(/^0+(?=\d)/, '')
}

/**
 * The bibs the model is sure of, the photo's main runner first. Empty when the
 * photo is missing, unreadable, shows no bib, or no model is configured.
 * @returns {Promise<{ bibs: string[], notes: string|null }>}
 */
export async function readBibsFromPhoto(photoPath) {
  if (!photoPath || !isLlmConfigured()) return { bibs: [], notes: null }
  let image
  try { image = await photoForModel(photoPath) } catch (e) {
    console.warn(`[photo-bib] could not read ${photoPath}: ${e.message}`)
    return { bibs: [], notes: null }
  }
  if (!image) return { bibs: [], notes: null }
  const prompt = 'Read the race bib numbers in this photo.\n\nReturn JSON: { "bibs": [{ "number": string, "sure": boolean, "main": boolean }], "notes": string }'
  let json
  try {
    const res = await complete({ system: SYSTEM, prompt, images: [image], json: true, effort: 'low', maxTokens: 600, purpose: 'research.photo-bib', timeoutMs: 60_000 })
    json = res.json || {}
  } catch (e) {
    console.warn(`[photo-bib] model call failed: ${e.message}`)
    return { bibs: [], notes: null }
  }
  return { bibs: sureBibs(json.bibs), notes: typeof json.notes === 'string' ? json.notes.slice(0, 200) : null }
}

/** The model's list down to sure, well-formed numbers, main runner first, at most two. */
export function sureBibs(list) {
  if (!Array.isArray(list)) return []
  const ordered = [...list.filter(b => b?.main), ...list.filter(b => !b?.main)]
  const out = []
  for (const b of ordered) {
    if (b?.sure !== true) continue
    const n = cleanBib(b.number)
    if (n && !out.includes(n)) out.push(n)
  }
  return out.slice(0, 2)
}
