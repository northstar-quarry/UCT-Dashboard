/** Journal 2.0 — live-ish option marks for open broker strategies.
 *
 * `brokerCurrentValue` refreshes only at sync (daily), so between syncs the
 * hero's net-liq and "Today" were blind to option day moves. This polls
 * `GET /api/j2/broker/option-marks` (Massive option daily aggs, server-cached)
 * and returns the marks map keyed by strategy id. Consumers fall back to the
 * sync-time brokerCurrentValue for any strategy absent from the map.
 */

import { useMemo } from 'react'
import useMobileSWR from '../../../hooks/useMobileSWR'
import { sessionAt } from '../../../lib/marketClock/sessionCalendar'
import { serverNow } from '../../../lib/serverClock'
import useJ2SelectedAccount from './useJ2SelectedAccount'

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  })

/**
 * The marks as today has them, also for the Portfolio widget, which reads them itself.
 * ⛔ (2027-01-01) No option trades before 9:30. Until then the feed has the last quote of the evening beside that day's close, and the gap between
 * the two counted as a move of today: −$42 for one SPY call (quoted 44.86, last traded at 45.28).
 */
export function useMarksOfToday(marks) {
  const early = sessionAt(serverNow()) === 'pre'
  return useMemo(() => (early && marks ? Object.fromEntries(Object.entries(marks).map(([id, m]) => [id, { ...m, prevCloseValue: m.currentValue }])) : marks || null), [early, marks])
}

/**
 * @param {object} [opts]
 * @param {boolean} [opts.enabled=true] pass false when there are no open
 *   option strategies — skips the request entirely.
 */
export default function useJ2OptionMarks(opts = {}) {
  const { enabled = true } = opts
  const { accountId } = useJ2SelectedAccount()
  const params = new URLSearchParams()
  if (accountId) params.set('account_id', accountId)
  const qs = params.toString()
  const url = enabled
    ? (qs ? `/api/j2/broker/option-marks?${qs}` : '/api/j2/broker/option-marks')
    : null

  const { data, error, isLoading } = useMobileSWR(url, fetcher, {
    refreshInterval: 15000,
    marketHoursOnly: true,
    revalidateOnFocus: true,      // like the accounts: a computer opened at 9:30 PM had the morning's prices beside them for minutes
  })

  return {
    marks: useMarksOfToday(data?.marks),
    isLoading,
    isError: !!error,
  }
}
