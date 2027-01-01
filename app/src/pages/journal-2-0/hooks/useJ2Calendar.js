/** Journal 2.0 — calendar aggregation feed. SWR-backed, auth-guarded. */

import { useMemo } from 'react'
import useSWR from 'swr'
import { weekDays } from '../lib/weeks'

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  })

const OPTS = { revalidateOnFocus: false, shouldRetryOnError: false }

/** One address of the calendar feed. Every value is encoded exactly ONCE (URLSearchParams): the A6 codec already
 *  member-encodes a list (a comma in a setup rides the wire as `%2C`), and a manual concat would encode it twice. */
function addressOf(period, { accountId, basis, scopeParams }) {
  const params = new URLSearchParams()
  const all = { ...period, account_id: accountId, basis, ...scopeParams }
  for (const [k, v] of Object.entries(all)) {
    if (v == null || v === '' || v === 0) continue
    params.set(k, String(v))
  }
  return `/api/j2/calendar?${params.toString()}`
}

/** A week's days out of the months it is in, and their sums. On the account's balance `days` are the days that have one; a trade closed
 *  on another day is in `closedDays`, and counts as it does in the month's own totals. A day whose trades had no R sends null: the week
 *  is the R of the others, and null too when there are none. */
function weekOut(months, dates) {
  const within = (list) => list.filter((d) => dates.includes(d.date))
  const days = within(months.flatMap((m) => m.days || []))
  const closed = within(months.flatMap((m) => m.closedDays || m.days || []))
  const sum = (k, list = closed) => list.reduce((n, d) => n + (Number(d[k]) || 0), 0)
  const [winners, losers] = [sum('winners'), sum('losers')]
  const noR = sum('tradeCount') > 0 && !closed.some((d) => d.tradeCount > 0 && d.rSum != null)
  return {
    basis: months[0].basis,
    days,
    notedDays: months.flatMap((m) => m.notedDays || []).filter((d) => dates.includes(d)),
    totals: {
      netPnlDollar: sum('pnlDollar', days), tradeCount: sum('tradeCount'), winners, losers,
      winRate: winners + losers > 0 ? winners / (winners + losers) : null, rSum: noR ? null : sum('rSum'),
    },
  }
}

/**
 * @param {Object} opts
 * @param {'year'|'month'|'week'} opts.view
 * @param {number} opts.year
 * @param {number} [opts.month]
 * @param {number} [opts.week]  - lib/weeks.js weekOf: Sunday to Saturday. The feed's own weeks start on Monday, so a week
 *   is read from the one or two months it is in.
 * @param {string|null} [opts.accountId]
 * @param {'closed'|'account'} [opts.basis]  - P&L basis (account-balance is broker-only)
 * @param {Object} [opts.scopeParams] - NON-date global Scope facets in snake_case
 *   (`account_id` / `symbol` / `sides` / `setups` / `tags`) from
 *   `useScope().apiParams` with `date_from`/`date_to` OMITTED. The calendar
 *   navigates its OWN dates via view/year/month/week, so the Scope date facet
 *   does NOT apply here — the caller strips it before passing.
 */
export default function useJ2Calendar({ view, year, month, week, accountId, basis, scopeParams } = {}) {
  const inWeek = view === 'week' && !!year && !!week
  const dates = inWeek ? weekDays(year, week) : null
  const rest = { accountId, basis, scopeParams }
  const monthOf = (date) => addressOf({ view: 'month', year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) }, rest)
  const key = !view || !year ? null : dates ? monthOf(dates[0]) : addressOf({ view, year, month, week }, rest)
  const nextKey = dates && dates[6].slice(0, 7) !== dates[0].slice(0, 7) ? monthOf(dates[6]) : null

  const one = useSWR(key, fetcher, OPTS)
  const two = useSWR(nextKey, fetcher, OPTS)
  const data = useMemo(() => {
    if (!inWeek) return one.data
    if (!one.data || (nextKey && !two.data)) return undefined
    return weekOut(nextKey ? [one.data, two.data] : [one.data], weekDays(year, week))
  }, [inWeek, year, week, nextKey, one.data, two.data])
  const error = one.error || (nextKey ? two.error : undefined)
  const notedDays = data?.notedDays
  const noted = useMemo(() => new Set(notedDays), [notedDays])

  return {
    days: data?.days ?? NO_DAYS,
    noted,      // every day of the period with a note, also one without a trade: that has no line in `days`
    totals: data?.totals ?? null,
    basis: data?.basis ?? basis,
    view: data?.view ?? view,
    year: data?.year ?? year,
    month: data?.month ?? month,
    week: data?.week ?? week,
    isLoading: one.isLoading || (!!nextKey && two.isLoading),
    error,
    // the read failed and there is nothing to show (an earlier good read stays on screen through a failed refresh)
    failed: !!error && data === undefined,
    refresh: () => Promise.all([one.mutate(), nextKey ? two.mutate() : null]),
  }
}
const NO_DAYS = Object.freeze([])
