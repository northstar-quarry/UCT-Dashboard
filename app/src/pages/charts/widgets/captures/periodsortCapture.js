// The Custom-Period Sort capture, ONE builder for both doors: the ranking for one date range, top 100, and how many
// there were. It renders as the shared frozen list (the widget itself is the full Watchlists table, a page-grade renderer).
import { getJson, isOffline, captureFailure } from './captureFetch'
import { readBoardOpts } from './boardOpts'

export const PERIOD_ROWS = 100
export const ymdOf = (d) => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate()
/** The range a widget with none of its own shows: the last 30 days. */
export function defaultRange(now = new Date()) {
  const start = new Date(now); start.setDate(start.getDate() - 30)
  return { start: ymdOf(start), end: ymdOf(now) }
}
export const periodSortUrl = ({ start, end, group }) => (group
  ? `/api/scans/period-change-groups?start=${start}&end=${end}&group=${group}`
  : `/api/scans/period-change?start=${start}&end=${end}`)

/** The frozen capture. Pure: strongest first, as the table opens. `title` names the list when it is not every stock. */
export function buildPeriodSortCapture(data, { start, end, group, title, symbols = null }) {
  const keep = symbols ? new Set(symbols) : null
  const rows = (data?.results || []).filter((r) => r?.period_change != null && (!keep || keep.has(r.sym)))
    .sort((a, b) => b.period_change - a.period_change)
  return {
    start: data?.start ?? start, end: data?.end ?? end, ...(group ? { group } : {}), ...(title ? { title } : {}),
    asof: data?.as_of || Date.now(), total: rows.length,
    rows: rows.slice(0, PERIOD_ROWS).map((r) => (group
      ? { label: r.name, note: `${r.count} ${r.count === 1 ? 'stock' : 'stocks'}`, chgPct: r.period_change }
      : { sym: r.sym, ...(r.industry ? { note: r.industry } : {}), chgPct: r.period_change })),
  }
}

export async function slashCapture({ date } = {}) {
  if (isOffline()) return { ok: false, reason: 'offline' }
  const { opts } = await readBoardOpts('periodsort')
  const fallback = defaultRange()
  // `/periodsort 11/3`: from that day to today.
  const range = date ? { start: Number(String(date).replace(/-/g, '')), end: fallback.end }
    : { start: opts.start || fallback.start, end: opts.end || fallback.end }
  const pick = { ...range, group: opts.group || null }
  const res = await getJson(periodSortUrl(pick), { timeoutMs: 20000 })
  if (!res.ok || !res.data || typeof res.data !== 'object') return captureFailure()
  const payload = buildPeriodSortCapture(res.data, pick)
  if (!payload.rows.length) {
    return { ok: false, reason: 'empty', message: res.data.status === 'computing' ? 'The market is still being ranked for those dates. Try again in a minute.' : (res.data.error || 'There is no ranking for those dates, so nothing was added.') }
  }
  return { ok: true, payload }
}
