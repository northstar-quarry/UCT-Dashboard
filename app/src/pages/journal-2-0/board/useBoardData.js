// What a board's widgets show: ONE request for the whole board (`POST /widget-definitions/board`),
// asked again when the board's widgets, date range, account or filter bar change, and whenever the
// journal's data changes (the key sits under `/api/j2/analytics`, which `invalidateJournal` names).
// The last answer stays on screen while the next one loads, so a widget never blanks.
import { useMemo } from 'react'
import useSWR from 'swr'
import { runBoard, failureText } from '../lib/builtWidgets'
import { cardsFor } from './widgetRegistry'
import { todayET } from '../lib/tradingDay'

export const BOARD_DATA_KEY = '/api/j2/analytics/board'
const NONE = Object.freeze({})
// What the server takes in one request (widget_engine/run.py BOARD_MAX_CARDS). A board of ordinary widgets is one request;
// a full one that also has a strip, which asks for several, is two.
export const MAX_CARDS = 40

async function load([, body]) {
  const cards = JSON.parse(body)
  if (!cards.length) return {}
  const parts = []
  for (let i = 0; i < cards.length; i += MAX_CARDS) parts.push(cards.slice(i, i + MAX_CARDS))
  return Object.assign({}, ...(await Promise.all(parts.map(ask))))
}
async function ask(cards) {
  const got = await runBoard(cards)
  if (!got.ok) {
    // No status: no answer came. LoadFailed tells that from a refusal by the kind of error.
    const err = new (got.status ? Error : TypeError)(`board: ${got.code}`)
    err.status = got.status          // a server that is being replaced is said once for the whole app (lib/serverGap.js)
    err.reason = failureText(got.code, got.message, { failed: '', offline: '' })       // "Busy right now…"; '' for a plain failure
    throw err
  }
  // `asked`: the plan an answer is for, so a widget changed into another is not drawn with the figures of what it was (cardOf).
  const plans = new Map(cards.filter(c => c.def).map(c => [c.key, JSON.stringify(c.def)]))
  const out = {}
  for (const c of Array.isArray(got.data.cards) ? got.data.cards : []) {
    if (c && typeof c.key === 'string') out[c.key] = plans.has(c.key) ? { ...c, asked: plans.get(c.key) } : c
  }
  return out
}

// `view` = { range, accountId, scope }. Returns `{ cards: { [widgetId]: {payload} | {code, message} },
// loading, error, refresh }`.
export default function useBoardData(widgets, view, enabled = true) {
  // The day is part of what is asked: dates without a last one go on with today, also in a tab that was left open over night.
  const today = todayET()
  const body = useMemo(() => JSON.stringify((widgets || []).flatMap(w => cardsFor(w, { ...view, today }))), [widgets, view, today])
  const { data, error, isLoading, isValidating, mutate } = useSWR(enabled ? [BOARD_DATA_KEY, body] : null, load, {
    keepPreviousData: true, revalidateOnFocus: true, dedupingInterval: 1000, shouldRetryOnError: false,
  })
  return { cards: data || NONE, loading: isLoading, refreshing: isValidating, error: error || null, refresh: mutate }
}
