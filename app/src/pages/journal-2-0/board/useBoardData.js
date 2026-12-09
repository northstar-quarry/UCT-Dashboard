// What a board's widgets show: ONE request for the whole board (`POST /widget-definitions/board`),
// asked again when the board's widgets, date range, account or filter bar change, and whenever the
// journal's data changes (the key sits under `/api/j2/analytics`, which `invalidateJournal` names).
// The last answer stays on screen while the next one loads, so a widget never blanks.
import { useMemo } from 'react'
import useSWR from 'swr'
import { runBoard, failureText } from '../lib/builtWidgets'
import { cardFor } from './widgetRegistry'

export const BOARD_DATA_KEY = '/api/j2/analytics/board'
const NONE = Object.freeze({})

async function load([, body]) {
  const cards = JSON.parse(body)
  if (!cards.length) return {}
  const got = await runBoard(cards)
  if (!got.ok) {
    const err = new Error(failureText(got.code, got.message) || 'Could not load this board.')
    err.code = got.code
    throw err
  }
  const out = {}
  for (const c of Array.isArray(got.data.cards) ? got.data.cards : []) {
    if (c && typeof c.key === 'string') out[c.key] = c
  }
  return out
}

// `view` = { range, accountId, scope }. Returns `{ cards: { [widgetId]: {payload} | {code, message} },
// loading, error, refresh }`.
export default function useBoardData(widgets, view, enabled = true) {
  const body = useMemo(() => JSON.stringify((widgets || []).map(w => cardFor(w, view)).filter(Boolean)), [widgets, view])
  const { data, error, isLoading, isValidating, mutate } = useSWR(enabled ? [BOARD_DATA_KEY, body] : null, load, {
    keepPreviousData: true, revalidateOnFocus: true, dedupingInterval: 1000, shouldRetryOnError: false,
  })
  return { cards: data || NONE, loading: isLoading, refreshing: isValidating, error: error || null, refresh: mutate }
}
