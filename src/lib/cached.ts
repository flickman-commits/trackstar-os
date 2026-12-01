/**
 * The saved-copy layer every panel reads through.
 *
 * A page that has been seen shows again at once from the copy kept here, and
 * asks the server behind it; the page says "updating" while it does, and the
 * new numbers replace the old when they land. Nothing waits on a spinner for
 * something this tab already has.
 *
 *   const { data, error, loading, updating, reload, setData } =
 *     useCached(['finance', 'payouts', month], () => financeApi.payoutsMonth(month))
 *
 * Keys start with the panel's name, which is also the first part of its API
 * path (/api/finance/... -> 'finance'). A save through apiFetch marks that
 * panel's copies out of date (src/lib/api.ts), so whatever is on screen is
 * read again and whatever is not is read again when it is next opened. A
 * write never shows a number from before it.
 *
 * Copies live in memory for the life of the tab. Nothing here is written to
 * the browser's storage.
 */
import { useCallback } from 'react'
import { QueryClient, keepPreviousData, useQuery } from '@tanstack/react-query'

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Shown from the copy at once; asked again when it is older than this.
      staleTime: 30_000,
      // Kept for the working day, so last month is still there after lunch.
      gcTime: 8 * 3_600_000,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      retry: 1,
    },
  },
})

export type Cached<T> = {
  data: T | null
  error: string | null
  /** Nothing to show yet: the first read of this key. */
  loading: boolean
  /** Showing a copy while the server is asked again. */
  updating: boolean
  /** With keep: what is on screen belongs to the key before this one. */
  showingLast: boolean
  /** Ask the server now. Resolves when the answer is in. */
  reload: () => Promise<void>
  /** Put a server answer (say, what a save returned) straight into the copy. */
  setData: (next: T | ((prev: T | null) => T)) => void
}

type Options = {
  /** How long a copy counts as current (ms). A closed month can say Infinity. */
  staleMs?: number
  /** Ask again this often while the page is open and visible (ms). */
  pollMs?: number
  /** While a new key loads for the first time, leave the last key's answer on screen (lists, and pages whose answer names its own period). */
  keep?: boolean
  /** false holds the read back (a modal not open yet, a key not known yet). */
  enabled?: boolean
}

export function useCached<T>(key: readonly unknown[], fetcher: () => Promise<T>, opts: Options = {}): Cached<T> {
  const q = useQuery<T, Error>({
    queryKey: key,
    queryFn: fetcher,
    staleTime: opts.staleMs,
    refetchInterval: opts.pollMs,
    enabled: opts.enabled,
    placeholderData: opts.keep ? keepPreviousData : undefined,
  }, queryClient)
  // The key's parts are the identity; the array itself is new every render.
  const id = JSON.stringify(key)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback(async () => { await queryClient.refetchQueries({ queryKey: key, exact: true }) }, [id])
  const setData = useCallback((next: T | ((prev: T | null) => T)) => {
    queryClient.setQueryData<T>(key, prev => (typeof next === 'function' ? (next as (p: T | null) => T)(prev ?? null) : next))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])
  return {
    data: q.data ?? null,
    // A failed refresh behind a good copy keeps the copy and stays quiet.
    error: q.data === undefined && q.error ? q.error.message : null,
    loading: q.data === undefined && q.isFetching,
    updating: q.data !== undefined && q.isFetching,
    showingLast: q.isPlaceholderData,
    reload,
    setData,
  }
}

/** Read something before it is asked for (the month either side, the next tab), so it opens at once. */
export function prefetch<T>(key: readonly unknown[], fetcher: () => Promise<T>, staleMs = 30_000) {
  queryClient.prefetchQuery({ queryKey: key, queryFn: fetcher, staleTime: staleMs }).catch(() => {})
}

/** Mark every copy under a panel (or a narrower key) out of date. */
export function markStale(...key: unknown[]) {
  return queryClient.invalidateQueries({ queryKey: key })
}

/** Signing out: nothing of the last person's stays in the tab. */
export function forgetAll() { queryClient.clear() }
