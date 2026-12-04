/**
 * Every session since 2008 for a set of raw breadth columns — the Lab's one read.
 *
 * `/series` takes at most 8 keys per request, so the keys are split into sorted chunks of 8
 * and the answers merged on date. One SWR entry for the whole set: the same set (in any
 * order) is one cache entry, and a set that grows by one key refetches only through the
 * chunk URLs that changed (each chunk URL is also deduped by the browser cache).
 *
 * Bare SWR with no refresh interval on purpose (see AnaloguesTab's note on the polling rail):
 * the closes change once a day and a remount refetches.
 */
import useSWR from 'swr'
import jsonFetcher from '../../../utils/jsonFetcher'
import { MAX_KEYS } from '../v2/useBreadthSeries'
import { todayET } from '../sessionDates'

export const LAB_FROM = '2008-01-02'
const EMPTY = Object.freeze([])

export function labRequests(keys, to) {
  const sorted = [...new Set((keys ?? []).filter(Boolean))].sort()
  const urls = []
  for (let i = 0; i < sorted.length; i += MAX_KEYS) {
    const q = new URLSearchParams({ keys: sorted.slice(i, i + MAX_KEYS).join(','), from: LAB_FROM, to })
    urls.push(`/api/breadth-monitor/series?${q.toString()}`)
  }
  return urls
}

/** Merge several `/series` answers on date (union of dates, ascending). */
export function mergeAnswers(answers) {
  const all = new Set()
  for (const a of answers) for (const d of a?.dates ?? []) all.add(d)
  const dates = [...all].sort()
  const at = new Map(dates.map((d, i) => [d, i]))
  const series = {}
  for (const a of answers) {
    const ds = a?.dates ?? []
    for (const [key, vals] of Object.entries(a?.series ?? {})) {
      const col = new Array(dates.length).fill(null)
      ds.forEach((d, i) => { col[at.get(d)] = vals?.[i] ?? null })
      series[key] = col
    }
  }
  const missing = answers.flatMap(a => a?.missing ?? [])
  return { dates, series, missing }
}

const fetchAll = urls => Promise.all(urls.map(u => jsonFetcher(u))).then(mergeAnswers)

export default function useLabHistory(keys) {
  const urls = labRequests(keys, todayET())
  const { data, error, isLoading } = useSWR(urls.length ? ['lab-history', ...urls] : null,
    ([, ...u]) => fetchAll(u), { revalidateOnFocus: false, shouldRetryOnError: false, keepPreviousData: true })
  return {
    dates: data?.dates ?? EMPTY,
    series: data?.series ?? null,
    missing: data?.missing ?? EMPTY,
    error: error ?? null,
    isLoading: isLoading && !data,
  }
}
