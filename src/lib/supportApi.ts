/**
 * Typed client for /api/support/*. One place that knows the URLs and the
 * shapes, so the Support screens never touch fetch or JSON directly.
 */
import { apiFetch } from '@/lib/api'
import type { Address, DamageReport, SenderFilter, BackfillResult, InboxPayload, InboxSort, InboxView, InstagramBackfillResult, InstagramStatus, Macro, MailboxStatus, Mockup, Note, SyncResult, ThreadDetail, ThreadRow, ThreadStatus, RoutingRules } from '@/types/support'

const API_BASE = import.meta.env.VITE_API_URL || ''

export class SupportApiError extends Error {
  code?: string
  constructor(message: string, code?: string) { super(message); this.code = code }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(`${API_BASE}${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) } })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const d = data as { error?: string; code?: string }
    throw new SupportApiError(d.error || `Request failed (${res.status})`, d.code)
  }
  return data as T
}
const post = <T,>(path: string, body: unknown) => request<T>(path, { method: 'POST', body: JSON.stringify(body) })
const act = <T,>(id: string, action: string, extra: Record<string, unknown> = {}) => post<T>('/api/support/thread', { id, action, ...extra })

/**
 * A fresh key for one press of a button that moves money or changes an
 * order. Made when the confirm step opens and sent with the request, so a
 * double click or a retry of the same press is refused by the server
 * instead of running twice. A new press gets a new key.
 */
export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/** A Support conversation with an order's customer, as the order view lists it. */
export interface OrderConversation { id: string; subject: string; status: ThreadStatus; snippet: string; lastMessageAt: string; snoozed: boolean; channel: string; assignee: string | null; messageCount?: number; last?: 'us' | 'customer' | null; bounced?: boolean; waiting?: boolean }

/** A saved playbook version: an edit, a taught lesson, a reset, a restore, or the weekly review. */
export type PlaybookVersion = { id: string; source: 'edit' | 'lesson' | 'reset' | 'weekly' | 'restore'; summary: string | null; createdAt: string }
/** One change the weekly review proposes: exact edits to the playbook, approved or denied by itself (playbookReview.js). */
export type PlaybookChange = { id: string; what: string; why: string; edits: { old: string; new: string }[]; warnings: string[]; status: 'pending' | 'approved' | 'denied' }
export type PlaybookReview = { status: 'proposal' | 'unchanged' | 'skipped'; reason: string | null; at?: string; line: string | null; changes: PlaybookChange[] }
type PlaybookSaved = { playbook: { text: string; edited: boolean }; playbookVersions?: PlaybookVersion[] }

/** The automatic "we got your message" to new email conversations (autoReply.js). */
export type AutoReply = { enabled: boolean; text: string }
/** A customer's kind words, for the strip across the top of Support (server/domain/support/kindWords.js). */
export type KindWord = { id: string; messageId: string; threadId: string; quote: string; name: string; saidAt: string; markedById: string | null; markedByName: string }

export type TeachRule = { line: string; text: string; author: string | null; date: string | null }

export const supportApi = {
  status: () => request<MailboxStatus>('/api/support/gmail?action=status'),
  // TrackstarOS's "Email customer": a new conversation about one order.
  orderConversations: (orderId: string, all = false) => request<{ threads: OrderConversation[]; mockups?: Mockup[]; shipTo?: Address | null }>(`/api/support/compose?orderId=${encodeURIComponent(orderId)}${all ? '&all=1' : ''}`),
  // A place to PUT one attachment from the rep's computer; the reply names it by ref.
  // The newest mockups for these order rows (after a re-render): api/_routes/support/thread.js, action mockups.
  mockups: (threadId: string, orderIds: string[]) => post<{ mockups: Mockup[] }>('/api/support/thread', { id: threadId, action: 'mockups', orderIds }),
  uploadSlot: (filename: string, contentType: string, size: number) => post<{ ref: string; uploadUrl: string; filename: string }>('/api/support/upload', { filename, contentType, size }),
  kindWords: (threadId?: string) => request<{ kind: KindWord[] }>(`/api/support/kind${threadId ? `?threadId=${encodeURIComponent(threadId)}` : ''}`),
  markKind: (messageId: string, quote: string) => post<{ kind: KindWord }>('/api/support/kind', { messageId, quote }),
  unmarkKind: (messageId: string) => post<{ removed: boolean }>('/api/support/kind', { messageId, remove: true }),
  hallOfFameCard: (orderId: string) => post<{ card: { code: string; last4: string; customerAssigned: boolean; already: boolean } }>('/api/support/hall-of-fame', { orderId }),
  emailCustomer: (orderId: string, subject: string, text: string, mockupRef?: string | null, waiting = true) => post<{ threadId: string; to: string; subject: string; held?: boolean }>('/api/support/compose', { orderId, subject, text, mockupRef: mockupRef || undefined, waiting }),
  connectUrl: `${API_BASE}/api/support/gmail?action=connect`,
  disconnect: () => post<{ success: boolean }>('/api/support/gmail', { action: 'disconnect' }),
  sync: () => post<SyncResult>('/api/support/sync', {}),
  backfill: () => post<BackfillResult>('/api/support/backfill', {}),
  // Instagram: the @trackstar_art connection. DMs arrive by webhook; there is no sync to call.
  instagramStatus: () => request<InstagramStatus>('/api/support/instagram?action=status'),
  instagramConnectUrl: `${API_BASE}/api/support/instagram?action=connect`,
  instagramToken: (accessToken: string) => post<{ success: boolean; username: string }>('/api/support/instagram', { action: 'token', accessToken }),
  instagramBackfill: () => post<InstagramBackfillResult>('/api/support/instagram', { action: 'backfill' }),
  instagramDisconnect: () => post<{ success: boolean }>('/api/support/instagram', { action: 'disconnect' }),
  inbox: (view: InboxView, sort: InboxSort, q = '') => request<InboxPayload>(`/api/support/threads?view=${encodeURIComponent(view)}&sort=${sort}&q=${encodeURIComponent(q)}`),
  thread: (id: string) => request<ThreadDetail>(`/api/support/thread?id=${encodeURIComponent(id)}`),
  /** Read ahead: the same answer, without marking the conversation read. */
  threadPeek: (id: string) => request<ThreadDetail>(`/api/support/thread?id=${encodeURIComponent(id)}&peek=1`),
  assign: (id: string, assigneeId: string | null) => act<ThreadRow>(id, 'assign', { assigneeId }),
  setStatus: (id: string, status: ThreadStatus, restore = false) => act<ThreadRow>(id, 'status', { status, ...(restore ? { restore: true } : {}) }),
  snooze: (id: string, until: string | null) => act<ThreadRow>(id, 'snooze', { until }),
  setPriority: (id: string, priority: boolean) => act<ThreadRow>(id, 'priority', { priority }),
  setDamage: (id: string, damaged: boolean) => act<{ damage: DamageReport }>(id, 'damage', { damaged }),
  setTags: (id: string, tags: string[]) => act<ThreadRow>(id, 'tags', { tags }),
  addNote: (id: string, body: string, mentions: string[]) => act<Note>(id, 'note', { body, mentions }),
  deleteNote: (id: string, noteId: string) => act<{ id: string }>(id, 'deleteNote', { noteId }),
  markUnread: (id: string) => act<{ ok: boolean }>(id, 'unread'),
  reply: (id: string, text: string, close = false, attachments: string[] = []) => post<ThreadDetail>('/api/support/reply', { id, text, close, attachments }),
  settings: () => request<{ defaultAssigneeId: string | null; playbook?: { text: string; edited: boolean; updatedAt: string | null }; playbookVersions?: PlaybookVersion[]; forwarders?: string[]; routing?: RoutingRules; draftModel?: string; draftModels?: { id: string; label: string; note: string }[]; draftModelPinned?: boolean; autoReply?: AutoReply }>('/api/support/settings'),
  saveDraftModel: (model: string) => post<{ draftModel: string }>('/api/support/settings', { action: 'draftModel', model }),
  saveAutoReply: (r: AutoReply) => post<{ autoReply: AutoReply }>('/api/support/settings', { action: 'autoReply', enabled: r.enabled, text: r.text }),
  saveRouting: (routing: RoutingRules, applyToOpen = false) => post<{ routing: RoutingRules; assigned: number }>('/api/support/settings', { action: 'routing', routing, applyToOpen }),
  saveForwarders: (emails: string[]) => post<{ forwarders: string[] }>('/api/support/settings', { action: 'forwarders', emails }),
  savePlaybook: (text: string) => post<PlaybookSaved>('/api/support/settings', { action: 'playbook', text }),
  resetPlaybook: () => post<PlaybookSaved>('/api/support/settings', { action: 'playbookReset' }),
  restorePlaybook: (versionId: string) => post<PlaybookSaved>('/api/support/settings', { action: 'playbookRestore', versionId }),
  heldPlaybookReview: () => post<{ review: PlaybookReview | null }>('/api/support/playbook-review', { action: 'held' }),
  previewPlaybookReview: () => post<PlaybookReview>('/api/support/playbook-review', { action: 'preview' }),
  decidePlaybookChange: (id: string, decision: 'approve' | 'deny') => post<{ review: PlaybookReview; playbook: { text: string; edited: boolean } | null; playbookVersions?: PlaybookVersion[] }>('/api/support/playbook-review', { action: 'decide', id, decision }),
  /** Turn a correction to a draft into playbook rules, then save the approved ones. */
  proposeLessons: (noteId: string, feedback: string) => post<{ lessons: string[] }>('/api/support/teach', { action: 'propose', noteId, feedback }),
  saveLessons: (lessons: string[]) => post<{ playbook: { text: string; edited: boolean } }>('/api/support/teach', { action: 'save', lessons }),
  /** Rules for Claude (the playbook's Lessons from the team), written by anyone on Support. */
  rules: () => post<{ rules: TeachRule[] }>('/api/support/teach', { action: 'list' }),
  addRule: (text: string) => post<{ rules: TeachRule[] }>('/api/support/teach', { action: 'add', text }),
  removeRule: (line: string) => post<{ rules: TeachRule[] }>('/api/support/teach', { action: 'remove', line }),
  redraft: (id: string, instruction: string) => act<Note>(id, 'redraft', { instruction }),
  setProposal: (id: string, noteId: string, proposalId: string, status: 'done' | 'dismissed') => act<Note>(id, 'proposal', { noteId, proposalId, status }),
  merge: (id: string, sourceIds: string[]) => act<ThreadDetail>(id, 'merge', { sourceIds }),
  // Attach an order to this customer by its number, for when they ordered under another email.
  linkOrder: (id: string, number: string, confirmed = false) => act<ThreadDetail>(id, 'linkOrder', { number, confirmed }),
  notWaiting: (id: string) => act<unknown>(id, 'notWaiting'),
  unlinkOrder: (id: string, number: string) => act<ThreadDetail>(id, 'unlinkOrder', { number }),
  saveSettings: (defaultAssigneeId: string | null, applyToOpen = false) => post<{ defaultAssigneeId: string | null; assigned: number }>('/api/support/settings', { defaultAssigneeId, applyToOpen }),
  filters: () => request<{ filters: SenderFilter[] }>('/api/support/filters'),
  addFilter: (pattern: string) => post<{ pattern: string; filed: number; filters: SenderFilter[] }>('/api/support/filters', { action: 'add', pattern }),
  removeFilter: (pattern: string) => post<{ pattern: string; restored: number; filters: SenderFilter[] }>('/api/support/filters', { action: 'remove', pattern }),
  macros: () => request<{ macros: Macro[] }>('/api/support/macros'),
  /** The quick actions beside a conversation (server/domain/support/actions.js). */
  action: <T = Record<string, unknown>,>(action: string, body: Record<string, unknown>) => post<T>('/api/support/actions', { action, ...body }),
  // A new Artelo order (reprint or replacement): 'prep' then 'create'.
  arteloOrder: <T = Record<string, unknown>,>(body: Record<string, unknown>) => post<T>('/api/support/artelo', body),
  saveMacro: (m: { id?: string; name: string; shortcut?: string; body: string }) => post<Macro>('/api/support/macros', { action: 'save', ...m }),
  deleteMacro: (id: string) => post<{ id: string }>('/api/support/macros', { action: 'delete', id }),
  useMacro: (id: string) => post<{ ok: boolean }>('/api/support/macros', { action: 'use', id }),
}
