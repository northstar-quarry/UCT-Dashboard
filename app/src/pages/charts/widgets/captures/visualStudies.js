// Five more of the notebook's picture cards (visualCapture.js has the first four and the rules they share): the COT heat
// map, who is crowded, every session since 2008, the days most like today, and the index tiles. Each figure is worked out
// by the functions of the page the picture comes from; VisualStudies.jsx draws them.
import { ageDays, fmtGaugeRank, fmtGaugeValue, fmtReadingDate, LEAN_LABEL } from '../../../positioning/positioningFormat'
import { cotBand, cotTier, COT_WEEKS, extremeMarkets, groupBySector, trailingPoints, typicalBand } from '../../../positioning/positioningComposite'
import { rowsUrl } from '../../../cot/cotCache'
import { labRequests, mergeAnswers } from '../../../breadth/lab/useLabHistory'
import { computeMeasures, forwardReturn, HORIZONS as LAB_HORIZONS, measureLabel, PRICE_KEY, rawKeysFor } from '../../../breadth/lab/labMath'
import { analoguesTabKey, fmtShare, fmtSigned, headlineFor, HORIZONS, toneOf, yearOf } from '../../../breadth/analogues/analoguesFormat'
import { isLiveRowUsable, formatLiveClock } from '../../../../hooks/useLiveBreadth'
import { barsUrlOf } from '../../../../data/barStore/barsUrl'
import { isTradingDay } from '../../../../lib/marketClock/sessionCalendar'
import { todayET } from '../../../breadth/sessionDates'
import { chgDirection, INDEX_LABELS, rowsFromSnapshot } from '../indexesModel'
import { packDot } from './visualDots'
import { getJson, isOffline, captureFailure, fmtEtTime } from './captureFetch'

const SLOW = { timeoutMs: 25000 }
const failed = (...answers) => (answers.some((r) => r.status === 402)
  ? { ok: false, message: 'This picture needs a paid plan, so nothing was added.' } : captureFailure())
const done = (payload) => (payload ? { ok: true, payload } : captureFailure())
const thinned = (v, max) => (v.length <= max ? v : Array.from({ length: max }, (_, i) => v[Math.round((i * (v.length - 1)) / (max - 1))]))
const tone = (v) => ({ up: 'gain', down: 'loss' }[toneOf(v)] || null)

// ── COT heat map ─────────────────────────────────────────────────────────────────────────────────────────────
const GROUPS = ['commercials', 'large_specs', 'small_specs']
export function buildCotMap(overview, symbols) {
  const markets = overview?.cot_markets || []
  const day = markets.map((m) => m.date).filter(Boolean).sort().pop()
  if (!day) return null
  const { hi = 90, lo = 10 } = overview.thresholds || {}
  const picker = Object.fromEntries(Object.entries(symbols?.groups || {}).map(([g, list]) => [g, list.map((e) => e.symbol)]))
  return {
    view: 'cotmap', title: 'COT heat map', day, clock: null,
    data: {
      sectors: groupBySector(markets, picker).map((s) => ({
        name: s.sector,
        rows: s.markets.map((m) => [m.name, m.symbol, ...GROUPS.map((k) => {
          const v = m.groups?.find((g) => g.key === k)?.index
          return v == null ? null : [Math.round(v), cotTier(v)]
        })]),
      })),
      note: `${extremeMarkets(markets, hi, lo).length} of ${markets.length} markets at or beyond ${lo} / ${hi}`,
    },
  }
}
export async function cotHeatMap() {
  if (isOffline()) return captureFailure()
  const [o, s] = await Promise.all([getJson('/api/positioning/overview', SLOW), getJson('/api/cot/symbols')])
  return o.ok && s.ok ? done(buildCotMap(o.data, s.data)) : failed(o, s)
}

// ── Who is crowded ───────────────────────────────────────────────────────────────────────────────────────────
/** `series` the readings' history by key, `cot` the COT rows by market. */
export function buildCrowded(overview, series, cot) {
  const rows = (overview?.gauges || []).map((g) => {
    const net = g.kind === 'cot_index' ? (cot?.[g.symbol] || []).map((r) => r.large_spec_net).filter(Number.isFinite) : null
    const pts = net ? null : series?.[g.key]?.points
    const spark = net ? net.slice(-52) : trailingPoints(pts, 1).map((p) => p.v).filter(Number.isFinite)
    const band = net ? cotBand(net.slice(-COT_WEEKS)) : typicalBand(pts)
    return {
      label: g.label, note: g.note || '', at: g.position == null ? null : Math.round(Math.max(0, Math.min(100, g.position))),
      lean: LEAN_LABEL[g.lean] || '', value: fmtGaugeValue(g), rank: fmtGaugeRank(g), date: fmtReadingDate(g.date), old: ageDays(g.date) > 14,
      tone: g.position == null ? null : g.position <= 30 ? 'loss' : g.position >= 70 ? 'gain' : null,
      spark: thinned(spark, 80).map((v) => +v.toPrecision(5)), band: band && [band.lo, band.hi].map((v) => +v.toPrecision(5)),
    }
  })
  const day = (overview?.gauges || []).map((g) => g.date).filter(Boolean).sort().pop()
  if (!day || !rows.some((r) => r.spark.length > 1)) return null
  const years = overview.window_years || 3
  return { view: 'crowded', title: 'Who is crowded', day, clock: null, data: { rows,
    note: `Each reading ranked against its last ${years} years. The line is the last 12 months; the band is its typical range, the middle 80% of ${years} years.` } }
}
export async function whoIsCrowded() {
  if (isOffline()) return captureFailure()
  const o = await getJson('/api/positioning/overview', SLOW)
  if (!o.ok) return failed(o)
  const gs = o.data?.gauges || []
  const keys = gs.filter((g) => g.kind !== 'cot_index').map((g) => g.key)
  const syms = [...new Set(gs.filter((g) => g.kind === 'cot_index' && g.symbol).map((g) => g.symbol))]
  const [s, ...cots] = await Promise.all([getJson(`/api/positioning/series?keys=${keys.join(',')}&range=5y`, SLOW), ...syms.map((x) => getJson(rowsUrl(x), SLOW))])
  if (!s.ok || cots.some((c) => !c.ok)) return failed(s, ...cots)
  return done(buildCrowded(o.data, s.data?.series, Object.fromEntries(cots.map((c, i) => [syms[i], Array.isArray(c.data) ? c.data : c.data?.rows || []]))))
}

// ── Every session since 2008 ─────────────────────────────────────────────────────────────────────────────────
const X = 'pct_above_200sma', Y = 'sp_vs50', NEXT = LAB_HORIZONS[2], TRAIL = 20   // the axes and horizon the page opens on
export function buildHistoryMap({ dates, series }) {
  const { [X]: xs, [Y]: ys } = computeMeasures([X, Y], series)
  const price = series?.[PRICE_KEY]
  if (!xs || !ys || !price) return null
  const both = dates.map((_, i) => i).filter((i) => Number.isFinite(xs[i]) && Number.isFinite(ys[i]))
  if (both.length < 100) return null
  const range = (v) => { const a = both.map((i) => v[i]); const lo = Math.min(...a), hi = Math.max(...a), p = (hi - lo) * 0.03; return [+(lo - p).toFixed(2), +(hi + p).toFixed(2)] }
  const rx = range(xs), ry = range(ys)
  const unit = (v, [lo, hi]) => (v - lo) / (hi - lo)
  const last = both[both.length - 1]
  const dots = both.map((i) => [i, forwardReturn(price, i, NEXT.sessions)]).filter(([, r]) => r != null)
    .map(([i, r]) => packDot(Math.round(unit(xs[i], rx) * 1023), Math.round(unit(ys[i], ry) * 1023), Math.round(((Math.max(-10, Math.min(10, r)) + 10) / 20) * 15)))
  return {
    view: 'map', title: `Every session since ${yearOf(dates[both[0]])}`, day: dates[last], clock: null,
    data: {
      x: { label: measureLabel(X), lo: rx[0], hi: rx[1] }, y: { label: measureLabel(Y), lo: ry[0], hi: ry[1] }, dots: dots.join(''), count: dots.length,
      trail: both.filter((i) => i >= last - TRAIL).map((i) => [+unit(xs[i], rx).toFixed(4), +unit(ys[i], ry).toFixed(4)]),
      next: NEXT.label, sessions: TRAIL,
    },
  }
}
export async function historyMap() {
  if (isOffline()) return captureFailure()
  const answers = await Promise.all(labRequests(rawKeysFor([X, Y]), todayET()).map((u) => getJson(u, SLOW)))
  return answers.every((r) => r.ok) ? done(buildHistoryMap(mergeAnswers(answers.map((r) => r.data)))) : failed(...answers)
}

// ── Most similar to today ────────────────────────────────────────────────────────────────────────────────────
export function buildSimilar(d, clock = null) {
  const h = HORIZONS[2]
  const st = d?.summary?.horizons?.[h.key], base = d?.base_rate?.[h.key]
  const head = headlineFor(d?.summary, h)
  const dots = (d?.closest || []).map((c) => [c.date, c.forward_returns?.[h.key]]).filter(([, v]) => Number.isFinite(v))
  if (!head || !dots.length) return null
  const fig = (label, v) => ({ label, value: fmtSigned(v), tone: tone(v) })
  return {
    view: 'similar', title: d.reference_date === todayET() ? 'Most similar to today' : 'Most similar days', day: d.reference_date, clock,
    data: { head, dots, axis: `${h.label} return`, figures: [fig('Median', st.median), fig('Worst', st.worst), fig('Best', st.best),
      ...(base?.n ? [{ ...fig('Any day', base.median), more: `${fmtShare(base.share_higher)} higher since ${yearOf(d.history_start)}` }] : [])],
    note: 'What the S&P 500 (SPY) did after the sessions whose breadth was closest. History, not odds.' },
  }
}
export async function similarDays() {
  if (isOffline()) return captureFailure()
  const now = await getJson('/api/breadth-monitor/live')
  const live = now.ok && isLiveRowUsable(now.data)
  const r = await getJson(analoguesTabKey(live), SLOW)
  return r.ok ? done(buildSimilar(r.data, live && r.data?.reference_kind === 'live' ? formatLiveClock(now.data.as_of) : null)) : failed(r)
}

// ── Index tiles ──────────────────────────────────────────────────────────────────────────────────────────────
const etClock = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York', dateStyle: 'short', timeStyle: 'short' })
const et = (ms) => { const [day, t] = etClock.format(ms).split(' '); return { day, min: +t.slice(0, 2) * 60 + +t.slice(3) } }
const OPEN = 570, CLOSE = 960
/** `bars` each symbol's 5-minute bars. The line is the price itself, over the session the change is measured in (Bitcoin:
 *  the last 24 hours) from the close before it. Before the open the change is not a session's yet, so there is no line. */
export function buildIndexTiles(snapshot, bars, now = Date.now()) {
  const rows = rowsFromSnapshot(snapshot, [])
  if (!rows.length) return null
  const at = et(now)
  const early = at.min >= 240 && at.min < OPEN + 5 && isTradingDay(at.day)
  const session = (sym) => (bars?.[sym] || []).map((b) => ({ ...et(b.t * 1000), c: b.c })).filter((b) => b.min >= OPEN && b.min < CLOSE)
  const day = early ? at.day : session('SPY').pop()?.day || at.day
  return {
    view: 'indexes', title: 'Indexes', day, clock: day === at.day ? fmtEtTime(now) : null,
    data: {
      tiles: rows.map((r) => {
        const btc = r.sym === 'BTC'
        const pts = btc ? (bars?.BTC || []).filter((b) => b.t * 1000 > now - 864e5).map((b) => [(b.t * 1000 - now + 864e5) / 864e5, b.c])
          : early ? [] : session(r.sym).filter((b) => b.day === day).map((b) => [(b.min - OPEN) / (CLOSE - OPEN), b.c])
        const pct = parseFloat(r.chg), price = parseFloat(String(r.price).replace(/,/g, ''))
        return {
          sym: r.sym, label: INDEX_LABELS[r.sym], price: r.price, chg: r.chg, tone: { pos: 'gain', neg: 'loss' }[chgDirection(r.chg)] || null,
          source: r.source || null, base: Number.isFinite(pct) && price ? +(price / (1 + pct / 100)).toPrecision(7) : null,
          pts: pts.length > 1 ? thinned(pts, 80).map(([f, v]) => [+f.toFixed(4), +v.toPrecision(7)]) : [],
        }
      }),
    },
  }
}
export async function indexTiles() {
  if (isOffline()) return captureFailure()
  const syms = ['SPY', 'QQQ', 'DIA', 'IWM', 'BTC', 'VIX']
  const [snap, ...b] = await Promise.all([getJson('/api/snapshot'), ...syms.map((s) => getJson(barsUrlOf({ sym: s === 'BTC' ? 'BTCUSD' : s, tf: '5', intraday: true, bars: 400 })))])
  return snap.ok ? done(buildIndexTiles(snap.data, Object.fromEntries(syms.map((s, i) => [s, b[i].data?.bars])))) : failed(snap)
}
