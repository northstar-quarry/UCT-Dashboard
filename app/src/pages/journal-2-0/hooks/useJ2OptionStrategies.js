/** Journal 2.0 — option strategies fetch hook (SWR). Account-scoped. */

import { useMemo } from 'react'
import useMobileSWR from '../../../hooks/useMobileSWR'
import useJ2SelectedAccount from './useJ2SelectedAccount'

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  })

const NONE = []

/**
 * Hook for fetching option strategies.
 * @param {object} [opts]
 * @param {'open'|'ended'|'closed'|'expired'|'assigned'|'rolled'} [opts.status] - filter by status. ⛔ 'closed' is only what was sold or
 *   bought back; 'ended' is every one that is over, however it ended. The trade log asked for 'closed', so an option that expired was in
 *   the calendar's day and not in the log (2026-12-28).
 * @param {boolean} [opts.enabled=true] - false: nothing is asked for
 * @param {string}  [opts.dateFrom] - YYYY-MM-DD inclusive
 * @param {string}  [opts.dateTo]   - YYYY-MM-DD inclusive
 */
export default function useJ2OptionStrategies(opts = {}) {
  const { accountId } = useJ2SelectedAccount()
  const params = new URLSearchParams()
  if (accountId) params.set('account_id', accountId)
  const ended = opts.status === 'ended'      // the server knows each way of ending by itself, not all of them together
  if (opts.status && !ended) params.set('status', opts.status)
  if (opts.dateFrom) params.set('date_from', opts.dateFrom)
  if (opts.dateTo) params.set('date_to', opts.dateTo)
  const qs = params.toString()
  const url = qs ? `/api/j2/options?${qs}` : '/api/j2/options'

  // Live option-P&L cadence: 15s market hours; marketHoursOnly slows it 10x
  // off-hours + pauses on a hidden tab. Mirrors useJ2Positions. (P0 hardening)
  const { data, error, isLoading, mutate } = useMobileSWR(opts.enabled === false ? null : url, fetcher, {
    refreshInterval: 15_000,
    marketHoursOnly: true,
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  })

  const all = data?.strategies ?? NONE
  const strategies = useMemo(() => (ended ? all.filter((s) => s.status !== 'open') : all), [ended, all])

  return {
    strategies,
    isLoading,
    error,
    // the read failed and there is nothing to show (an earlier good read stays on screen through a failed refresh)
    failed: !!error && data === undefined,
    refresh: () => mutate(),
  }
}
