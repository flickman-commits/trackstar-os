import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { ChevronLeft, Heart, Inbox, Keyboard, Loader2, Mail, PanelRight, RefreshCw, Search, X } from 'lucide-react'
import PageHeader from '@/components/PageHeader'
import { btnGhost, btnSecondary, pageShell } from '@/lib/ui'
import { supportApi } from '@/lib/supportApi'
import { useAuth } from '@/lib/auth'
import { useDocumentHead } from '@/lib/useDocumentHead'
import type { SenderFilter, InboxPayload, InboxSort, InboxView, InstagramStatus, Macro, MailboxStatus, Mockup, ThreadDetail, ThreadRow, ThreadStatus } from '@/types/support'
import ViewsColumn from '@/components/support/ViewsColumn'
import ConversationList from '@/components/support/ConversationList'
import Conversation from '@/components/support/Conversation'
import Details from '@/components/support/Details'
import MacrosModal from '@/components/support/MacrosModal'
import RequestFeatureModal from '@/components/support/RequestFeatureModal'
import SettingsModal from '@/components/support/SettingsModal'
import ResizeHandle from '@/components/support/ResizeHandle'
import HoursModal from '@/components/hours/HoursModal'
import HelpCenter from '@/components/support/HelpCenter'
import { KindStrip } from '@/components/support/KindWords'
import { readKindHidden, writeKindHidden } from '@/lib/kindWords'
import type { RichReplyHandle } from '@/components/support/RichReply'
import { useColumnWidth, useWide } from '@/lib/useColumnWidth'
import { useConfirm } from '@/components/useConfirm'

/**
 * Support: the shared inbox for fast@trackstar.art, laid out the way
 * Intercom lays out an inbox.
 *
 * Four columns: the views (Your inbox, Mentions, Unassigned, All, the
 * parked states, one per teammate), the conversation list for the chosen
 * view, the conversation with its reply and note composer, and the details
 * of the customer and their orders. Gmail is the system of record; this
 * page reads a mirror of it and sends replies back through it as fast@.
 * Instagram DMs to @trackstar_art arrive in the same list by webhook and
 * are answered from the same composer, as the account. Assignment, status,
 * priority, tags, snooze and notes live here and nowhere else. Every action
 * has a key; press ? for the list.
 */
const VIEW_TITLE: Record<string, string> = {
  all: 'All open', inbox: 'Your inbox',
  waiting: 'Waiting on customer', escalated: 'Escalated', snoozed: 'Snoozed', closed: 'Closed', filtered: 'Filtered',
}
const EMPTY: Record<string, string> = {
  inbox: 'Nothing assigned to you. Take one from All open.',
  mentions: 'Nobody has mentioned you.',
  filtered: 'Nothing filtered. Filter a sender from a conversation or in Settings.',
  unassigned: 'Everything open has an owner.',
  all: 'Inbox zero. Nobody is waiting on us.',
  waiting: 'Nothing waiting on a customer.',
  escalated: 'Nothing escalated.',
  snoozed: 'Nothing snoozed.',
  closed: 'Nothing closed yet.',
}
// Instagram DMs and email land in the database within seconds (webhook, and the mail sync every 5 minutes); this is how soon the page shows them. Each poll is a dozen queries, so not faster than this.
const POLL_MS = 45_000
// Conversations this tab has read, newest answer each: reopening one never waits. Bounded so a long day does not grow without end.
const threadCopies = new Map<string, ThreadDetail>()
const rememberLimit = 150

const SHORTCUTS: [string, string][] = [
  ['j / k', 'Next and previous conversation'], ['r', 'Reply'], ['n', 'Add a note'], ['m', 'Insert a macro'],
  ['a', 'Assign to yourself'], ['p', 'Toggle priority'], ['c', 'Close'], ['u', 'Mark unread'],
  ['⌘↵', 'Send and close (just close, with nothing written)'], ['⌘⇧↵', 'Send, keep it open'], ['Esc', 'Leave the composer'], ['?', 'This list'],
]

/** The connect callbacks' fixed reason codes, in words. They never send an error's own text. */
const CONNECT_REASONS: Record<string, string> = {
  state: 'the connection expired or was started in another browser. Press Connect again.',
  wrong_account: 'that signed in as a different account. Sign in as the Trackstar support account and connect again.',
  no_refresh_token: 'Google did not give a lasting connection. Remove the app under Google Account > Security > Third-party access, then connect again.',
  no_token: 'Instagram did not return a token. Connect again.',
  not_configured: 'the connection is not set up on the server yet. Ask Matt.',
  failed: 'something went wrong. Try again, and tell Matt if it keeps happening.',
}

/**
 * `active` is false while another page is showing: Support stays mounted
 * (App.tsx SupportKeepAlive) so the open conversation, the list and a
 * half-written reply are still there on the way back, but it does not read
 * the address, poll, or answer keys while hidden.
 */
export default function Support({ active = true }: { active?: boolean } = {}) {
  useDocumentHead({ title: 'Support · Trackstar' })
  const { user, isAdmin, can } = useAuth()
  // A designer (support.own): only the conversations assigned to them, in My Inbox (server/domain/support/access.js).
  const ownOnly = !can('support') && can('support.own')
  // Hours: the rep's own week, from the left column (people with the hours capability).
  const [hoursOpen, setHoursOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()

  const [view, setView] = useState<InboxView>(() => { if (!can('support') && can('support.own')) return 'inbox'; try { const v = localStorage.getItem('support.view') as InboxView | null; return v && v !== 'mentions' && v !== 'unassigned' ? v : 'all' } catch { return 'all' } })
  const [sort, setSort] = useState<InboxSort>(() => { try { return (localStorage.getItem('support.sort') as InboxSort) || 'priority' } catch { return 'priority' } })
  const [query, setQuery] = useState('')
  const [inbox, setInbox] = useState<InboxPayload | null>(null)
  const [inboxError, setInboxError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [status, setStatus] = useState<MailboxStatus | null>(null)
  const [instagram, setInstagram] = useState<InstagramStatus | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // The kind words strip across the top; each person can hide it on their browser (Matt, 2026-12-04).
  const [kindHidden, setKindHidden] = useState(readKindHidden)
  const hideKind = (v: boolean) => { writeKindHidden(v); setKindHidden(v) }
  const [thread, setThread] = useState<ThreadDetail | null>(null)
  const [threadLoading, setThreadLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  // Asks before closing a conversation the customer has not answered (setStatusOf).
  const { choose, modal: confirmModal } = useConfirm()
  // Which conversations are being merged in, so their Merge button can spin.
  const [merging, setMerging] = useState<string[]>([])
  const [syncing, setSyncing] = useState(false)
  const [macros, setMacros] = useState<Macro[]>([])
  const [macrosOpen, setMacrosOpen] = useState(false)
  const [featureOpen, setFeatureOpen] = useState(false)
  const [keysOpen, setKeysOpen] = useState(false)
  // Below the laptop breakpoint (a phone, or a split-screen window) the customer
  // and actions column has no room; it opens as a drawer from the conversation's bar.
  const [drawerOpen, setDrawerOpen] = useState(false)
  useEffect(() => {
    if (!drawerOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawerOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawerOpen])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const replyRef = useRef<RichReplyHandle>(null)
  const noteRef = useRef<HTMLTextAreaElement>(null)
  // Column widths you drag, remembered on this browser. The conversation takes what is left.
  const wide = useWide()
  const listCol = useColumnWidth('support.listWidth', 288, 220, 520)
  const detailsCol = useColumnWidth('support.detailsWidth', 300, 240, 560)
  const insertRef = useRef<((text: string) => void) | null>(null)
  const attachRef = useRef<((m: Mockup) => void) | null>(null)

  useEffect(() => { try { localStorage.setItem('support.view', view); localStorage.setItem('support.sort', sort) } catch { /* private mode */ } }, [view, sort])

  // Back from Google's consent screen, or from Instagram's login.
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const g = params.get('gmail')
    const i = params.get('instagram')
    if (!active || (!g && !i)) return
    if (g === 'connected') toast.success(`Mailbox connected as ${params.get('account') || 'the support account'}`)
    else if (g === 'denied') toast.error('Mailbox connection was canceled')
    else if (g) toast.error(`Mailbox connection failed: ${CONNECT_REASONS[params.get('reason') || ''] || CONNECT_REASONS.failed}`, { duration: 10000 })
    if (i === 'connected') toast.success(`Instagram connected as ${params.get('account') || 'the Trackstar account'}`)
    else if (i === 'denied') toast.error('Instagram connection was canceled')
    else if (i) toast.error(`Instagram connection failed: ${CONNECT_REASONS[params.get('reason') || ''] || CONNECT_REASONS.failed}`, { duration: 10000 })
    navigate('/support', { replace: true })
  }, [location.search, navigate, active])

  const loadStatus = useCallback(() => {
    // The mailbox and Instagram connections are Support's to look after.
    if (ownOnly) return
    supportApi.status().then(setStatus).catch(() => setStatus(null))
    supportApi.instagramStatus().then(setInstagram).catch(() => setInstagram(null))
  }, [ownOnly])
  const loadMacros = useCallback(() => { supportApi.macros().then(r => setMacros(r.macros)).catch(() => {}) }, [])
  const [filters, setFilters] = useState<SenderFilter[]>([])
  const loadFilters = useCallback(() => { if (!ownOnly) supportApi.filters().then(r => setFilters(r.filters)).catch(() => {}) }, [ownOnly])
  // Answers can come back out of order (a slow search, then a quick poll):
  // only the newest request's answer is shown.
  const inboxSeq = useRef(0)
  const loadInbox = useCallback(async (quiet = false) => {
    const n = ++inboxSeq.current
    if (!quiet) setLoading(true)
    try {
      const next = await supportApi.inbox(view, sort, query)
      if (n !== inboxSeq.current) return
      setInbox(next); setInboxError(null)
    }
    catch (e) { if (n === inboxSeq.current) setInboxError((e as Error).message) }
    finally { if (!quiet && n === inboxSeq.current) setLoading(false) }
  }, [view, sort, query])

  useEffect(() => { loadStatus(); loadMacros(); loadFilters() }, [loadStatus, loadMacros, loadFilters])
  // A link from Slack or a note opens the thread it names.
  useEffect(() => {
    if (!active) return
    const id = new URLSearchParams(location.search).get('thread')
    if (id) { openThread(id); navigate('/support', { replace: true }) }
  }, [location.search, navigate, active]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const t = window.setTimeout(() => loadInbox(), query ? 250 : 0)
    return () => window.clearTimeout(t)
  }, [loadInbox, query])
  const wasActive = useRef(active)
  useEffect(() => {
    if (!active) { wasActive.current = false; return }
    // Coming back to Support: catch up at once, then the usual interval. (Not on
    // first open or a change of view: the effect above already asked, and asking
    // twice sent every inbox read to the server two times.)
    if (!wasActive.current) loadInbox(true)
    wasActive.current = true
    const id = window.setInterval(() => { if (document.visibilityState === 'visible') loadInbox(true) }, POLL_MS)
    return () => window.clearInterval(id)
  }, [loadInbox, active])

  // A new message in the conversation that is open shows up without reopening it.
  useEffect(() => {
    if (!thread || !inbox) return
    const row = inbox.threads.find(r => r.id === thread.id)
    const newest = thread.messages.reduce((t, m) => Math.max(t, new Date(m.sentAt).getTime()), 0)
    if (row?.lastMessageAt && new Date(row.lastMessageAt).getTime() > newest) refreshThread(thread.id)
  }, [inbox]) // eslint-disable-line react-hooks/exhaustive-deps

  // The conversation last asked for. Clicking A then B used to leave A in the
  // pane with B highlighted when A's answer came back second.
  const openingRef = useRef<string | null>(null)
  const openThread = useCallback(async (id: string) => {
    openingRef.current = id
    setSelectedId(id)
    // A conversation this tab has already read shows at once from its copy,
    // and the server's answer (which waits on Shopify and Artelo) replaces it.
    const copy = threadCopies.get(id)
    if (copy) setThread(copy)
    setThreadLoading(!copy)
    try {
      const t = await supportApi.thread(id)
      threadCopies.set(id, t)
      if (threadCopies.size > rememberLimit) threadCopies.delete(threadCopies.keys().next().value as string)
      if (openingRef.current !== id) return
      setThread(t)
      // Opening it read it; the row loses its dot without a round trip.
      setInbox(prev => prev ? { ...prev, threads: prev.threads.map(r => (r.id === id ? { ...r, unread: false } : r)) } : prev)
    }
    catch (e) { if (openingRef.current === id) { toast.error((e as Error).message); setThread(null) } }
    finally { if (openingRef.current === id) setThreadLoading(false) }
  }, [])

  // People work down the list: the conversation under the open one is read
  // ahead (without marking it read), so the next click shows it at once.
  useEffect(() => {
    if (!thread || !inbox || !active) return
    const at = inbox.threads.findIndex(r => r.id === thread.id)
    const next = at >= 0 ? inbox.threads[at + 1] : null
    if (!next || threadCopies.has(next.id)) return
    const t = window.setTimeout(() => { supportApi.threadPeek(next.id).then(d => { if (!threadCopies.has(next.id)) threadCopies.set(next.id, d) }).catch(() => {}) }, 600)
    return () => window.clearTimeout(t)
  }, [thread?.id, inbox, active]) // eslint-disable-line react-hooks/exhaustive-deps

  const patchRow = (row: ThreadRow) => {
    setInbox(prev => prev ? { ...prev, threads: prev.threads.map(t => (t.id === row.id ? { ...t, ...row, unread: t.unread } : t)) } : prev)
    setThread(prev => (prev && prev.id === row.id ? { ...prev, ...row, unread: false } : prev))
  }
  // Only onto the same conversation: a refresh that lands after the person moved on is dropped.
  const refreshThread = async (id: string) => { try { const t = await supportApi.thread(id); threadCopies.set(id, t); setThread(prev => (prev && prev.id === id ? t : prev)) } catch { /* the list refresh will catch up */ } }

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try { await fn(); loadInbox(true) }
    catch (e) { toast.error((e as Error).message) }
    finally { setBusy(false) }
  }
  // Undo (⌘Z, or the toast's Undo): each change that can be put back leaves
  // how to put it back here. Closing, status, snooze, assignee and priority;
  // a sent reply cannot be unsent, but reply-and-close reopens.
  const undoStack = useRef<{ label: string; undo: () => Promise<void> }[]>([])
  const remember = (label: string, undo: () => Promise<void>, message?: string) => {
    undoStack.current = [...undoStack.current.slice(-19), { label, undo }]
    toast.success(message || label, { action: { label: 'Undo', onClick: () => { void undoLast() } }, description: 'Undo with ⌘Z' })
  }
  // How a conversation stood, to put it back: snoozed comes back snoozed, escalated without a second ping.
  const restoreState = async (prev: ThreadRow | ThreadDetail) => {
    patchRow(await supportApi.setStatus(prev.id, prev.status, true))
    if (prev.snoozedUntil && new Date(prev.snoozedUntil) > new Date()) patchRow(await supportApi.snooze(prev.id, prev.snoozedUntil))
  }
  const undoLast = async () => {
    const last = undoStack.current.pop()
    if (!last) { toast('Nothing to undo'); return }
    setBusy(true)
    try { await last.undo(); toast.success(`Undid: ${last.label}`); loadInbox(true) }
    catch (e) { toast.error(`Could not undo: ${(e as Error).message}`) }
    finally { setBusy(false) }
  }
  const assign = (assigneeId: string | null) => thread && run(async () => {
    const prev = thread
    // A designer sending it back to Support. If it is still with a customer of one of their orders they keep
    // seeing it (the server decides); if not, it leaves the pane and the list.
    if (ownOnly && !assigneeId) {
      await supportApi.assign(thread.id, null)
      toast.success('Sent to Support')
      await loadInbox(true)
      const still = await supportApi.thread(prev.id).catch(() => null)
      if (still) setThread(still)
      else { setSelectedId(null); setThread(null) }
      return
    }
    patchRow(await supportApi.assign(thread.id, assigneeId)); await refreshThread(thread.id)
    if ((prev.assignee?.id || null) !== assigneeId) remember('Assignee changed', async () => { patchRow(await supportApi.assign(prev.id, prev.assignee?.id || null)); if (selectedRef.current === prev.id) await refreshThread(prev.id) })
  })
  // Closing takes the conversation off your plate: the pane goes back to empty.
  const putDown = () => { setSelectedId(null); setThread(null) }
  const setStatusOf = async (target: ThreadStatus) => {
    if (!thread) return
    // We wrote last and they have not answered. When our message asked them
    // something ("?"), the order keeps waiting on them however the
    // conversation is closed (compose.js threadWaiting), so close quietly.
    // A request with no question mark ("Send us the bib.") would drop the
    // order out of Waiting, so ask first (4991, 5346, 5759, 6145).
    const lastOut = [...(thread.messages || [])].reverse().find(m => m.direction === 'out')
    const asked = /\?/.test(String(lastOut?.text || '').split(/\nOn .{3,200}wrote:|\n>/)[0].replace(/https?:\/\/\S+/g, ''))
    const owedByThem = target === 'closed' && !asked && thread.lastOutboundAt && (!thread.lastInboundAt || new Date(thread.lastOutboundAt) > new Date(thread.lastInboundAt))
    let s = target
    if (owedByThem) {
      const pick = await choose({
        title: "They haven't answered yet",
        body: 'Our message is the last one here and it does not ask them anything, so closing takes the order out of Waiting on customer. If we are waiting on them for something, mark it waiting: it comes back when they reply.',
        action: 'Mark waiting', alt: 'Close anyway',
      })
      if (pick === 'no') return
      if (pick === 'yes') s = 'waiting'
    }
    await doSetStatus(s)
  }
  const doSetStatus = (s: ThreadStatus) => thread && run(async () => {
    const prev = thread
    patchRow(await supportApi.setStatus(thread.id, s))
    if (s === 'closed') { putDown(); loadInbox(true) } else await refreshThread(thread.id)
    if (prev.status !== s) remember(s === 'closed' ? 'Closed' : `Marked ${VIEW_TITLE[s] || s}`, async () => { await restoreState(prev); await openThread(prev.id) })
  })
  const snooze = (until: string | null) => thread && run(async () => {
    const prev = thread
    patchRow(await supportApi.snooze(thread.id, until))
    const label = until ? `Snoozed until ${new Date(until).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : 'Unsnoozed'
    await refreshThread(thread.id)
    remember(until ? 'Snoozed' : 'Unsnoozed', async () => { await restoreState(prev); await openThread(prev.id) }, label)
  })
  const setPriority = (p: boolean) => thread && run(async () => {
    const id = thread.id
    patchRow(await supportApi.setPriority(id, p)); await refreshThread(id)
    remember(p ? 'Starred' : 'Unstarred', async () => { patchRow(await supportApi.setPriority(id, !p)); if (selectedRef.current === id) await refreshThread(id) })
  })
  const setTags = (tags: string[]) => thread && run(async () => { patchRow(await supportApi.setTags(thread.id, tags)) })
  const markUnread = () => thread && run(async () => {
    await supportApi.markUnread(thread.id)
    setInbox(prev => prev ? { ...prev, threads: prev.threads.map(r => (r.id === thread.id ? { ...r, unread: true } : r)) } : prev)
    toast.success('Marked unread')
  })
  const reply = async (text: string, close: boolean, attachments: string[] = []) => {
    if (!thread) return false
    try {
      const fresh = await supportApi.reply(thread.id, text, close, attachments)
      const prev = thread
      // The person may have opened another conversation while it sent: leave that one on screen.
      const stillHere = openingRef.current === prev.id
      if (stillHere) { if (close) putDown(); else setThread(fresh) }
      const to = fresh.channel === 'instagram' ? `@${fresh.igUsername || 'them'} on Instagram` : fresh.customerEmail
      // The reply is sent for good; undo reopens the conversation.
      if (close) remember('Closed after reply', async () => { await restoreState(prev); await openThread(prev.id) }, `Sent to ${to} and closed`)
      else toast.success(`Sent to ${to}`)
      loadInbox(true)
      return true
    } catch (e) {
      const msg = (e as Error).message
      // ManyChat or Instagram's inbox holds the DM: hand the reply to the Instagram app instead of losing it.
      if (thread.channel === 'instagram' && /in control of this conversation/.test(msg)) {
        const plain = text.replace(/\[([^\]]+)\]\((\S+?)\)/g, '$1: $2').replace(/\*\*(.+?)\*\*/g, '$1').replace(/(^|\s)_(.+?)_/g, '$1$2')
        try { await navigator.clipboard.writeText(plain) } catch { /* the reply is still in the box */ }
        if (thread.igUsername) window.open(`https://ig.me/m/${encodeURIComponent(thread.igUsername)}`, '_blank', 'noopener')
        toast.error(msg, { duration: 12000 })
        return false
      }
      toast.error(msg); return false
    }
  }
  const addNote = async (body: string, mentions: string[]) => {
    if (!thread) return false
    try {
      const n = await supportApi.addNote(thread.id, body, mentions)
      setThread(prev => (prev && prev.id === thread.id ? { ...prev, notes: [...prev.notes, n] } : prev))
      if (mentions.length) loadInbox(true)
      return true
    } catch (e) { toast.error((e as Error).message); return false }
  }
  const merge = (sourceIds: string[]) => thread && run(async () => {
    setMerging(sourceIds)
    try {
      const fresh = await supportApi.merge(thread.id, sourceIds)
      setThread(fresh)
      toast.success(`Merged ${sourceIds.length} conversation${sourceIds.length === 1 ? '' : 's'} into this one`)
    } finally { setMerging([]) }
  })
  const redraft = async (instruction: string) => {
    if (!thread) return
    try {
      const n = await supportApi.redraft(thread.id, instruction)
      setThread(prev => (prev && prev.id === thread.id ? { ...prev, notes: [...prev.notes, n] } : prev))
      toast.success('New draft ready')
    } catch (e) { toast.error((e as Error).message) }
  }
  const deleteNote = (noteId: string) => thread && run(async () => {
    await supportApi.deleteNote(thread.id, noteId)
    setThread(prev => (prev && prev.id === thread.id ? { ...prev, notes: prev.notes.filter(n => n.id !== noteId) } : prev))
  })
  const refresh = async () => {
    setSyncing(true)
    // A designer re-reads their list; checking the mailbox (and drafting for everyone) is Support's.
    if (ownOnly) { try { await loadInbox(true); if (selectedId) refreshThread(selectedId) } finally { setSyncing(false) } return }
    try {
      const out = await supportApi.sync()
      if (out.skipped) toast.message('The mailbox is not connected yet')
      else if (out.imported) toast.success(`${out.imported} new message${out.imported === 1 ? '' : 's'}`)
      await loadInbox(true)
      if (selectedId) refreshThread(selectedId)
      loadStatus()
    } catch (e) { toast.error((e as Error).message) }
    finally { setSyncing(false) }
  }

  // Keys. Only when nothing is being typed.
  const threadsRef = useRef<ThreadRow[]>([])
  threadsRef.current = inbox?.threads || []
  const selectedRef = useRef<string | null>(null)
  selectedRef.current = selectedId
  const threadRef = useRef<ThreadDetail | null>(null)
  threadRef.current = thread
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
      if (typing) { if (e.key === 'Escape') (el as HTMLElement).blur(); return }
      // ⌘Z away from a text box undoes the last change (closing, status, snooze, assignee, star).
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); void undoLast(); return }
      // ⌘↵ away from the composer closes the conversation that is open.
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        const open = threadRef.current
        if (open && open.status !== 'closed') { e.preventDefault(); setStatusOf('closed') }
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const list = threadsRef.current
      const idx = list.findIndex(t => t.id === selectedRef.current)
      const t = threadRef.current
      switch (e.key) {
        case 'j': if (list[idx + 1]) openThread(list[idx + 1].id); break
        case 'k': if (idx > 0) openThread(list[idx - 1].id); else if (idx < 0 && list[0]) openThread(list[0].id); break
        case 'r': if (t) { e.preventDefault(); replyRef.current?.focus() } break
        case 'n': if (t) { e.preventDefault(); const b = document.querySelector<HTMLButtonElement>('[data-note-tab]'); b?.click() } break
        case 'm': if (t) { e.preventDefault(); document.querySelector<HTMLButtonElement>('[data-macro-button]')?.click() } break
        case 'a': if (t && user) assign(user.id); break
        case 'p': if (t && !ownOnly) setPriority(!t.priority); break
        case 'c': if (t && t.status !== 'closed') setStatusOf('closed'); break
        case 'u': if (t) markUnread(); break
        case '?': setKeysOpen(v => !v); break
        case 'Escape': setKeysOpen(false); break
      }
    }
    if (!active) return
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }) // every render: the handlers close over the latest thread

  const me = inbox?.me || (user ? { id: user.id, firstName: user.firstName, lastName: user.lastName } : null)
  const threads = inbox?.threads || []
  const title = ownOnly ? 'My Inbox' : view.startsWith('teammate:') ? (inbox?.team.find(u => `teammate:${u.id}` === view)?.firstName || 'Teammate') : VIEW_TITLE[view] || 'Inbox'
  const empty = query ? 'Nothing matches.' : ownOnly ? 'Nothing open with your customers. Email one from their custom order and the conversation shows up here.' : view.startsWith('teammate:') ? 'Nothing open for them.' : EMPTY[view] || 'Nothing here.'

  return (
    <div className={pageShell}>
      {confirmModal}
      <div className="px-3 md:px-5 w-full flex flex-col h-full">
        {/* The phone header. While a conversation is open it steps aside; the conversation has its own bar. */}
        {!thread && (
          <PageHeader
            title="Support"
            subtitle={`${title} · ${threads.length}`}
            pill={inbox && !ownOnly ? `${inbox.counts.all ?? threads.length} open` : undefined}
            control={ownOnly ? undefined : (
              <select value={view} onChange={e => setView(e.target.value as InboxView)} className="text-xs font-medium bg-white border border-border-gray rounded-full pl-3 pr-7 py-1.5 appearance-none">
                {Object.entries(VIEW_TITLE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                {inbox?.team.map(u => <option key={u.id} value={`teammate:${u.id}`}>{u.firstName}</option>)}
              </select>
            )}
          />
        )}
        <div className="pt-4 md:pt-5 pb-3 hidden md:flex items-center justify-between gap-4 flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <img src="/trackstar-stars-transparent.png" alt="Trackstar" className="h-7 md:h-8 w-auto shrink-0 object-contain" />
            <h1 className="text-2xl md:text-[28px] font-bold text-off-black leading-none">Support</h1>
            {loading && <Loader2 className="w-4 h-4 animate-spin text-off-black/30" />}
          </div>
          <div className="flex-1 flex items-center justify-end gap-2 md:gap-3 min-w-0">
            <div className="relative flex-1 max-w-[760px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-off-black/40" />
              <input type="text" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search conversations" className="w-full pl-9 pr-8 py-2 bg-white border border-border-gray rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-off-black/10 focus:border-off-black/30" />
              {query && <button onClick={() => setQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-off-black/40 hover:text-off-black"><X className="w-3.5 h-3.5" /></button>}
            </div>
            {/* The views, as a menu, where the column does not fit. */}
            {!ownOnly && <select value={view} onChange={e => setView(e.target.value as InboxView)} className="lg:hidden text-sm bg-white border border-border-gray rounded-md px-2 py-2">
              {Object.entries(VIEW_TITLE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              {inbox?.team.map(u => <option key={u.id} value={`teammate:${u.id}`}>{u.firstName}</option>)}
            </select>}
            <button onClick={() => hideKind(!kindHidden)} className={`${btnGhost} hidden md:inline-flex`} title={kindHidden ? 'Show the kind words from customers' : 'Hide the kind words from customers'} aria-pressed={!kindHidden}><Heart className={`w-4 h-4 ${kindHidden ? '' : 'text-pink-500'}`} fill={kindHidden ? 'none' : 'currentColor'} /></button>
            <button onClick={() => setKeysOpen(v => !v)} className={`${btnGhost} hidden md:inline-flex`} title="Keyboard shortcuts (?)"><Keyboard className="w-4 h-4" /></button>
            <button onClick={refresh} disabled={syncing} className={btnSecondary} title={ownOnly ? 'Check for new replies' : 'Check the mailbox now'}><RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} /><span className="hidden md:inline">Refresh</span></button>
            {status?.connected && <span className="hidden xl:inline-flex items-center gap-1.5 text-xs text-off-black/50"><Mail className="w-3.5 h-3.5" />{status.email}</span>}
          </div>
        </div>

        <div className="hidden md:block flex-shrink-0"><KindStrip hidden={kindHidden} onHide={() => hideKind(true)} onOpen={openThread} /></div>

        {status && !status.connected && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 mb-3 text-sm text-amber-800 flex-shrink-0">
            <span><Mail className="w-4 h-4 inline mr-1.5 -mt-0.5" />{isAdmin ? `Connect ${status.expectedEmail} to start reading the inbox here.` : 'The support mailbox is not connected yet. Ask an admin.'}</span>
            {isAdmin && status.configured && <a href={supportApi.connectUrl} className={btnSecondary}>Connect mailbox</a>}
          </div>
        )}
        {inboxError && (
          <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-2.5 mb-3 text-sm text-red-800 flex-shrink-0">Could not read the inbox: {inboxError}</div>
        )}

        <section className="flex-1 min-h-0 pb-3">
          <div className="h-full bg-white border border-border-gray rounded-lg shadow-sm overflow-hidden flex flex-col lg:flex-row">
            <ViewsColumn view={view} counts={inbox?.counts || null} team={inbox?.team || []} me={me} onView={v => { setView(v); setSelectedId(null); setThread(null) }} onMacros={() => setMacrosOpen(true)} onSettings={() => setSettingsOpen(true)} onRequestFeature={() => setFeatureOpen(true)} onHours={can('hours') ? () => setHoursOpen(true) : undefined} onHelp={() => setHelpOpen(true)} ownOnly={ownOnly} />
            <HoursModal open={hoursOpen} onClose={() => setHoursOpen(false)} />
            {/* On the phone the list and the conversation take turns: the list until one is picked, then the conversation alone. */}
            <div className={`${thread ? 'hidden lg:contents' : 'contents'}`}>
            <ConversationList title={title} threads={threads} selectedId={selectedId} onSelect={openThread} loading={loading && !inbox} emptyLabel={empty} sort={sort} onSort={setSort} width={wide ? listCol.width : undefined} />
            </div>
            <ResizeHandle onDrag={listCol.by} onReset={listCol.reset} />
            {thread && me ? (
              <div className="flex-1 min-w-0 flex flex-col min-h-0">
              <div className="lg:hidden flex items-center gap-2 px-2 py-2 border-b border-border-gray bg-white shrink-0">
                <button onClick={() => { setSelectedId(null); setThread(null) }} className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-sm font-medium text-off-black hover:bg-subtle-gray"><ChevronLeft className="w-4 h-4" /> Inbox</button>
                <span className="flex-1 min-w-0 text-sm font-medium text-off-black truncate">{thread.subject}</span>
                <button onClick={() => setDrawerOpen(true)} className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-border-gray text-sm font-medium text-off-black hover:bg-subtle-gray" title="The customer, their orders and the quick actions">
                  <PanelRight className="w-4 h-4" /><span className="hidden sm:inline">Customer &amp; actions</span>
                </button>
              </div>
              <Conversation
                key={thread.id} thread={thread} team={inbox?.team || []} me={me} isAdmin={isAdmin} busy={busy} macros={macros} expectedHandle={instagram?.expectedHandle}
                onAssign={assign} onStatus={setStatusOf} onSnooze={snooze} onMarkUnread={markUnread}
                onReply={reply} onNote={addNote} onDeleteNote={deleteNote} onRedraft={redraft} onMerge={ids => { merge(ids) }} merging={merging} onUseMacro={id => { supportApi.useMacro(id).catch(() => {}) }} onRefresh={() => { if (thread) { refreshThread(thread.id); loadInbox(true) } }}
                replyRef={replyRef} noteRef={noteRef} insertRef={insertRef} attachRef={attachRef}
              />
              </div>
            ) : (
              <div className="flex-1 min-w-0 hidden lg:flex items-center justify-center min-h-[320px] bg-[#fcfcfc]">
                {threadLoading ? <Loader2 className="w-6 h-6 animate-spin text-off-black/30" /> : (
                  <div className="text-center max-w-[40ch] px-6">
                    <Inbox className="w-8 h-8 mx-auto text-off-black/25 mb-2" />
                    <div className="text-lg font-semibold text-off-black">{threads.length ? 'Pick a conversation' : (view === 'all' && inbox?.counts.all === 0 ? 'Inbox zero' : 'Nothing here')}</div>
                    <p className="text-sm text-off-black/55 mt-1">{threads.length ? <>Use <kbd className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1.5 mx-0.5 rounded-md border border-border-gray border-b-2 bg-white text-xs font-semibold text-off-black/70 font-sans align-middle">J</kbd> and <kbd className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1.5 mx-0.5 rounded-md border border-border-gray border-b-2 bg-white text-xs font-semibold text-off-black/70 font-sans align-middle">K</kbd> to move through the list.</> : empty}</p>
                  </div>
                )}
              </div>
            )}
            <ResizeHandle onDrag={dx => detailsCol.by(-dx)} onReset={detailsCol.reset} />
            <Details
              width={wide ? detailsCol.width : undefined}
              thread={thread} tagSuggestions={inbox?.tagSuggestions || []} onOpenThread={openThread} onMerge={ids => { merge(ids) }} merging={merging}
              onPriority={setPriority} onTags={setTags}
              filters={filters} onFiltersChanged={() => { loadFilters(); loadInbox(true); if (selectedId) refreshThread(selectedId) }}
              onInsert={t => insertRef.current?.(t)} onAttach={m => attachRef.current?.(m)} onChanged={() => { if (selectedId) refreshThread(selectedId); loadInbox(true) }}
            />
          </div>
        </section>
      </div>

      {drawerOpen && thread && (
        <div className="lg:hidden fixed inset-0 z-40 flex justify-end">
          <button aria-label="Close" onClick={() => setDrawerOpen(false)} className="absolute inset-0 bg-black/25" />
          <div className="relative h-full w-[min(380px,92vw)] bg-white shadow-[0_8px_30px_rgba(0,0,0,0.18)] flex flex-col">
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-border-gray shrink-0">
              <span className="text-sm font-semibold text-off-black">Customer &amp; actions</span>
              <button onClick={() => setDrawerOpen(false)} className="p-1.5 rounded-md text-off-black/55 hover:text-off-black hover:bg-subtle-gray" title="Close (Esc)"><X className="w-4 h-4" /></button>
            </div>
            <div className="flex-1 min-h-0">
              <Details drawer
                thread={thread} tagSuggestions={inbox?.tagSuggestions || []} onOpenThread={id => { setDrawerOpen(false); openThread(id) }} onMerge={ids => { merge(ids) }} merging={merging}
                onPriority={setPriority} onTags={setTags}
                filters={filters} onFiltersChanged={() => { loadFilters(); loadInbox(true); if (selectedId) refreshThread(selectedId) }}
                onInsert={t => { insertRef.current?.(t); setDrawerOpen(false) }} onAttach={m => { attachRef.current?.(m); setDrawerOpen(false) }} onChanged={() => { if (selectedId) refreshThread(selectedId); loadInbox(true) }}
              />
            </div>
          </div>
        </div>
      )}
      {helpOpen && <HelpCenter thread={thread} rep={me?.firstName || null} onUseReply={t => insertRef.current?.(t)} onOpenThread={openThread} onClose={() => setHelpOpen(false)} />}
      {macrosOpen && <MacrosModal macros={macros} onChanged={loadMacros} onClose={() => setMacrosOpen(false)} />}
      {featureOpen && <RequestFeatureModal onClose={() => setFeatureOpen(false)} />}
      {settingsOpen && <SettingsModal team={inbox?.team || []} unassignedCount={inbox?.counts.unassigned || 0} status={status} instagram={instagram} isAdmin={isAdmin} filters={filters} onChanged={() => { loadStatus(); loadFilters(); loadInbox(true) }} onClose={() => setSettingsOpen(false)} />}
      {keysOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => setKeysOpen(false)}>
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md p-5" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <div className="text-base font-semibold text-off-black">Keyboard shortcuts</div>
              <button onClick={() => setKeysOpen(false)} className={btnGhost}><X className="w-4 h-4" /></button>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              {SHORTCUTS.map(([k, v]) => <div key={k} className="contents"><dt><kbd className="px-1.5 py-0.5 rounded border border-border-gray bg-subtle-gray text-xs font-mono">{k}</kbd></dt><dd className="text-off-black/70">{v}</dd></div>)}
            </dl>
          </div>
        </div>
      )}
    </div>
  )
}
