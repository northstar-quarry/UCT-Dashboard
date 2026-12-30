// The Custom-Period Sort reads, ONE place for the period dialog (which starts the ranking while the member is still
// choosing) and the results table (which then finds it already there, or already on its way: the same SWR keys).
import useMobileSWR from '../../../hooks/useMobileSWR'
import { sectionFetcher } from '../../../components/research/sections/sectionFetch'
import { periodSortUrl } from './captures/periodsortCapture'

// TERM-033: a failed read THROWS (sectionFetcher). It used to resolve to `null`, which the table read as "Loading…"
// forever. A 402 stays an absent answer.
const fetcher = (url) => sectionFetcher(url).then((d) => (d?.paywalled ? null : d))

// A request already waits for a build on the server (scan_period _PERIOD_WAIT_S), so "computing" is asked again almost at
// once. A finished ranking is fixed for its two dates (the live columns stream on their own), so it is re-read only as
// often as the server rebuilds one: each read is a few thousand rows.
export const COMPUTING_POLL_MS = 700
export const READY_POLL_MS = 300_000
const FAILED_POLL_MS = 3_000
const OPTS = Object.freeze({
  refreshInterval: (d) => (d === undefined ? FAILED_POLL_MS : d?.status === 'computing' ? COMPUTING_POLL_MS : READY_POLL_MS),
  dedupingInterval: 500,
  revalidateOnFocus: false,
  revalidateIfStale: false,
  keepPreviousData: false,
})

/** Every US common stock over [start, end] (YYYYMMDD); null dates read nothing. */
export const usePeriodStocks = (start, end) => useMobileSWR(start && end ? periodSortUrl({ start, end }) : null, fetcher, OPTS)

/** The themes, sectors or industries over [start, end]; no `group` reads nothing. */
export const usePeriodGroups = (start, end, group) => useMobileSWR(group && start && end ? periodSortUrl({ start, end, group }) : null, fetcher, OPTS)
