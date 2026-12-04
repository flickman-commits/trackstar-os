import { useCallback, useEffect, useState } from 'react'
import { supportApi, type KindWord } from '@/lib/supportApi'

/**
 * Kind words (server/domain/support/kindWords.js): the hearts in a
 * conversation and the strip across the top of Support. Marking or
 * unmarking fires KIND_CHANGED so the strip reloads.
 */
export const KIND_CHANGED = 'support:kind-changed'
export const announceKindChanged = () => window.dispatchEvent(new Event(KIND_CHANGED))

/** Where a person turned the strip off, on this browser. */
export const KIND_HIDDEN_KEY = 'support.kindStrip.hidden'

/** A customer's message as the box opens with it: one paragraph, cut at a sentence near 300 characters. */
export function firstQuote(text: string) {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
  if (t.length <= 300) return t
  const cut = t.slice(0, 300)
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '))
  return end > 60 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}...`
}

/** The messages already marked kind in one conversation, by message id. */
export function useThreadKind(threadId: string) {
  const [byMessage, setByMessage] = useState<Record<string, KindWord>>({})
  const load = useCallback(() => {
    supportApi.kindWords(threadId).then(r => setByMessage(Object.fromEntries(r.kind.map(k => [k.messageId, k])))).catch(() => {})
  }, [threadId])
  useEffect(() => { setByMessage({}); load() }, [load])
  const set = (messageId: string, k: KindWord | null) => {
    setByMessage(prev => { const next = { ...prev }; if (k) next[messageId] = k; else delete next[messageId]; return next })
    announceKindChanged()
  }
  return { byMessage, set }
}

/** Read and write the per-browser "hide the strip" choice. */
export function readKindHidden() {
  try { return localStorage.getItem(KIND_HIDDEN_KEY) === '1' } catch { return false }
}
export function writeKindHidden(v: boolean) {
  try { if (v) localStorage.setItem(KIND_HIDDEN_KEY, '1'); else localStorage.removeItem(KIND_HIDDEN_KEY) } catch { /* private mode */ }
}
