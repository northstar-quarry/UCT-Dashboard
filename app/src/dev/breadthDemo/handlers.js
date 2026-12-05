/**
 * DEV-ONLY (Breadth demo data). URL → synthetic JSON body, for every Breadth-section
 * endpoint. `handleDemoRequest(url, init)` returns `{ status, body }` or `null` (= not a
 * demo route: let the real network answer).
 *
 * Shapes mirror the server (api/routers/breadth_monitor.py, positioning.py, cot.py) field
 * for field; the generators live in market.js / studies.js / positioning.js.
 */
import { generateHistory, scoreBreakdown, genericSeries, HISTORY_START } from './market'
import { analoguesAnswer, eventStudiesAnswer } from './studies'
import {
  cotRowsAnswer, cotBreakdownAnswer, cotSymbolsAnswer, cotStatusAnswer, SYMBOL_NAMES,
  positioningSeriesAnswer, positioningOverviewAnswer, barsAnswer, POSITIONING_KEYS,
} from './positioning'
import { isSession, nyNow, nyEpoch, addDays, OPEN_MIN, CLOSE_MIN } from './calendar'
import { rng, hashSeed, round, clamp } from './prng'

/** The metrics the intraday store keeps a path for (breadth_intraday.PATH_METRICS). */
export const PATH_METRICS = [
  'breadth_score', 'pct_above_50sma', 'pct_above_20ema', 'adv_decline',
  'up_4pct_today', 'down_4pct_today', 'new_52w_highs', 'new_52w_lows',
]
/** What the session-path ROUTE serves (breadth_intraday.PANEL_METRICS): the Today panels' choices. */
export const PANEL_METRICS = [
  ...PATH_METRICS, 'pct_above_10sma', 'pct_above_20sma', 'pct_above_40sma', 'pct_above_200sma',
  'pct_above_5sma', 'pct_above_100sma', 'pct_above_150sma',
  'advancing', 'declining', 'up_from_open', 'down_from_open', 'up_on_volume', 'down_on_volume',
  'up_vol_ratio', 'mcclellan_osc', 'up_20pct_5d', 'down_20pct_5d', 'new_20d_highs', 'new_20d_lows',
  'near_52w_high', 'new_ath', 'stage2_count', 'stage4_count', 'spy_close', 'qqq_close',
]
/** The intraday universes besides UCT, and the metrics their live rows publish
 *  (breadth_live_universes._published_metrics ∩ PANEL_METRICS). */
export const PATH_UNIVERSES = ['us', 'nyse', 'nasdaq']
export const UNIVERSE_PANEL_METRICS = [
  'pct_above_5sma', 'pct_above_10sma', 'pct_above_20sma', 'pct_above_40sma', 'pct_above_50sma',
  'pct_above_100sma', 'pct_above_150sma', 'pct_above_200sma',
  'advancing', 'declining', 'adv_decline', 'up_4pct_today', 'down_4pct_today',
  'up_20pct_5d', 'down_20pct_5d', 'new_52w_highs', 'new_52w_lows', 'new_20d_highs', 'new_20d_lows',
  'near_52w_high', 'stage2_count', 'stage4_count',
]
// A universe's plausible level vs UCT: all-listed universes carry the small caps, so weaker
// participation and many more names.
const UNIVERSE_SHAPE = {
  us: { pct: -6.5, count: 2.3 },
  nasdaq: { pct: -9, count: 1.35 },
  nyse: { pct: -2.5, count: 0.95 },
}
/** The route's `?limit=` bounds (default 60, 2..400) — breadth_monitor.get_breadth_session_path. */
const PATH_LIMIT_DEFAULT = 60
const PATH_LIMIT_MAX = 400

// ── the clock ─────────────────────────────────────────────────────────────────────
/**
 * Where "now" sits: on a session day after the open, today is the LIVE session and the
 * stored history ends the session before; otherwise the history ends on the last session.
 */
export function demoClock(nowMs = Date.now()) {
  const { date: today, minute } = nyNow(nowMs)
  const liveActive = isSession(today) && minute >= OPEN_MIN
  // A session day (live, or not yet open) stores through the session before; a weekend or
  // holiday stores through the last session.
  let storedLast = isSession(today) ? addDays(today, -1) : today
  while (!isSession(storedLast)) storedLast = addDays(storedLast, -1)
  return { today, minute, liveActive, liveDate: liveActive ? today : null, storedLast, marketOpen: liveActive && minute < CLOSE_MIN }
}

// ── REPLAY (owner 2026-12-03: "look at our live breadth data for today … put it into the localhost as an example") ──
// A one-time capture of production at a moment (`app/public/__replay__/today.json`, git-excluded, never committed):
// the real history, the live reading, SPY's daily bars. The demo's answers then run on THAT instead of synthetic data,
// with the clock frozen at the capture. Production had no intraday path recorded for the day, so today's path is two
// points: the prior close at the open, the live reading at the capture.
let REPLAY = null
export function setReplay(r) { REPLAY = r ? replayState(r) : null }
export function replayInfo() {
  return REPLAY ? { date: REPLAY.clock.today, et: REPLAY.replay.et, degraded: !!REPLAY.replay.live?.degraded } : null
}

function replayState(r) {
  const hist = Array.isArray(r.history?.rows) ? r.history.rows : (Array.isArray(r.history) ? r.history : [])
  const date = r.date
  const asc = [...hist].filter(x => x?.date && x.date < date).sort((a, b) => (a.date < b.date ? -1 : 1))
  const [hh, mm] = String(r.et || '').slice(11, 16).split(':').map(Number)
  const minute = Number.isFinite(hh) ? hh * 60 + mm : CLOSE_MIN
  const clock = { today: date, minute, liveActive: true, liveDate: date, storedLast: asc[asc.length - 1]?.date,
    marketOpen: minute < CLOSE_MIN }
  const liveTarget = { ...(r.live?.row || {}), date }
  const spy = (r.spy_daily || []).map(b => {
    const t = String(b.t || '')
    return { ...b, t: t.length === 8 ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6)}` : t }
  })
  return { clock, replay: r, spy, liveTarget, stored: { rows: asc, dates: asc.map(x => x.date), paths: {} },
    hist: { rows: [...asc, liveTarget], dates: [...asc.map(x => x.date), date], paths: {} } }
}

function replayPath(state, date, universe) {
  const { clock, stored, liveTarget } = state
  if (date !== clock.liveDate || universe !== 'uct') return { ok: false, date, path: {}, open: {}, ...(universe === 'uct' ? {} : { universe }) }
  const prev = stored.rows[stored.rows.length - 1]
  const t0 = nyEpoch(date, 9, 30)
  const t1 = nyEpoch(date, Math.floor(clock.minute / 60), clock.minute % 60)
  const path = {}
  const open = {}
  for (const k of PANEL_METRICS) {
    const now = valueOf(liveTarget, k)
    if (now == null) continue
    const o = valueOf(prev, k) ?? now
    path[k] = [[t0, o], [t1, now]]
    open[k] = o
  }
  return { ok: true, date, path, open }
}

/** The whole demo state for a clock: stored rows (ascending) + today's live target row. */
const stateCache = new Map()
export function demoState(clock) {
  const end = clock.liveActive ? clock.liveDate : clock.storedLast
  const ck = `${end}|${clock.liveActive}`
  const hit = stateCache.get(ck)
  if (hit) return { ...hit, clock }
  const hist = generateHistory(end)
  const rows = clock.liveActive ? hist.rows.slice(0, -1) : hist.rows
  const stored = {
    rows, dates: hist.dates.slice(0, rows.length),
    paths: Object.fromEntries(Object.entries(hist.paths).map(([k, v]) => [k, v.slice(0, rows.length)])),
  }
  const state = { clock, hist, stored, liveTarget: clock.liveActive ? hist.rows[hist.rows.length - 1] : null }
  if (stateCache.size > 4) stateCache.clear()
  stateCache.set(ck, state)
  return state
}

// ── intraday ──────────────────────────────────────────────────────────────────────
const INT_KEYS = new Set([
  'adv_decline', 'up_4pct_today', 'down_4pct_today', 'new_52w_highs', 'new_52w_lows',
  'advancing', 'declining', 'up_from_open', 'down_from_open', 'up_on_volume', 'down_on_volume',
  'up_20pct_5d', 'down_20pct_5d', 'new_20d_highs', 'new_20d_lows', 'near_52w_high', 'new_ath',
  'stage2_count', 'stage4_count',
])
const PRICE_KEYS = new Set(['spy_close', 'qqq_close'])
const SIGNED_KEYS = new Set(['adv_decline', 'mcclellan_osc'])

/** A row's value for a path metric. The demo history has no `spy_close`: SPY ≈ the S&P 500 / 10. */
function valueOf(row, key) {
  if (!row) return null
  if (key === 'spy_close' && row.spy_close == null && row.sp500_close != null) return round(row.sp500_close / 10.04, 2)
  return row[key] ?? null
}

/** A UCT row seen as another universe: weaker participation, many more names, its own jitter. */
function universeRow(row, u) {
  const shape = UNIVERSE_SHAPE[u]
  if (!row || !shape) return row
  const r = rng(hashSeed(`uni:${u}:${row.date}`))
  const out = { date: row.date }
  for (const k of UNIVERSE_PANEL_METRICS) {
    const v = row[k]
    if (v == null) continue
    if (k.startsWith('pct_')) out[k] = clamp(round(v + shape.pct + r.normal() * 1.2, 1), 0.5, 99.5)
    else if (k !== 'adv_decline') out[k] = Math.max(0, Math.round(v * shape.count * (1 + 0.05 * r.normal())))
  }
  if (out.advancing != null && out.declining != null) out.adv_decline = out.advancing - out.declining
  return out
}

/** Thin evenly, ALWAYS keeping the first and last points (breadth_intraday._downsample). */
export function downsample(points, limit) {
  if (limit <= 2 || points.length <= limit) return points
  const step = (points.length - 1) / (limit - 1)
  const idx = new Set([0, points.length - 1])
  for (let i = 0; i < limit; i++) idx.add(Math.round(i * step))
  return [...idx].sort((x, y) => x - y).filter(i => i < points.length).map(i => points[i])
}

/**
 * One metric's [[epoch, value]] path for a session, open → `upToMinute`: one sample a minute
 * (the store's cadence, ~390 a full session), a random-walk bridge from the open to the close,
 * thinned to `limit` points the way the store thins.
 */
function sessionPathFor(date, key, openV, closeV, upToMinute = CLOSE_MIN, limit = PATH_LIMIT_DEFAULT, universe = 'uct') {
  const r = rng(hashSeed(universe === 'uct' ? `path:${date}:${key}` : `path:${universe}:${date}:${key}`))
  const steps = CLOSE_MIN - OPEN_MIN                 // every minute, 9:30 → 16:00
  // Net advancers (and the advancing / declining counts) swing by hundreds through a session
  // whatever the close; a price walks about half a percent; a ratio a few tenths; the rest scale
  // with their level.
  const scale = universe === 'uct' ? 1 : (UNIVERSE_SHAPE[universe]?.count ?? 1)
  const amp = key === 'adv_decline' ? Math.max(Math.abs(closeV - openV) * 0.6, 260 * scale)
    : key === 'advancing' || key === 'declining' ? Math.max(Math.abs(closeV - openV) * 0.6, 140 * scale)
      : PRICE_KEYS.has(key) ? Math.max(Math.abs(closeV - openV) * 0.5, Math.abs(closeV) * 0.004)
        : key === 'up_vol_ratio' ? Math.max(Math.abs(closeV - openV) * 0.45, 0.15)
          : key === 'mcclellan_osc' ? Math.max(Math.abs(closeV - openV) * 0.45, 8)
            : Math.max(Math.abs(closeV - openV) * 0.45, Math.abs(closeV) * 0.025, 1.5)
  const w = [0]
  // A little momentum so the line trends in stretches the way breadth does, not pure noise.
  let drift = 0
  for (let k = 1; k <= steps; k++) {
    drift = drift * 0.92 + r.normal() * 0.35
    w.push(w[k - 1] + r.normal() * 0.8 + drift)
  }
  const sd = Math.max(1e-6, Math.sqrt(w.reduce((t, x) => t + x * x, 0) / w.length)) * 1.6
  const out = []
  for (let k = 0; k <= steps; k++) {
    const minute = OPEN_MIN + k
    if (minute > upToMinute) break
    const f = k / steps
    let v = openV + (closeV - openV) * f + ((w[k] - w[steps] * f) / sd) * amp
    v = INT_KEYS.has(key) ? Math.round(v) : PRICE_KEYS.has(key) || key === 'up_vol_ratio' ? round(v, 2) : round(v, 1)
    if (!SIGNED_KEYS.has(key)) v = Math.max(key === 'up_vol_ratio' ? 0.05 : 0, v)
    if (key.startsWith('pct_') || key === 'breadth_score') v = clamp(v, 0, 100)
    out.push([nyEpoch(date, Math.floor(minute / 60), minute % 60), v])
  }
  return downsample(out, limit)
}

// ── a mixed day (owner 2026-12-02: "add in a couple negatives … see what some down metrics would look like") ──
// The demo's newest session is a rally on every measure. For the newest session only (closed or live), these close
// BELOW their prior close instead — a single measure by its own move, a pair by its net (good side − other side) —
// so the Today cards, meters and rail show both directions. The rest keep the history's close. Demo data only.
export const MIXED_DOWN_SINGLE = ['pct_above_5sma', 'pct_above_10sma', 'pct_above_20ema', 'breadth_score', 'near_52w_high']
export const MIXED_DOWN_PAIRS = [
  ['up_from_open', 'down_from_open'], ['new_52w_highs', 'new_52w_lows'], ['up_on_volume', 'down_on_volume'],
  ['new_20d_highs', 'new_20d_lows'],
]
const roundAs = (key, v) => (INT_KEYS.has(key) ? Math.round(v) : PRICE_KEYS.has(key) || key === 'up_vol_ratio' ? round(v, 2) : round(v, 1))

/** `cur` with the MIXED_DOWN measures moved below `prev` (a new row; `cur` is untouched). */
export function mixedDay(prev, cur) {
  if (!prev || !cur) return cur
  const out = { ...cur }
  for (const k of MIXED_DOWN_SINGLE) {
    const p = valueOf(prev, k)
    const c = valueOf(cur, k)
    if (p == null || c == null) continue
    const lvl = Math.abs(p) || 1
    const drop = Math.max(Math.abs(c - p) * 0.7, lvl * 0.06)
    let v = p - drop
    if (k.startsWith('pct_') || k === 'breadth_score') v = clamp(v, 0, 100)
    out[k] = roundAs(k, Math.max(0, v))
  }
  for (const [up, down] of MIXED_DOWN_PAIRS) {
    const pu = valueOf(prev, up), pd = valueOf(prev, down)
    const cu = valueOf(cur, up), cd = valueOf(cur, down)
    if ([pu, pd, cu, cd].some(v => v == null)) continue
    const priorNet = pu - pd
    const swing = Math.max(Math.abs((cu - cd) - priorNet) * 0.6, Math.max(8, (cu + cd) * 0.15))
    const net = priorNet - swing
    // keep the total about the same, split so up − down = net
    const total = Math.max(cu + cd, Math.abs(net))
    out[up] = Math.max(0, Math.round((total + net) / 2))
    out[down] = Math.max(0, Math.round((total - net) / 2))
  }
  return out
}

const openOf = (prev, cur, key) => {
  const p = valueOf(prev, key)
  const c = valueOf(cur, key)
  if (p == null || c == null) return c ?? p ?? 0
  const v = p + (c - p) * 0.12
  return INT_KEYS.has(key) ? Math.round(v) : PRICE_KEYS.has(key) ? round(v, 2) : round(v, 1)
}

function sessionPathAnswer(state, date, limit = PATH_LIMIT_DEFAULT, universe = 'uct') {
  if (state.replay) return replayPath(state, date, universe)
  const uct = universe === 'uct'
  const keys = uct ? PANEL_METRICS : UNIVERSE_PANEL_METRICS
  const view = row => (uct ? row : universeRow(row, universe))
  const rows = state.stored.rows
  const { clock, liveTarget } = state
  const extra = uct ? {} : { universe }
  // The live session: the store holds today's samples up to now (the route serves them too).
  if (clock.liveActive && liveTarget && date === clock.liveDate) {
    const prev = view(rows[rows.length - 1])
    const target = mixedDay(prev, view({ ...liveTarget, date }))
    const upTo = Math.min(clock.minute, CLOSE_MIN)
    const path = {}
    const open = {}
    for (const k of keys) {
      if (valueOf(target, k) == null) continue
      const o = openOf(prev, target, k)
      path[k] = sessionPathFor(date, k, o, valueOf(target, k), upTo, limit, universe)
      open[k] = path[k][0]?.[1] ?? o
    }
    return { ok: true, date, ...extra, path, open, ...(uct ? {} : { prior: priorOf(prev, keys) }) }
  }
  const i = rows.findIndex(r => r.date === date)
  if (i < 0) {
    const newest = rows[rows.length - 1]?.date
    const provisional = !!newest && date > newest
    return { ok: false, date, ...extra, path: {}, open: {}, provisional }
  }
  const prev = view(rows[i - 1])
  // the newest stored session is the one Today shows: a mixed day there (see mixedDay)
  const cur = i === rows.length - 1 ? mixedDay(prev, view(rows[i])) : view(rows[i])
  const path = {}
  const open = {}
  for (const k of keys) {
    if (valueOf(cur, k) == null) continue
    const o = openOf(prev, cur, k)
    path[k] = sessionPathFor(date, k, o, valueOf(cur, k), CLOSE_MIN, limit, universe)
    open[k] = path[k][0]?.[1] ?? o
  }
  return { ok: true, date, ...extra, path, open, ...(uct ? {} : { prior: priorOf(prev, keys) }) }
}

/**
 * Today's brief on demo data (owner 2026-12-02): the snapshot the server's `breadth_brief` reads, built from the demo's
 * own rows and paths. The wrapper POSTs it to the dev-only `/api/breadth-monitor/brief/compose`, so the demo runs
 * through the REAL brief code — nothing about the brief is faked here.
 */
export function briefSnapshot(state, q) {
  const { clock } = state
  const rowsAsc = state.stored.rows
  const liveNow = !!(clock.liveActive && state.liveTarget)
  const asked = q?.get?.('date') || null
  const date = asked || (liveNow ? clock.liveDate : rowsAsc[rowsAsc.length - 1]?.date)
  // only today's session is live; a past session reads the history AS OF that date
  const live = liveNow && date === clock.liveDate
  const newestFirst = rowsAsc.filter(r => (r.date || '') <= date).slice(-260).reverse()
  const lastOf = path => Object.fromEntries(Object.entries(path || {}).filter(([, v]) => v?.length).map(([k, v]) => [k, v[v.length - 1][1]]))
  const today = {}
  const prior = {}
  let uctPath = {}
  for (const u of ['uct', ...PATH_UNIVERSES]) {
    const a = sessionPathAnswer(state, date, PATH_LIMIT_MAX, u)
    if (!a.ok) continue
    today[u] = lastOf(a.path)
    if (u === 'uct') uctPath = { advancing: a.path.advancing, declining: a.path.declining }
    else prior[u] = a.prior || {}
  }
  const prev = newestFirst.find(r => (r.date || '') < date) || {}
  const cur = today.uct || {}
  const move = (key, priorKeys) => {
    for (const k of priorKeys) {
      const p = valueOf(prev, k)
      if (p != null) return { now: cur[key] ?? valueOf(cur, k), prior: p }
    }
    return {}
  }
  const asOf = live && clock.minute != null
    ? `${((Math.floor(clock.minute / 60) + 11) % 12) + 1}:${String(clock.minute % 60).padStart(2, '0')} ${clock.minute >= 720 ? 'PM' : 'AM'}`
    : null
  // SPY daily bars (the demo's own synthetic ones) for the upside reversal, up to the brief's session
  const ohlc = {}
  for (const b of (state.replay ? state.spy : barsAnswer(state.stored, 'SPY', 'D', 400).bars)) {
    if (b.t <= date) ohlc[b.t] = { o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }
  }
  // the Nasdaq 100 for the Follow-Through Day (the S&P 500 OR the Nasdaq); a replay carries SPY only
  const qqq_ohlc = {}
  if (!state.replay) {
    for (const b of barsAnswer(state.stored, 'QQQ', 'D', 400).bars) {
      if (b.t <= date) qqq_ohlc[b.t] = { o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }
    }
  }
  return {
    date, live, as_of: asOf, rows: newestFirst, today, prior, path: uctPath, ohlc, qqq_ohlc,
    index: { spy: move('spy_close', ['spy_close', 'sp500_close']), qqq: move('qqq_close', ['qqq_close']) },
  }
}

const priorOf = (row, keys) => Object.fromEntries(keys.filter(k => valueOf(row, k) != null).map(k => [k, valueOf(row, k)]))

let pollCount = 0
/** `/api/breadth-monitor/live`: today's row, partway through the session, a little different each poll. */
function liveAnswer(state, nowMs) {
  // production flagged the captured reading `degraded` (its population did not match the stored one), which the page
  // rightly refuses; the replay shows it anyway so the layout can be judged on the day's numbers (said on the badge)
  if (state.replay) return { ...state.replay.live, degraded: false, replay_degraded: !!state.replay.live?.degraded }
  const { clock, stored, liveTarget } = state
  const prev = stored.rows[stored.rows.length - 1]
  const asOf = new Date(nowMs).toISOString()
  if (!clock.liveActive || !liveTarget) {
    return {
      ok: true, superseded: true, degraded: false, market_open: false, session_live: false,
      session_date: prev.date, as_of: asOf, row: { ...prev }, metrics: {}, carried: {}, carried_from: prev.date,
      path: {}, open: {}, accuracy: {}, partial_session: [], internals_frozen: {}, internals_frozen_date: null,
      store: { ok: true, writes: 0, last_write_at: null, consecutive_failures: 0, last_error: null },
    }
  }
  pollCount += 1
  const minute = Math.min(clock.minute, CLOSE_MIN)
  const frac = clamp((minute - OPEN_MIN) / (CLOSE_MIN - OPEN_MIN), 0.02, 1)
  const jr = rng(hashSeed(`live:${clock.liveDate}:${pollCount}`))
  const row = { ...liveTarget, date: clock.liveDate }
  for (const [k, v] of Object.entries(liveTarget)) {
    if (typeof v !== 'number' || k === 'universe_count' || k.endsWith('_date') || /^(spy|qqq)_above_/.test(k)) continue
    if (/^(aaii_|naaim)/.test(k) || k === 'uct_exposure') continue
    const p = prev[k]
    let x = p == null ? v : p + (v - p) * frac ** 0.8
    x *= 1 + 0.006 * jr.normal()
    row[k] = Number.isInteger(v) ? Math.round(x) : round(x, k.includes('ratio') || k === 'cboe_putcall' ? 2 : 2)
  }
  for (const k of Object.keys(row)) if (k.startsWith('pct_above_')) row[k] = clamp(row[k], 0, 100)
  row.breadth_score = scoreBreakdown(row).total
  const path = {}
  const open = {}
  for (const k of PATH_METRICS) {
    const o = openOf(prev, liveTarget, k)
    const pts = sessionPathFor(clock.liveDate, k, o, liveTarget[k], minute)
    pts.push([Math.round(nowMs / 1000), row[k]])
    path[k] = pts
    open[k] = pts[0][1]
  }
  return {
    ok: true, session_date: clock.liveDate, as_of: asOf, market_open: clock.marketOpen, session_live: true,
    anchored: true, degraded: false, superseded: false, row, metrics: {},
    carried: { aaii_bulls: prev.aaii_bulls, naaim: prev.naaim }, carried_from: prev.date,
    measured: { universe: row.universe_count, traded_share: 0.98 },
    path, open, accuracy: {}, partial_session: [], internals_frozen: {}, internals_frozen_date: null,
    store: { ok: true, writes: pollCount, last_write_at: asOf, consecutive_failures: 0, last_error: null },
  }
}

// ── the monitor window ────────────────────────────────────────────────────────────
function monitorAnswer(state, q) {
  const rows = state.stored.rows
  const desc = rows.map((_, i) => rows[rows.length - 1 - i])
  const days = clamp(Number(q.get('days')) || 90, 1, 8000)
  const end = q.get('end') || ''
  const anchor = q.get('anchor') === 'ge' ? 'ge' : 'le'
  let top = 0
  if (end) {
    if (anchor === 'le') top = desc.findIndex(r => r.date <= end)
    else { const k = desc.findIndex(r => r.date < end); top = (k < 0 ? desc.length : k) - 1 }
    if (top < 0) top = anchor === 'le' ? desc.length - 1 : 0
  }
  const win = desc.slice(top, top + days)
  const universe = q.get('universe')
  const body = {
    rows: win, days, top_date: win[0]?.date ?? null,
    min_date: rows[0].date, max_date: rows[rows.length - 1].date,
    next_date: top > 0 ? desc[top - 1].date : null,
  }
  if (universe && universe !== 'uct') body.universe = universe
  return body
}

function datesAnswer(state, q) {
  const asc = state.stored.dates
  const body = { dates: [...asc].reverse(), count: asc.length, min: asc[0], max: asc[asc.length - 1] }
  const universe = q.get('universe')
  if (universe && universe !== 'uct') { body.universe = universe; body.live_row = null }
  return body
}

const unknownWarned = new Set()
function seriesAnswer(state, q) {
  const requested = [...new Set((q.get('keys') || '').split(',').map(s => s.trim()).filter(Boolean))]
  const rows = state.stored.rows
  const to = q.get('to') || rows[rows.length - 1].date
  const from = q.get('from') || rows[Math.max(0, rows.length - 365)].date
  const win = rows.filter(r => r.date >= from && r.date <= to)
  const series = {}
  const missing = []
  for (const k of requested) {
    const sample = rows[rows.length - 1][k]
    if (typeof sample === 'number') series[k] = win.map(r => (typeof r[k] === 'number' && Number.isFinite(r[k]) ? r[k] : null))
    else if (sample === undefined) {
      if (!unknownWarned.has(k)) { unknownWarned.add(k); console.warn(`[breadth demo] no model for series key "${k}" — serving a stand-in`) }
      series[k] = genericSeries(k, win.length)
    } else missing.push(k)                         // booleans/strings are not a series, like the server
  }
  return {
    from, to, sessions: win.length, dates: win.map(r => r.date), series,
    reconstructed: [], missing, ftd: win.filter(r => r.is_ftd === true).map(r => r.date),
  }
}

function scoreComponentsAnswer(state, date) {
  const rows = state.stored.rows
  const i = rows.findIndex(r => r.date === date)
  if (i < 0) {
    const newest = rows[rows.length - 1].date
    const provisional = date > newest
    return {
      ok: false, date, provisional, latest_stored: newest,
      reason: provisional
        ? `this session is still provisional — the 4:15 PM collector has not written it yet (latest stored session is ${newest})`
        : 'no stored session for that date',
    }
  }
  const cur = scoreBreakdown(rows[i])
  const prev = i > 0 ? scoreBreakdown(rows[i - 1]) : null
  return {
    ok: true, date, total: cur.total, min_weight_met: cur.total != null, components: cur.components,
    prev: prev ? { date: rows[i - 1].date, total: prev.total, components: prev.components } : null,
  }
}

const eventCache = new WeakMap()
function eventStudies(state) {
  const rows = state.stored.rows
  if (!eventCache.has(rows)) eventCache.set(rows, eventStudiesAnswer(rows))
  return eventCache.get(rows)
}

// ── routing ───────────────────────────────────────────────────────────────────────
const ok = (body) => ({ status: 200, body })
const notFound = (detail) => ({ status: 404, body: { detail } })

/**
 * @param {string} rawUrl  any URL form fetch accepts (relative or absolute)
 * @param {{ method?: string }} [init]
 * @param {number} [nowMs]
 * @returns {{status:number, body:any}|null}
 */
export function handleDemoRequest(rawUrl, init = {}, nowMs = Date.now()) {
  let u
  try { u = new URL(rawUrl, 'http://demo.local') } catch { return null }
  const p = u.pathname
  const q = u.searchParams
  const method = String(init?.method || 'GET').toUpperCase()
  const isBreadth = p.startsWith('/api/breadth-monitor')
  const isPos = p.startsWith('/api/positioning/')
  const isCot = p.startsWith('/api/cot/')
  const barsSym = (p.match(/^\/api\/bars\/([^/]+)$/) || [])[1]
  const breadthRec = barsSym ? breadthSymbolOf(decodeURIComponent(barsSym)) : null
  const isBars = !breadthRec && !!barsSym && /^(W|D)$/.test(q.get('tf') || '') && !q.has('warm') && !q.has('session')
  if (!isBreadth && !isPos && !isCot && !isBars && !breadthRec) return null

  const state = REPLAY ?? demoState(demoClock(nowMs))
  const today = state.clock.today
  // a replay answers the Breadth endpoints it can from the captured day; the rest go to the network
  if (REPLAY && !isBreadth) return null

  // a breadth symbol on /charts (any tf): synthetic candles, never the real series
  if (breadthRec) {
    if (method !== 'GET') return null
    const tf = String(q.get('tf') || 'D').toUpperCase()
    if (!/^(1|5|15|30|60|D|W|M)$/.test(tf)) return { status: 400, body: { detail: 'unsupported tf' } }
    return ok(breadthBarsAnswer(state, breadthRec, decodeURIComponent(barsSym).toUpperCase(), tf, nowMs, q.get('since'), q.get('session')))
  }

  if (isBreadth) {
    // custom metrics (2026-12-04): the REAL engine on the local server (BREADTH_CUSTOM_DEMO=1 seeds its session)
    if (p === '/api/breadth-monitor/custom' || p.startsWith('/api/breadth-monitor/custom/')) return null
    if (method !== 'GET') return null
    if (p === '/api/breadth-monitor') return ok(monitorAnswer(state, q))
    if (p === '/api/breadth-monitor/dates') return ok(datesAnswer(state, q))
    if (p === '/api/breadth-monitor/series') return ok(seriesAnswer(state, q))
    if (p === '/api/breadth-monitor/live') return ok(liveAnswer(state, nowMs))
    // the 5-second live tip (2026-12-04): the live row, a little different each ask
    if (p === '/api/breadth-monitor/live/tip') {
      const l = liveAnswer(state, nowMs)
      if (!l.session_live || l.superseded) return ok({ ok: false })
      const row = Object.fromEntries(Object.entries(l.row).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)))
      return ok({ ok: true, session_date: l.session_date, t: Math.round(nowMs / 1000), as_of: l.as_of, row, custom: {} })
    }
    if (p === '/api/breadth-monitor/event-studies') return ok(eventStudies(state))
    if (p === '/api/breadth-monitor/analogues') {
      const topN = clamp(Number(q.get('top_n')) || 5, 3, 10)
      const live = q.get('date') === 'live' ? liveAnswer(state, nowMs) : null
      const liveRow = live && !live.superseded ? live.row : null
      return ok(analoguesAnswer(state.stored.rows, { topN, liveRow }))
    }
    let m = p.match(/^\/api\/breadth-monitor\/session-path\/(\d{4}-\d{2}-\d{2})$/)
    if (m) {
      const lim = q.has('limit') ? Number(q.get('limit')) : PATH_LIMIT_DEFAULT
      if (!Number.isInteger(lim) || lim < 2 || lim > PATH_LIMIT_MAX) return { status: 422, body: { detail: 'limit must be 2..400' } }
      const uni = (q.get('universe') || 'uct').toLowerCase()
      if (uni !== 'uct' && !PATH_UNIVERSES.includes(uni)) {
        return { status: 400, body: { detail: 'intraday paths are recorded for uct, us, nyse and nasdaq' } }
      }
      return ok(sessionPathAnswer(state, m[1], lim, uni))
    }
    m = p.match(/^\/api\/breadth-monitor\/score-components\/(\d{4}-\d{2}-\d{2})$/)
    if (m) return ok(scoreComponentsAnswer(state, m[1]))
    // Drill lists: an empty list, so no real tickers (and no bar warming) ride on fake numbers.
    m = p.match(/^\/api\/breadth-monitor\/(\d{4}-\d{2}-\d{2}|live)\/drill\/([a-z0-9_]+)$/)
    if (m) return ok({ date: m[1] === 'live' ? state.clock.liveDate : m[1], metric: m[2], items: [] })
    if (/\/drill\/[a-z0-9_]+\/context$/.test(p)) return ok({ items: {} })
    if (p === '/api/breadth-monitor/reading') return notFound('Demo data: readings are not modeled')
    // the brief: the real server code, fed the demo's snapshot (see briefSnapshot)
    if (p === '/api/breadth-monitor/brief') {
      const cp = q.get('cp')
      return { forward: { url: `/api/breadth-monitor/brief/compose${cp ? `?cp=${encodeURIComponent(cp)}` : ''}`, method: 'POST', body: briefSnapshot(state, q) } }
    }
    return null
  }

  if (isPos && method === 'GET') {
    if (p === '/api/positioning/overview') return ok(positioningOverviewAnswer(state.stored, today))
    if (p === '/api/positioning/series') {
      const keys = (q.get('keys') || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
      const unknown = keys.filter(k => !POSITIONING_KEYS.includes(k))
      if (!keys.length) return { status: 400, body: { detail: 'keys is required' } }
      if (unknown.length) return { status: 400, body: { detail: `unknown keys: ${unknown.join(', ')}` } }
      return ok(positioningSeriesAnswer(state.stored, keys, (q.get('range') || '5y').toLowerCase()))
    }
    return null
  }

  if (isCot) {
    if (p === '/api/cot/symbols') return ok(cotSymbolsAnswer())
    if (p === '/api/cot/status') return ok(cotStatusAnswer(today))
    let m = p.match(/^\/api\/cot\/([A-Za-z0-9]{1,6})\/narratives$/)
    if (m) return ok({ symbol: m[1].toUpperCase(), rows: [] })
    m = p.match(/^\/api\/cot\/([A-Za-z0-9]{1,6})\/narrative$/)
    if (m) {
      // Never send synthetic facts to the UCT Agent's model: a canned line instead.
      return ok({ status: 'ok', text: 'Demo data: this note stands in for the UCT Agent\'s weekly read of the report. The positions above are synthetic.' })
    }
    m = p.match(/^\/api\/cot\/([A-Za-z0-9]{1,6})\/breakdown$/)
    if (m) {
      const sym = m[1].toUpperCase()
      if (!SYMBOL_NAMES[sym]) return ok({ symbol: sym, source: 'demo', state: 'no_record' })
      return ok(cotBreakdownAnswer(sym, Number(q.get('weeks')) || 52, today))
    }
    m = p.match(/^\/api\/cot\/([A-Za-z0-9]{1,6})$/)
    if (m && method === 'GET') {
      const sym = m[1].toUpperCase()
      if (!SYMBOL_NAMES[sym]) return notFound(`Unknown symbol ${sym}`)
      return ok(cotRowsAnswer(sym, Number(q.get('weeks')) || 52, today))
    }
    return null
  }

  if (isBars && method === 'GET') {
    const ticker = decodeURIComponent(p.split('/').pop())
    return ok(barsAnswer(state.stored, ticker, q.get('tf'), Number(q.get('bars')) || 600))
  }
  return null
}

export { HISTORY_START }

// ── /charts: a breadth symbol's bars (2026-12-04, intraday candles + the A/D tickers) ─────────────────────────
// The server serves a breadth series' 1-60 minute candles from its live minute record (breadth_minute_bars) and its
// D/W history from the daily store, today's daily candle built from the intraday record. These are the demo's
// SYNTHETIC equivalents, same shapes: intraday `t` = unix seconds of the bucket start (session-anchored at 9:30), D/W
// `t` = 'YYYY-MM-DD' (W keyed to its Friday), every observed candle `ohlc: 1`, and `live` / `live_poll_ms` while
// the newest candle forms. Net advancers (`adv_decline`) RESETS daily: each session opens near 0.
let BREADTH_SYMS = new Map()
/** `/api/breadth-symbols` (the real server's answer) → which symbols the demo answers bars for. */
export function setBreadthSymbols(payload) {
  const m = new Map()
  for (const r of payload?.symbols || []) {
    if (r?.symbol && r.metric) m.set(String(r.symbol).toUpperCase(), { metric: r.metric, universe: r.universe || 'uct' })
  }
  for (const [alias, canon] of Object.entries(payload?.aliases || {})) {
    const rec = m.get(String(canon).toUpperCase())
    if (rec) m.set(String(alias).toUpperCase(), rec)
  }
  BREADTH_SYMS = m
}
export function breadthSymbolOf(sym) {
  return BREADTH_SYMS.get(String(sym || '').toUpperCase()) || null
}

const DEMO_INTRADAY_TFS = { 1: 1, 5: 5, 15: 15, 30: 30, 60: 60 }
const DEMO_INTRADAY_SESSIONS = 5          // the record is going-forward only: a few sessions deep
const DEMO_OBSERVED_DAYS = 40             // older daily bars are bodies (net advancers: close only)
const DEMO_LIVE_POLL_MS = 2000

function demoRound(key, v) {
  return INT_KEYS.has(key) ? Math.round(v) : PRICE_KEYS.has(key) ? round(v, 2) : round(v, 2)
}

/** One session's 1m values, open → `upTo` (the demo's own walk), with the open of a resetting count near 0. */
function minuteValues(date, key, prevRow, curRow, upTo, universe) {
  const c = valueOf(curRow, key)
  if (c == null) return []
  const o = key === 'adv_decline'
    ? Math.round(c * 0.04 + rng(hashSeed(`adopen:${universe}:${date}`)).normal() * 25)
    : openOf(prevRow, curRow, key)
  return sessionPathFor(date, key, o, c, upTo, 100_000, universe)
}

/** 1m values → 1m candles: open = the minute's first reading (the prior minute's last), a small wick each side. */
function minuteCandles(date, key, values, universe) {
  const r = rng(hashSeed(`wick:${universe}:${date}:${key}`))
  const out = []
  let prev = null
  for (const [t, v] of values) {
    const o = prev == null ? v : prev
    const span = Math.max(Math.abs(v - o), key === 'adv_decline' ? 6 : Math.abs(v) * 0.0015 + 0.02)
    const h = demoRound(key, Math.max(o, v) + Math.abs(r.normal()) * span * 0.5)
    const l = demoRound(key, Math.min(o, v) - Math.abs(r.normal()) * span * 0.5)
    out.push({ t, o, h, l, c: v, v: 0, ohlc: 1 })
    prev = v
  }
  return out
}

/** The server's grids (bar_contract.grid_for): buckets from the 9:30 open, or (`clock`: a `session=eth` 60m read, which
 *  the server builds from 15m on CLOCK hours) ET clock floors — ET is a whole-hour UTC offset, so a unix floor is one. */
function aggregateMinutes(candles, date, minutes, clock = false) {
  if (minutes <= 1) return candles
  const open = nyEpoch(date, 9, 30)
  const span = minutes * 60
  const out = []
  for (const b of candles) {
    const start = clock ? Math.floor(b.t / span) * span : open + Math.floor((b.t - open) / span) * span
    const last = out[out.length - 1]
    if (last && last.t === start) {
      last.h = Math.max(last.h, b.h); last.l = Math.min(last.l, b.l); last.c = b.c
    } else out.push({ ...b, t: start })
  }
  return out
}

function fridayOf(iso) {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + ((5 - d.getUTCDay() + 7) % 7))
  return d.toISOString().slice(0, 10)
}

/** The server's `normalize_session`: 'rth' | 'eth' | null. */
function normSession(v) {
  const s = String(v ?? '').trim().toLowerCase()
  return (s === 'rth' || s === 'regular') ? 'rth' : (s === 'eth' || s === 'ext' || s === 'extended') ? 'eth' : null
}

/** `{bars, live}` for one breadth symbol at `tf` (synthetic). `session` as the server reads it: it picks the 60m grid
 *  and is echoed, because the chart drops a 60m answer whose `session` is not its key's ('60e' = eth). */
export function breadthBarsAnswer(state, rec, sym, tf, nowMs, since = null, sessionParam = null) {
  const session = DEMO_INTRADAY_TFS[tf] ? normSession(sessionParam) : null
  const clockGrid = tf === '60' && session === 'eth'
  const { metric, universe } = rec
  const view = row => (universe === 'uct' ? row : universeRow(row, universe))
  const rows = state.stored.rows
  const { clock, liveTarget } = state
  const live = clock.liveActive && liveTarget
  const liveRow = live ? mixedDay(view(rows[rows.length - 1]), view({ ...liveTarget, date: clock.liveDate })) : null
  const upToNow = Math.min(clock.minute, CLOSE_MIN - 1)
  // the forming minute moves every tick (a new reading every ~2 s)
  const formingJitter = (key, v) => {
    const j = rng(hashSeed(`tick:${universe}:${key}:${Math.floor(nowMs / DEMO_LIVE_POLL_MS)}`)).normal()
    return demoRound(key, v + j * (key === 'adv_decline' ? 9 : Math.max(0.05, Math.abs(v) * 0.002)))
  }
  const sessionCandles = (date, prevRow, curRow, upTo, forming) => {
    const vals = minuteValues(date, metric, prevRow, curRow, upTo, universe)
    const cs = minuteCandles(date, metric, vals, universe)
    if (forming && cs.length) {
      const b = cs[cs.length - 1]
      const c = formingJitter(metric, b.c)
      cs[cs.length - 1] = { ...b, c, h: Math.max(b.h, c), l: Math.min(b.l, c) }
    }
    return cs
  }
  const minutes = DEMO_INTRADAY_TFS[tf]
  const marketLive = !!(live && clock.marketOpen)
  let bars = []
  if (minutes) {
    const n = rows.length
    for (let i = Math.max(1, n - DEMO_INTRADAY_SESSIONS); i < n; i++) {
      bars.push(...aggregateMinutes(sessionCandles(rows[i].date, view(rows[i - 1]), view(rows[i]), CLOSE_MIN - 1, false), rows[i].date, minutes, clockGrid))
    }
    if (live) {
      bars.push(...aggregateMinutes(sessionCandles(clock.liveDate, view(rows[n - 1]), liveRow, upToNow, marketLive), clock.liveDate, minutes, clockGrid))
    }
  } else {
    const daily = []
    const n = rows.length
    for (let i = 1; i < n; i++) {
      const cur = view(rows[i])
      const c = valueOf(cur, metric)
      if (c == null) continue
      if (i >= n - DEMO_OBSERVED_DAYS) {
        const cs = sessionCandles(rows[i].date, view(rows[i - 1]), cur, CLOSE_MIN - 1, false)
        if (cs.length) {
          daily.push({ t: rows[i].date, o: cs[0].o, h: Math.max(...cs.map(b => b.h)), l: Math.min(...cs.map(b => b.l)), c: cs[cs.length - 1].c, v: 0, ohlc: 1 })
          continue
        }
      }
      const pc = valueOf(view(rows[i - 1]), metric)
      const o = metric === 'adv_decline' || pc == null ? c : pc       // a resetting count's body is its close alone
      daily.push({ t: rows[i].date, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 0 })
    }
    if (live) {
      const cs = sessionCandles(clock.liveDate, view(rows[n - 1]), liveRow, upToNow, marketLive)
      if (cs.length) daily.push({ t: clock.liveDate, o: cs[0].o, h: Math.max(...cs.map(b => b.h)), l: Math.min(...cs.map(b => b.l)), c: cs[cs.length - 1].c, v: 0, ohlc: 1 })
    }
    if (tf === 'W' || tf === 'M') {
      const wk = []
      for (const b of daily) {
        const key = tf === 'W' ? fridayOf(b.t) : `${b.t.slice(0, 8)}01`
        const last = wk[wk.length - 1]
        if (last && last.t === key) {
          last.h = Math.max(last.h, b.h); last.l = Math.min(last.l, b.l); last.c = b.c
          if (b.ohlc !== 1) delete last.ohlc
        } else wk.push({ ...b, t: key })
      }
      bars = wk
    } else bars = daily
  }
  const state_ = minutes ? (marketLive ? 'live' : 'closed') : undefined
  const body = { ticker: sym, tf, bars, demo: true }
  if (minutes) {
    Object.assign(body, { session, live: state_, provisional: universe !== 'uct', newest_bar_is_forming: state_ === 'live' })
    if (state_ === 'live') body.live_poll_ms = DEMO_LIVE_POLL_MS
    if (since != null && Number.isFinite(Number(since))) {
      const s = Number(since) > 1e10 ? Math.floor(Number(since) / 1000) : Number(since)
      body.bars = bars.filter(b => b.t >= s)
      body.delta = true
    }
  }
  return body
}
