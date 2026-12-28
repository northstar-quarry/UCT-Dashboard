// THE PURE PARTS OF THE SWEEP (unit-tested in lib.test.mjs): New York time, the candle comparison, the staged-paint rule,
// the verdict of one switch, the ledger, the PNG reader of the pixel check, and the tables.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { inflateSync } from 'node:zlib'

export const GOAL_MS = 60
/** a frame is on the screen one refresh after the frame callback that saw it */
export const PRESENT_MS = 16.7
/** a paint this late came from the app's own hang bound (it paints at 4.01-4.05 s): a hang, whatever it then shows */
export const HANG_MS = 4000
/** every 5th switch is watched this long, so a lake join that lands late is seen */
export const LONG_WATCH_MS = 2500

// ── New York time ───────────────────────────────────────────────────────────
const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
const offCache = new Map()
/** New York's offset from UTC, in seconds, at unix second `real` */
export function nyOff(real) {
  const h = Math.floor(real / 3600)
  let o = offCache.get(h)
  if (o === undefined) {
    const p = {}; for (const x of NY.formatToParts(new Date(h * 3600000))) p[x.type] = Number(x.value)
    o = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000 - h * 3600
    if (offCache.size > 50000) offCache.clear()
    offCache.set(h, o)
  }
  return o
}
/** the chart draws intraday times as the New York wall clock: back to unix seconds */
export function fromChart(t) { const edt = t + 14400; return nyOff(edt) === -14400 ? edt : t + 18000 }
export const nyMin = (real) => Math.floor(((((real + nyOff(real)) % 86400) + 86400) % 86400) / 60)
export const nyDayNo = (real) => Math.floor((real + nyOff(real)) / 86400)
export const nyDate = (real) => new Date((real + nyOff(real)) * 1000).toISOString().slice(0, 10)
export const isRthNow = (sec) => { const d = new Date((sec + nyOff(sec)) * 1000).getUTCDay(); const m = nyMin(sec); return d > 0 && d < 6 && m >= 570 && m < 960 }
export const isIntraday = (tf) => /^\d+$/.test(String(tf))

/** one time for both sides: intraday unix seconds; D/W/M 'YYYY-MM-DD' */
export function normTime(t, tf, { chart = false } = {}) {
  if (isIntraday(tf)) { let n = Number(t); if (n > 1e11) n = Math.round(n / 1000); return chart ? fromChart(n) : n }
  if (typeof t === 'string' && /^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10)
  let n = Number(t); if (n > 1e11) n = Math.round(n / 1000)
  return new Date(n * 1000).toISOString().slice(0, 10)
}

/** Is the bar at normalized time `t` still forming at `nowSec`? `flag`: the server said its newest bar is. */
export function isForming(t, tf, nowSec, { flag = null, newestSrv = null } = {}) {
  if (flag === true && newestSrv != null && t >= newestSrv) return true
  if (isIntraday(tf)) return t + Number(tf) * 60 > nowSec
  const today = nyDate(nowSec)
  if (tf === 'W') return Date.parse(t) + 7 * 86400000 > Date.parse(today)
  if (tf === 'M') return t.slice(0, 7) === today.slice(0, 7)
  return t >= today && nyMin(nowSec) < 975
}

// ── a bar still settling (2026-12-15) ──────────────────────────────────────
/**
 * In a live session a bar that has JUST closed is still taking the market's late prints (its volume above all), on the chart and
 * on the server alike: the 2026-12-15 16:32Z sweep scored 12 such volumes growing 1.5-30% after the paint as "staged", and 14 the
 * chart drew bigger than a reference read a moment earlier as "candles differ". A closed bar whose close is at most GRACE before
 * the switch (or after it: it was forming then) is SETTLING: a change of it after the first paint, or a difference of it from the
 * server reference, is counted apart (`settling`), never a failure. A bar that closed more than GRACE before the switch is held
 * as strictly as before. GRACE: sweep.mjs --settle-grace-min (env SETTLE_GRACE_MIN), default 5 minutes; 0 turns it off.
 */
export const SETTLE_GRACE_SEC = 300
const nyMidnight = (utcDay0) => utcDay0 - nyOff(utcDay0 + 43200)   // New York's midnight of the date whose UTC midnight is utcDay0
/** when the bar at normalized time `t` closes, unix seconds: intraday its period's end; D 16:15 New York of its day (isForming's
 *  rule); W / M the first New York midnight after its week / month */
export function closeAt(t, tf) {
  if (isIntraday(tf)) return Number(t) + Number(tf) * 60
  const d0 = Date.parse(t) / 1000
  if (tf === 'W') return nyMidnight(d0 + 7 * 86400)
  if (tf === 'M') { const d = new Date(d0 * 1000); return nyMidnight(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000) }
  return nyMidnight(d0) + 975 * 60
}
/** is the CLOSED bar at normalized time `t` still settling for a switch at unix second `switchSec`? (the caller excuses a forming bar
 *  first). Its close at most `graceSec` before the switch, or after it. graceSec 0 or no switch time: never. */
export const isSettling = (t, tf, switchSec, graceSec = SETTLE_GRACE_SEC) => graceSec > 0 && switchSec != null && closeAt(t, tf) >= switchSec - graceSec

/** one share, or a hundredth of a percent: rounding of fractional volumes, not a wrong candle */
const volRounds = (a, b) => Math.abs(a - b) <= 1 || Math.abs(a - b) <= 1e-4 * Math.abs(b)
/** Two prices that differ only below the cent: both a dollar or more, the same once rounded to the cent, AND less than a cent
 *  apart. The last is not the same thing: in binary 2.125 and 2.135, a real cent apart, both round to 2.13. */
const subPenny = (a, b) => Number(a) >= 1 && Number(b) >= 1 && Math.abs(a - b) < 0.01 - 1e-9 && Math.round(a * 100) === Math.round(b * 100)
/** the same price at 4 decimals, a dollar and up (and less than one 0.0001 step apart: see subPenny's note) */
export const same4 = (a, b) => a >= 1 && b >= 1 && Math.abs(a - b) < 1e-4 - 1e-9 && Math.round(a * 1e4) === Math.round(b * 1e4)
/** A volume drawn one way and then another: null (the same, or one could not be read: undefined), 'volume' (1% or more, or the bar
 *  came or went: null), 'volumeSmall' (less) */
export const volumeKind = (v, w) => v === undefined || w === undefined || v === w ? null : v == null || w == null ? 'volume' : Math.abs(w - v) * 100 >= Math.abs(v) ? 'volume' : 'volumeSmall'
/** the staged check's rules, written into every record: two runs that differ in one of them cannot be compared (sumsweep.py) */
// (design 7) 'range-moved-view': a range press's first paint is its view's move (page-probe viewThere), the views read in order (viewSteps)
export const STAGED_RULES = ['lost-newest', 'volume-1pct', 'invisible-both', 'range-moved-view']
/** A bar [t, o, h, l, c, v] drawn one way and then another (page-probe changeKind is the same rule): null | volumeKind's |
 *  'invisible' (all four prices the same at 4 decimals, a dollar and up, the volume read on both sides and moved by under 1%) | 'changed' */
export function changeKind(p, b) {
  const volRead = p[5] != null && b[5] != null
  if ([1, 2, 3, 4].every((i) => p[i] === b[i])) return volumeKind(p[5], b[5])
  if (!volRead || ![1, 2, 3, 4].every((i) => (p[i] == null && b[i] == null) || same4(p[i], b[i]))) return 'changed'
  return volumeKind(p[5], b[5]) === 'volume' ? 'volume' : 'invisible'
}
const eq = (a, b) => Math.abs(Number(a) - Number(b)) <= 1e-6 * Math.max(1, Math.abs(Number(b)))

// ── the day's scheduled regular close (2026-12-25) ──────────────────────────
// The app's own calendar (app/src/lib/marketClock/market_calendar.json, the file sessionCalendar.js reads; read here as JSON
// because node cannot import it the way vite does). ⚰️ A fixed 16:00 close, with the early-close excuse switched off for the
// newest day, made every RTH chart drawn correctly to a half day's 13:00 close "behind the server" by the post-market rows
// /api/bars holds (it does not filter by session): c-r3n (2026-12-24 19:58 ET) counted 1274 of 1282 switches wrong, 5 real.
// UCT_MARKET_CALENDAR names another copy. A missing calendar is an error, never a silent 16:00 (that is the bug).
const CALENDAR_URL = new URL('../../../app/src/lib/marketClock/market_calendar.json', import.meta.url)
let calendar = null
export function loadCalendar(path = process.env.UCT_MARKET_CALENDAR || CALENDAR_URL) {
  const j = JSON.parse(readFileSync(path, 'utf8'))
  const hm = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + m }
  if (!Array.isArray(j.early_closes) || !j.sessions || !j.coverage_start || !j.horizon) throw new Error(`market calendar ${path}: not the expected shape`)
  return { from: j.coverage_start, to: j.horizon, close: hm(j.sessions.close), early: new Map(j.early_closes.map((e) => [e.date, hm(e.close)])) }
}
/** New York minute the regular session of NY day number `dayNo` (nyDayNo) closes: 13:00 on an early close, else 16:00;
 *  null outside the calendar's coverage (the caller falls back to what the drawn bars say). */
export function rthCloseMin(dayNo) {
  if (!calendar) {
    try { calendar = loadCalendar() } catch (e) { throw new Error(`switch-rig: the market calendar cannot be read (${e.message}); set UCT_MARKET_CALENDAR or check out app/src/lib/marketClock/market_calendar.json`) }
  }
  const iso = new Date(dayNo * 86400000).toISOString().slice(0, 10)
  if (iso < calendar.from || iso > calendar.to) return null
  return calendar.early.get(iso) ?? calendar.close
}

/**
 * The drawn visible bars against the server's answer of the same key. Bars are [t, o, h, l, c, v]; drawn times as the chart
 * holds them. Returns {compared, diff:[{t, what, drawn, server}], nDiff, kinds, settling, settlingBars, refBehind}. The forming bar
 * is excused; a SETTLING bar's difference (isSettling: closed at most `graceSec` before `switchSec`, the switch's unix second; default
 * nowSec) goes to `settling`, not `diff`. `compared` 0: nothing was compared (never a pass).
 * REFERENCE BEHIND (2026-12-15): drawn bars newer than the server's newest are the reference's age, not the chart's fault (the 16:32Z
 * sweep had charts 2-44 bars ahead of a reference read earlier): only the overlap is compared and `refBehind` counts the bars past it.
 */
export function compareBars({ tf, eth = false, drawn, srv, forming = null, nowSec, atEdge = true, switchSec = null, graceSec = SETTLE_GRACE_SEC }) {
  const T = String(tf), intr = isIntraday(T)
  const S = new Map((srv || []).map((b) => [normTime(b[0], T), b]))
  const D = (drawn || []).map((b) => [normTime(b[0], T, { chart: true }), ...b.slice(1)])
  const diff = []
  if (!S.size || !D.length) return { compared: 0, diff, nDiff: 0, rounding: 0, kinds: {}, settling: 0, refBehind: 0 }
  const keys = [...S.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const srvFirst = keys[0], srvNewest = keys[keys.length - 1], lastT = D[D.length - 1][0], firstT = D[0][0]
  const form = (t) => isForming(t, T, nowSec, { flag: forming, newestSrv: srvNewest })
  const settles = (t) => isSettling(t, T, switchSec ?? nowSec, graceSec)
  let compared = 0, volCompared = 0, volRound = 0, ahead = 0
  const rounding = []   // bars whose prices differ only below the cent: listed, never a failure
  const settling = []   // differences of bars still settling: listed apart, never a failure
  for (const d of D) {
    const [t, o, h, l, c, v] = d
    if (t < srvFirst) continue
    if (form(t)) continue
    const s = S.get(t)
    if (!s) { if (t > srvNewest) ahead++; else diff.push({ t, what: 'drawn-not-on-server', drawn: [o, h, l, c] }); continue }
    compared++
    // (a line or area chart draws closes only)
    const pairs = o == null ? [[c, s[4]]] : [[o, s[1]], [h, s[2]], [l, s[3]], [c, s[4]]]
    const ohlcOk = pairs.every(([x, y]) => eq(x, y)), rounded = !ohlcOk && pairs.every(([x, y]) => eq(x, y) || subPenny(x, y) || same4(x, y))
    if (rounded) rounding.push({ t, drawn: [o, h, l, c], server: s.slice(1, 5) })
    let bad = null
    if (!ohlcOk && !rounded) bad = { t, what: 'ohlc', drawn: [o, h, l, c], server: s.slice(1, 5) }
    else if (v != null && s[5] != null && !(t === lastT && !intr)) { volCompared++; if (!eq(v, s[5])) { if (volRounds(v, s[5])) volRound++; else bad = { t, what: 'volume', drawn: v, server: s[5] } } }
    if (bad) (settles(t) ? settling : diff).push(bad)
  }
  // server bars inside the drawn window that the chart does not draw (a regular-hours chart drops the others by design).
  // A regular-hours bar starts at or after 09:30 and before the DAY'S SCHEDULED close (the calendar above: 13:00 on a half
  // day), the newest day included. Outside the calendar's years only: an early-close day's late prints are not missing
  // candles (a day whose drawn candles all start before 13:00), unless it is the newest day.
  const has = new Set(D.map((d) => d[0]))
  const late = intr ? new Set(D.filter((d) => nyMin(d[0]) >= 780).map((d) => nyDayNo(d[0]))) : null
  const lastDay = intr ? nyDayNo(lastT) : null
  const eligible = (t) => {
    if (!intr || eth) return true
    const m = nyMin(t), day = nyDayNo(t); if (m < 570) return false
    const close = rthCloseMin(day); if (close != null) return m < close
    if (m >= 960) return false
    return m < 780 || late.has(day) || day === lastDay
  }
  for (const t of keys) if (t >= firstT && t <= lastT && !has.has(t) && eligible(t) && !form(t)) diff.push({ t, what: 'server-not-drawn', server: S.get(t).slice(1, 5) })
  if (atEdge) { const newer = keys.filter((t) => t > lastT && eligible(t) && !form(t)); if (newer.length) diff.push({ t: newer[newer.length - 1], what: `behind the server by ${newer.length} bar(s)` }) }
  const kinds = {}; for (const x of diff) { const k = x.what.replace(/\d+/g, 'N'); kinds[k] = (kinds[k] || 0) + 1 }
  if (rounding.length) kinds.rounding = rounding.length   // (its own kind: not in nDiff)
  return { compared, volCompared, volRound, rounding: rounding.length, roundingBars: rounding.slice(0, 5), diff: diff.slice(0, 40), nDiff: diff.length, kinds, settling: settling.length, settlingBars: settling.slice(0, 5), refBehind: ahead }
}

// ── a jump that looks like a split nobody applied ────────────────────────────
export const SPLIT_GAP = 1.6
/**
 * The overnight jumps of 1.6x and more in what the chart drew: [{t, from, to, x, newest}]. The server's answer holds the same
 * jump, so comparing the two can never see it. A jump that does not last (one bad print) is left out; a real one (news) is
 * not told apart: the list is "possible", never a failure. D/W/M: between two bars; intraday: between two days.
 */
export function splitJumps({ tf, drawn }) {
  const B = (drawn || []).filter((b) => b && b[4] > 0.05), out = [], intr = isIntraday(tf)
  const med = (a) => { const v = a.slice().sort((x, y) => x - y); return v[v.length >> 1] }
  for (let i = 1; i < B.length; i++) {
    if (intr && Math.floor(Number(B[i][0]) / 86400) === Math.floor(Number(B[i - 1][0]) / 86400)) continue
    const from = B[i - 1][4], to = B[i][1] ?? B[i][4]; if (!(to > 0)) continue
    const x = Math.max(to / from, from / to); if (x < SPLIT_GAP) continue
    const before = med(B.slice(Math.max(0, i - 5), i).map((b) => b[4])), after = med(B.slice(i, i + 5).map((b) => b[4]))
    if (Math.max(after / before, before / after) < 1.4) continue
    out.push({ t: normTime(B[i][0], tf, { chart: true }), from, to, x: Math.round(x * 100) / 100, newest: i === B.length - 1 })
  }
  return out
}

// ── staged paint ────────────────────────────────────────────────────────────
/**
 * Did a chart's picture change after its first paint of the new symbol? `c` = page-probe's chart record: first (the first
 * frame's cheap state), log (later per-frame states), snaps (the drawn visible bars' summaries; the first is the base).
 * {staged: [reasons], deep: n rows joined off screen, read: was there a base and at least one later look}
 * A live append is fine: the newest bar may move, and up to two bars newer than the first paint's may appear.
 * Older rows joined LEFT of the view change nothing drawn: `deep`, not staged (--strict counts it).
 */
/**
 * (rig design 7, 2026-12-27) THE VIEWS OF ONE WATCH IN THE ORDER THEY WERE READ: [{at, fr, tr, ...}]. page-probe reads the first
 * paint again one frame later (`first`, its `at`: ms after the first frame; design 6 did not record it: the base snapshot's, taken in
 * the same callback) and logs every later change (`log`). That callback can run frames late (583 ms on the slow device while ~50,000
 * history rows land), so log entries can be OLDER than `first`: design 6 compared them with it all the same and read the order
 * backwards ("origin -> right edge" for a move to the origin). Each view is held against the EARLIEST one here, so the order and the
 * moment of a move are the real ones. A watch with two clearly different views reads staged as before; with a late callback the
 * reference is the earliest read, not the late one, so a change within about the tolerance (1.5 bars) can read either way. (The first
 * frame's own read, taken before that frame was drawn, stays out, as before.)
 */
export function viewSteps(c) {
  if (!c || !c.first) return []
  const snap0 = (c.snaps || [])[0]
  const at1 = c.first.at ?? (snap0 && snap0.label === 'first' ? snap0.at : 0) ?? 0
  const log = c.log || []
  return [...log.filter((s) => s.at < at1), { ...c.first, at: at1 }, ...log.filter((s) => !(s.at < at1))]
}
export function stagedOf(c, { target = null } = {}) {
  const why = []
  const snaps = (c.snaps || []).filter((s) => !s.err)
  const base = snaps[0], later = snaps.slice(1)
  if (!c.first || !base || !later.length) return { staged: why, deep: 0, read: false }
  const app = Math.max(0, ...later.map((s) => s.app || 0))
  // the bars in view grew beyond the live append (at most 2 bars in the second the chart is watched)
  const grew = later.find((s) => s.visN - base.visN > Math.min(app, 2) + 1)
  if (grew) why.push(`filled ${base.visN}->${grew.visN} visible bars at +${grew.at} ms`)
  const shrank = later.find((s) => base.visN - s.visN > 1 && s.rows < base.rows)
  if (shrank) why.push(`lost visible bars ${base.visN}->${shrank.visN} at +${shrank.at} ms`)
  // the biggest move of one price and of one volume over the whole watch, with its share of what it was
  const bigOf = (k) => { const v = later.map((s) => s.big?.[k]).filter(Boolean).sort((x, y) => y.by - x.by)[0]; return v ? { ...v, pct: v.from ? Math.round((1e6 * v.by) / Math.abs(v.from)) / 1e4 : null } : null }
  const change = { price: bigOf('price'), volume: bigOf('volume') }
  const said = [change.price && `price ${change.price.from} -> ${change.price.to}, ${change.price.pct}%`, change.volume && `volume ${change.volume.from} -> ${change.volume.to}, ${change.volume.pct}%`].filter(Boolean).join('; ')
  const ch = later.find((s) => s.changed > 0); if (ch) why.push(`${ch.changed} candle(s) changed at +${ch.at} ms${said ? ` (biggest ${said})` : ''}`)
  const invisible = Math.max(0, ...later.map((s) => s.invisible || 0)), volSmall = Math.max(0, ...later.map((s) => s.volSmall || 0)), volStaged = Math.max(0, ...later.map((s) => s.volStaged || 0))
  // a volume alone, on a closed bar, by 1% or more
  const vs = later.find((s) => s.volStaged > 0); if (vs) why.push(`${vs.volStaged} volume bar(s) changed at +${vs.at} ms (biggest ${change.volume.from} -> ${change.volume.to}, ${change.volume.pct ?? '-'}%)`)
  // the newest closed bar of the first paint gone, or the bars slid along under the view, however many are in view
  const gone = later.find((s) => s.gone != null); if (gone) why.push(`newest closed bar gone at +${gone.at} ms`)
  else {
    const sh = later.find((s) => s.shift && (s.shift[0] - Math.min(app, 2) > 1 || s.shift[1] > 1 || s.shift[2] > (s.edge ? 0 : 1)))
    if (sh) why.push(`bars shifted at +${sh.at} ms (${sh.shift[0]} off the left, ${sh.shift[1]} older in, ${sh.shift[2]} off the right)`)
  }
  const ins = later.find((s) => s.inserted > 0); if (ins) why.push(`${ins.inserted} candle(s) added inside the view at +${ins.at} ms`)
  const rem = later.find((s) => s.removed > 0); if (rem) why.push(`${rem.removed} candle(s) removed from the view at +${rem.at} ms`)
  if (app > 2) why.push(`${app} newer bars appended (a stale first paint)`)
  const tol = 1.5 + Math.min(app, 2)
  const vw = viewSteps(c), v0 = vw[0]
  const mv = v0 && vw.find((s) => s.fr != null && v0.fr != null && (Math.abs(s.fr - v0.fr) > tol || Math.abs(s.tr - v0.tr) > tol))
  if (mv) why.push(`view moved (${v0.fr}/${v0.tr} -> ${mv.fr}/${mv.tr} bars) at +${mv.at} ms`)
  if (target) { const left = (c.log || []).find((s) => s.sym && s.sym !== target); if (left) why.push(`flipped back to ${left.sym} at +${left.at} ms`) }
  const last = later[later.length - 1]
  const deep = Math.max(0, (last.rows || 0) - (base.rows || 0) - app)
  // (2026-12-15) closed bars still settling (page-probe: closed at most its grace before the first paint) that changed: apart, never staged
  const settling = Math.max(0, ...later.map((s) => s.settling || 0)), settlingBar = later.find((s) => s.setl)?.setl[0] || null
  return { staged: why, deep: deep > 1 ? deep : 0, read: true, invisible, volSmall, volStaged, change: change.price || change.volume ? change : null, example: later.find((s) => s.exInv)?.exInv[0] || null, settling, settlingBar }
}

// ── the verdict of one switch ───────────────────────────────────────────────
/**
 * raw: page-probe finished(); checks: [{id, tf, status, noData, drawn, srv, ...}] (the accuracy answers); extra: {errors: [],
 * pixel: {id: 'blank'|null}, strict}. Returns {status, ms, charts, checks: {a,b,c,d}, why, pass}. A check is true, false or
 * null (could not be read: never counted as a pass).
 */
/**
 * A chart that never drew at a date: is there truly nothing there? `at`: {daily, rows}, the days and the chart's own bars the server
 * has at or before it (null: could not be asked); `msg`: the app's "no bars" message, if it shows one. ⛔ Candles on the server are
 * a blank chart whatever the message says; a ticker that traded then, with no bars of this timeframe, must at least say so.
 */
export function nothingAt(at, msg, oldestMs = null) {
  const said = msg ? `, though the chart says "${msg.text}"` : ', and the chart says nothing'
  if (!at || at.rows == null) return msg ? { none: true, note: `${msg.text} (not verified: the server could not be asked)` } : { why: 'no message, and the server could not be asked about that date' }
  if (at.rows > 0) return { why: `the server has ${at.rows} bars at that date${said}` }
  if (at.daily === 0) return { none: true, note: oldestMs == null ? 'no bars at that date' : `its first day is ${new Date(oldestMs).toISOString().slice(0, 10)}, after the date` }
  return msg ? { none: true, note: msg.text } : { why: 'no bars of this timeframe at that date, and the chart does not say so' }
}
/** may an unshown chart have nothing to show for a reason the server must confirm? */
export const asksThePast = (ch, view) => ch.ms == null && (view?.kind === 'date' || view?.kind === 'range' || ch.msg?.kind === 'date')
export function judge(raw, checks, { errors = [], pixel = {}, strict = false, view = null, sessions = null, switchSec = null, graceSec = SETTLE_GRACE_SEC } = {}) {
  const by = new Map((checks || []).map((x) => [x.id, x]))
  const why = [], out = []
  if (raw.status === 'no-input' || raw.status === 'superseded' || raw.status === 'none') return { status: 'void', ms: null, charts: [], checks: { a: null, b: null, c: null, d: null }, why: [raw.status], pass: false }
  let a = true, b = true, c = true, d = true
  for (const ch of raw.charts) {
    const k = by.get(ch.id) || null
    const dg = (raw.diag || []).find((x) => x.tf === ch.tf) || null
    const r = { id: ch.id, tf: ch.tf, key: `${raw.sym}_${ch.tf}`, ms: null, sincePaint: ch.sincePaint ?? null, from_source: ch.fromSource ?? null, from_ext: ch.fromExt ?? null, rigMs: ch.passMs == null ? null : Math.round(ch.passMs + 17), from: ch.before ? `${ch.before.sym}_${ch.before.tf}` : null, noData: false, staged: [], deep: 0, mism: null, blank: null, hang: false,
      painted: dg?.painted ?? null, reason: dg?.reason ?? null, devWhy: dg?.why ?? null, pre: dg?.pre ?? null, route: dg?.route ?? null, gate: dg?.gate ?? null, pack: dg?.pack ?? null, wait: dg?.wait ?? null, join: dg?.join ?? null, lag: dg?.lag ?? null, ops: dg?.ops ?? null, rt: dg?.rt ?? null,
      // (#4554) what kept a forced prepare-route switch's rows off the screen; a pane can have more than one record
      hold: [...new Set((raw.diag || []).filter((x) => x.tf === ch.tf && x.hold).map((x) => x.hold))].join(',') || null }
    out.push(r)
    if (ch.msg) r.msg = ch.msg.text   // the app's own "nothing to show", on every switch
    if (ch.injected != null) r.injected = ch.injected
    if (ch.ms == null) {
      if (k && k.noData) { r.noData = true; r.note = ch.msg?.text || 'the server has no bars of it'; continue }
      let blamed = ''
      if (view?.kind === 'date' || ch.msg?.kind === 'date') {
        const x = nothingAt(k?.past?.at?.[ch.id], ch.msg, k?.past?.oldestMs)
        if (x.none) { r.noData = true; r.note = x.note; continue }
        blamed = x.why
      } else if (view?.kind === 'range' && ch.before && ch.now && ch.rowsNow != null && ch.now.fr >= ch.rowsNow - 2) {
        const o = k?.past?.oldestMs
        if (o == null) blamed = 'every bar the chart holds is in view, and the server could not be asked for older ones'
        else if (ch.oldestMs != null && ch.oldestMs - o > (ch.tf === 'M' ? 45 : 14) * 86400000) blamed = `every bar the chart holds is in view, but the server has older ones: from ${new Date(o).toISOString().slice(0, 10)}, the chart from ${new Date(ch.oldestMs).toISOString().slice(0, 10)}`
        else return { status: 'no-change', ms: null, charts: [], checks: { a: null, b: null, c: null, d: null }, why: ['the view already showed every bar the server has'], pass: !errors.length }
      } else if (ch.msg) blamed = `it says "${ch.msg.text}", the server has bars`
      r.hang = true; a = false; d = false
      why.push(`${ch.tf}: never shown (the pane shows ${ch.now ? `${ch.now.sym}_${ch.now.tf}` : 'nothing'}${blamed ? `; ${blamed}` : ''})`)
      continue
    }
    r.ms = Math.round(Math.max(0, ch.ms) + PRESENT_MS)
    if (r.ms >= HANG_MS) { r.hang = true; d = false; why.push(`${ch.tf}: HANG ${r.ms} ms`) }
    if (r.ms > GOAL_MS) { a = false; why.push(`${ch.tf}: late ${r.ms} ms`) }
    const sg = stagedOf(ch, { target: raw.sym })
    r.staged = sg.staged; r.deep = sg.deep; r.invisible = sg.invisible || 0; r.volSmall = sg.volSmall || 0; r.volStaged = sg.volStaged || 0
    if (sg.settling) { r.settling = sg.settling; r.settlingBar = sg.settlingBar }   // a just-closed bar that changed: never staged
    if (sg.change) r.change = sg.change   // the biggest price and volume move after the first paint
    if (sg.example) r.invisibleBar = sg.example
    if (!sg.read) { if (b) b = null; r.stagedUnread = true }
    if (sg.staged.length) { b = false; why.push(`${ch.tf}: STAGED ${sg.staged.join(', ')}`) }
    else if (strict && sg.deep) { b = false; why.push(`${ch.tf}: STAGED(strict) ${sg.deep} older rows joined off screen`) }
    const px = pixel[ch.id]
    if (ch.blank || px) { r.blank = ch.blank || px; d = false; why.push(`${ch.tf}: BLANK ${r.blank}`) }
    if (!k || k.err || k.status !== 200 || !k.drawn || !k.srv) { if (c) c = null; r.accUnread = k ? k.err || `http ${k.status}` : 'not asked' }
    else if (k.noData) { c = false; r.mism = { compared: 0, nDiff: 1, kinds: { 'server has no rows, the chart draws some': 1 }, diff: [] }; why.push(`${ch.tf}: the server has no rows, the chart draws some`) }
    else {
      const m = compareBars({ tf: ch.tf, eth: k.eth, drawn: k.drawn, srv: k.srv, forming: k.forming, nowSec: k.nowSec, atEdge: k.atEdge !== false, switchSec, graceSec })
      r.mism = m; r.volRead = !!k.volRead; r.eth = !!k.eth; r.readAt = k.nowSec ?? null
      if (m.refBehind) r.refBehind = m.refBehind   // drawn bars newer than the reference: its age, only the overlap compared
      // the session the chart was set to (sweep.mjs, the `session` surface): a regular-hours chart never draws a pre- or post-market
      // bar, and one just pressed to extended hours draws some
      const set = isIntraday(ch.tf) ? sessions?.[ch.id] : null
      if (set) r.set = set
      if (set === 'rth' && k.eth) { r.wrongSession = true; c = false; why.push(`${ch.tf}: A REGULAR-HOURS CHART DRAWS EXTENDED-HOURS BARS`) }
      else if (set === 'eth' && view?.kind === 'session' && !k.eth) { r.wrongSession = true; c = false; why.push(`${ch.tf}: pressed to extended hours, and it draws no such bar`) }
      // behind the server: what the app's own store says of the key, and the newest bar of each side
      if (Object.keys(m.kinds).some((x) => x.startsWith('behind the server'))) {
        const D = k.drawn.map((b) => normTime(b[0], ch.tf, { chart: true })), V = k.srv.map((b) => normTime(b[0], ch.tf)), max = (a) => a.reduce((x, y) => (x == null || y > x ? y : x), null)
        r.behind = { ...(k.store || { unread: 'not asked' }), newestDrawn: max(D), newestServer: max(V) }
      }
      const jumps = splitJumps({ tf: ch.tf, drawn: k.drawn }); if (jumps.length) r.jumps = jumps.slice(-3)
      if (m.nDiff) { c = false; why.push(`${ch.tf}: CANDLES ${m.nDiff} differ ${JSON.stringify(m.kinds)} first ${JSON.stringify(m.diff[0]).slice(0, 200)}`) }
      else if (!m.compared) { if (c) c = null; r.accUnread = 'nothing compared' }
    }
  }
  if (errors.length) { d = false; why.push(`page error: ${errors[0].slice(0, 160)}`) }
  const scored = out.filter((r) => !r.noData)
  if (!scored.length) return { status: 'nodata', ms: null, charts: out, checks: { a: null, b: null, c: null, d: errors.length ? false : null }, why, pass: !errors.length }
  const mss = scored.map((r) => r.ms); const ms = mss.some((x) => x == null) ? null : Math.max(...mss)
  const ok = a !== false && b !== false && c !== false && d !== false
  return { status: scored.some((r) => r.hang) ? 'hang' : 'shown', ms, charts: out, checks: { a, b, c, d }, why, pass: ok }
}

/** Did an --inject run's check catch what was broken? */
export function injectCaught(mode, v) {
  if (mode === 'staged') return v.checks.b === false
  if (mode === 'newest') return v.checks.b === false && v.charts.some((c) => c.staged?.some((w) => w.startsWith('newest closed bar gone')))   // by its own rule, not another's luck
  if (mode === 'candle') return v.checks.c === false
  if (mode === 'blank') return v.checks.d === false && v.charts.some((r) => r.blank)
  return false
}

// ── the requests of a slow switch ────────────────────────────────────────────
export const SLOW_MS = 1000
/** a switch over a second, or one with a chart that never showed */
export const wantsNet = (v) => v.status !== 'void' && v.charts.some((c) => c.ms == null || c.ms > SLOW_MS)
// what picks the bars or the stored piece; nothing else of a query is written down
const CHART_PARAMS = new Set(['tf', 'bars', 'session', 'since', 'to', 'warm', 'pit', 'rth_rows', 'rtc', 'd', 'r', 'c', 'o', 'n', 'sym', 'symbol'])
/** a request's path and chart parameters, or null: not /api/bars (or bars-history) or /api/hist */
export function chartUrl(name) {
  let u; try { u = new URL(name, 'https://x') } catch { return null }
  if (!/^\/api\/(bars|bars-history|hist)(\/|$)/.test(u.pathname)) return null
  const q = [...u.searchParams].filter(([k]) => CHART_PARAMS.has(k)).map(([k, v]) => `${k}=${v}`).join('&')
  return u.pathname + (q ? `?${q}` : '')
}
const r1 = (x) => Math.round(x * 10) / 10
/**
 * The record's `net`: times in ms from the key or click (negative: already on its way). `page`: the probe's net();
 * `pending`: [{url, wallMs}] sent and not answered when it was read (Resource Timing has no entry for those). A time the
 * browser does not give (0) is null.
 */
/** `failed`: [{url, wallMs, endWallMs, error}]. A request sent before this page began (page.origin) is an earlier page's: the browser
 *  never says how those ended, so they would stay unfinished to the end of the run. */
export function netOf(page, pending = [], failed = []) {
  if (page.t0 == null) return { requests: [], unfinished: [], bufferFull: false, why: 'the input was never seen' }
  const rel = (x) => (x > 0 ? r1(x - page.t0) : null)
  const requests = page.e.map(([name, s, q, b, e, size, status, protocol]) => ({ url: chartUrl(name), startTime: r1(s - page.t0), requestStart: rel(q), responseStart: rel(b), responseEnd: rel(e), transferSize: size, status, ...(protocol ? { protocol } : {}) })).filter((x) => x.url).sort((x, y) => x.startTime - y.startTime)
  const t0Wall = page.origin + page.t0
  const here = (p) => p.wallMs >= page.origin - 50
  const lost = failed.filter((p) => here(p) && p.endWallMs >= t0Wall).map((p) => ({ url: chartUrl(p.url), startTime: r1(p.wallMs - t0Wall), endTime: r1(p.endWallMs - t0Wall), error: p.error })).filter((p) => p.url)
  const unfinished = pending.filter(here).map((p) => ({ raw: p.url, url: chartUrl(p.url), wall: p.wallMs, startTime: r1(p.wallMs - t0Wall) }))
    .filter((p) => p.url && !page.own.some((o) => p.raw.endsWith(o.u) && Math.abs(p.wall - page.origin - o.t) < 500))
    .map(({ url, startTime }) => ({ url, startTime })).sort((x, y) => x.startTime - y.startTime)
  return { requests, unfinished, ...(lost.length ? { failed: lost } : {}), bufferFull: page.full > 0 }
}
export const PROBE = { step: 300000, bodyMs: 250, least: 8, ours: 0.5 }
/**
 * The stretches of 5 minutes in which the network probe (probe.mjs: outside the browser) was slow: {from, to, median, n, page, pc}, `ours`
 * when the page itself took in half or more of what the PC received then, or that is not known. slownet.py is the same rule.
 */
export function probeStretches(lines, pageBytes = []) {
  const by = new Map(); for (const x of lines) if (x.rx == null && !x.http && x.error !== 'no file to time') { const k = Math.floor(x.t / PROBE.step); if (!by.has(k)) by.set(k, []); by.get(k).push(x.error ? (x.slow ? Infinity : null) : x.body) }
  const span = (v, f, lo, hi, wrap) => { const s = v.filter((x) => x.t >= lo && x.t < hi && x[f] != null).sort((a, b) => a.t - b.t); if (s.length < 3) return null; let d = 0; for (let i = 1; i < s.length; i++) { const y = s[i][f] - s[i - 1][f]; d += y < 0 && wrap ? y + 2 ** 32 : y } return d / (s[s.length - 1].t - s[0].t) }
  const out = []
  for (const k of [...by.keys()].sort((a, b) => a - b)) {
    const v = by.get(k).filter((x) => x != null).sort((a, b) => a - b), m = v[Math.floor(v.length / 2)]; if (v.length < PROBE.least || !(m > PROBE.bodyMs)) continue
    const lo = k * PROBE.step, hi = lo + PROBE.step, pc = span(lines, 'rx', lo, hi, true), page = span(pageBytes, 'bytes', lo, hi, false)
    out.push({ from: lo, to: hi, median: m === Infinity ? null : m, n: v.length, pc, page, ours: pc == null || page == null || page >= pc * PROBE.ours })
  }
  return out
}
export function probeLine(st, there = true) {
  if (!there) return null
  const hm = (t) => new Date(t).toISOString().slice(11, 16), mb = (x) => (x == null ? '?' : (x * 8 / 1000).toFixed(1)), say = (v) => v.map((o) => `${hm(o.from)}-${hm(o.to)}Z (${o.median == null ? 'no answer' : `${o.median} ms`}; the PC took in ${mb(o.pc)} Mbit/s, the page ${mb(o.page)})`).join(', ')
  const theirs = st.filter((o) => !o.ours), ours = st.filter((o) => o.ours)
  if (!st.length) return 'network probe: no slow stretch'
  return `*** WARNING: ${[theirs.length ? `SLOW NETWORK, not the page's doing: ${say(theirs)}` : '', ours.length ? `SLOW NETWORK WITH THE PAGE FILLING IT (or that is not known), so it counts as ours: ${say(ours)}` : ''].filter(Boolean).join('. ')} ***`
}
export const SLOW_BODY_MS = 100
/**
 * Was the network slow? The time an answer's body took to arrive (responseStart to responseEnd), of the answers in the records of slow
 * switches: {median, n, slow: [[from, to, median, n]]}, `slow` the stretches of 5 minutes (20 answers or more) over SLOW_BODY_MS,
 * joined. null: no answer.
 */
export function bodyTimes(recs) {
  const by = new Map(), all = [], mid = (a) => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)] }, STEP = 300000
  for (const r of recs) for (const q of r.net?.requests || []) {
    if (q.status !== 200 || q.responseStart == null || q.responseEnd == null) continue
    const ms = q.responseEnd - q.responseStart, k = Math.floor(Date.parse(r.at) / STEP); all.push(ms); if (!by.has(k)) by.set(k, []); by.get(k).push(ms)
  }
  if (!all.length) return null
  const slow = [], hm = (k) => new Date(k * STEP).toISOString().slice(11, 16)
  for (const k of [...by.keys()].sort((a, b) => a - b)) { const v = by.get(k); if (v.length < 20 || mid(v) <= SLOW_BODY_MS) continue; const o = slow[slow.length - 1]; if (o && o.end === k) { o.end = k + 1; o.v.push(...v) } else slow.push({ k, end: k + 1, v: v.slice() }) }
  return { median: r1(mid(all)), n: all.length, slow: slow.map((o) => [hm(o.k), hm(o.end), r1(mid(o.v)), o.v.length]) }
}
export function bodyLine(b) {
  if (!b) return null
  const t = `network: an answer's body took ${b.median} ms to arrive (median of ${b.n}, slow switches only)`
  return b.slow.length ? `*** WARNING: SLOW ANSWERS ${b.slow.map(([f, to, m, n]) => `${f}-${to}Z (${m} ms, ${n} answers)`).join(', ')}: the page's own answers came slowly. Whose fault that is, the network probe's line says. ${t} ***` : t
}

// ── the ledger: one JSON line per ticker used, so a rerun resumes ───────────
export function loadLedger(file) {
  const used = new Set()
  if (!existsSync(file)) return used
  for (const l of readFileSync(file, 'utf8').split('\n')) { if (!l.trim()) continue; try { const j = JSON.parse(l); if (j && j.sym) used.add(j.sym) } catch { /* a torn last line of a killed run */ } }
  return used
}
export function noteLedger(file, rec) { mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, JSON.stringify(rec) + '\n') }
export function freshLedger(file, stamp) { if (existsSync(file)) renameSync(file, `${file}.${stamp}`) }

// ── drawing the tickers ─────────────────────────────────────────────────────
export function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
export function shuffle(a, rnd) { const o = a.slice(); for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = o[i]; o[i] = o[j]; o[j] = t } return o }
/** n tickers (null: all), held ones shuffled with a share of not-held ones spread through, none in `used` */
export function drawPlan({ held, notHeld, used, n = null, notHeldShare = 0.1, rnd }) {
  const H = shuffle([...new Set(held)].filter((s) => !used.has(s)), rnd), hs = new Set(held)
  const N = shuffle([...new Set(notHeld)].filter((s) => !used.has(s) && !hs.has(s)), rnd)
  const total = n == null ? H.length + N.length : Math.min(n, H.length + N.length)
  const wantN = Math.min(N.length, n == null ? N.length : Math.max(total - H.length, Math.round(total * notHeldShare)))
  return shuffle([...H.slice(0, total - wantN).map((sym) => ({ sym, held: true })), ...N.slice(0, wantN).map((sym) => ({ sym, held: false }))], rnd)
}

// ── the tables ──────────────────────────────────────────────────────────────
export const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] : null)
/** (2026-12-15) a chart with a just-closed bar still settling: changed after the paint, or unlike the reference (never a failure) */
export const settlingOf = (c) => !!(c.settling || c.mism?.settling)
/** rows by surface x trigger x timeframe, one sample per chart of each switch */
export function tableOf(recs) {
  const g = new Map()
  for (const r of recs) for (const c of r.charts || []) {
    const k = `${r.surface}|${r.trigger}|${c.tf}`
    if (!g.has(k)) g.set(k, { k, n: 0, le: 0, ms: [], staged: 0, deep: 0, inv: 0, long: 0, lstaged: 0, ldeep: 0, mism: 0, rnd: 0, volr: 0, hang: 0, blank: 0, nodata: 0, unread: 0, setl: 0, refb: 0 })
    const o = g.get(k)
    if (c.noData) { o.nodata++; continue }
    o.n++
    if (c.ms != null) { o.ms.push(c.ms); if (c.ms <= GOAL_MS) o.le++ }
    if (c.staged?.length) o.staged++
    if (c.deep) o.deep++
    if (c.invisible || c.volSmall) o.inv++
    if (r.watch >= LONG_WATCH_MS && c.ms != null) { o.long++; if (c.staged?.length) o.lstaged++; if (c.deep) o.ldeep++ }
    if (c.mism?.nDiff) o.mism++
    if (c.mism?.volRound) o.volr++
    if (c.mism?.rounding) o.rnd++
    if (settlingOf(c)) o.setl++
    if (c.refBehind) o.refb++
    if (c.hang) o.hang++
    if (c.blank) o.blank++
    if (c.ms != null && (c.accUnread || c.stagedUnread)) o.unread++
  }
  return [...g.values()].sort((x, y) => (x.k < y.k ? -1 : 1)).map((o) => { const s = o.ms.sort((x, y) => x - y); return { ...o, pct: o.n ? Math.round((1000 * o.le) / o.n) / 10 : null, p50: pct(s, 0.5), p95: pct(s, 0.95), max: s.length ? s[s.length - 1] : null, ms: undefined } })
}
/** whole switches (every chart of the switch) by surface x trigger */
export function triggerTable(recs) {
  return grouped(recs.filter((r) => r.status === 'shown' || r.status === 'hang'), (r) => `${r.surface}|${r.trigger}`, (r) => ({ ms: r.ms, staged: r.checks.b === false, deep: r.charts.some((c) => c.deep), inv: r.charts.some((c) => c.invisible || c.volSmall), mism: r.checks.c === false, volr: r.charts.some((c) => c.mism?.volRound), rnd: r.charts.some((c) => c.mism?.rounding), setl: r.charts.some(settlingOf), refb: r.charts.some((c) => c.refBehind), hang: r.charts.some((c) => c.hang), pass: r.pass }))
}
/** the `session` surface in a line: its charts set to regular hours, the daily ones, and the RTH / EXT presses. null: none */
export function sessionLine(recs) {
  const R = recs.filter((r) => r.surface === 'session' && (r.status === 'shown' || r.status === 'hang')); if (!R.length) return null
  const cs = R.flatMap((r) => r.charts.filter((c) => !c.noData).map((c) => ({ ...c, trigger: r.trigger, to: r.to })))
  const part = (xs) => `${xs.length} (staged ${xs.filter((c) => c.staged?.length).length}, candles differ ${xs.filter((c) => c.mism?.nDiff).length}, never shown ${xs.filter((c) => c.ms == null).length})`
  const bad = cs.filter((c) => c.wrongSession).length
  return `SESSIONS: regular-hours charts ${part(cs.filter((c) => c.set === 'rth' && c.trigger !== 'session'))}, extended ${part(cs.filter((c) => c.set === 'eth' && c.trigger !== 'session'))}, daily ${part(cs.filter((c) => c.tf === 'D'))} | pressed to EXT ${part(cs.filter((c) => c.trigger === 'session' && c.to === 'eth'))}, to RTH ${part(cs.filter((c) => c.trigger === 'session' && c.to === 'rth'))} | ${bad ? `*** ${bad} DREW THE WRONG SESSION ***` : 'none drew the wrong session'}`
}
// ── the pre-market candles of an --eth run, held to what the server says of them at the end of it (later.json, for eth-go.py)
/**
 * Every closed pre-market candle of the run's own day that a chart drew unlike the server, or that changed after the paint.
 * `recs`: the run's records; `clockMs`: how far this PC's clock is ahead. -> [{key, sym, tf, t, at, pack, what, drawn, server, to}]
 * `drawn`: what the chart painted first; null: it had no such bar. `pack`: painted from the extended pack.
 */
export function preCandles(recs, clockMs = 0) {
  const out = []
  for (const r of recs) {
    if (['range', 'date', 'click-dated', 'click-wide'].includes(r.trigger)) continue
    for (const c of r.charts || []) {
      if (!isIntraday(c.tf) || c.noData || c.readAt == null) continue
      const now = c.readAt - clockMs / 1000, pressed = ['tf', 'session', 'load'].includes(r.trigger)
      const pack = c.from_ext === true && (c.painted === 'device' || (pressed && !c.painted && c.from_source === 'device'))
      const pre = (t) => nyDayNo(t) === nyDayNo(now) && nyMin(t) >= 240 && nyMin(t) < 570 && t + Number(c.tf) * 60 <= now
      const base = { key: c.key, sym: r.sym, tf: String(c.tf), at: r.at, pack }, seen = new Set()
      for (const x of c.mism?.diff || []) if (pre(x.t)) { seen.add(x.t); out.push({ ...base, t: x.t, what: x.what, drawn: x.what === 'server-not-drawn' || /^behind/.test(x.what) ? null : x.drawn ?? null, server: x.server ?? null }) }
      for (const s of c.trace?.snaps || []) for (const [ct, from, to] of [...(s.chg || []), ...(s.setl || [])]) { const t = fromChart(ct); if (pre(t) && !seen.has(t)) { seen.add(t); out.push({ ...base, t, what: 'changed after the paint', drawn: from, to }) } }
    }
  }
  return out
}
/** was the candle the chart painted wrong? `later`: the server's bar at the end of the run ([o, h, l, c, v]; null: it has none;
 *  undefined: not known). -> 'wrong' | 'right' (the server's own answer moved) | 'unknown' */
export function settled(x, later) {
  if (later === undefined) return 'unknown'
  const d = x.drawn
  if (d == null || later == null) return (d == null) === (later == null) ? 'right' : 'wrong'
  if (typeof d === 'number') return eq(d, later[4]) || volRounds(d, later[4]) ? 'right' : 'wrong'
  for (let i = 0; i < 4; i++) if (d[i] != null && !(eq(d[i], later[i]) || subPenny(d[i], later[i]) || same4(d[i], later[i]))) return 'wrong'
  return d[4] == null || later[4] == null || eq(d[4], later[4]) || volRounds(d[4], later[4]) ? 'right' : 'wrong'
}
/** staged by bars that left or slid: the chart lost some, or they moved along under the view */
export const lostOrShifted = (c) => (c.staged || []).some((w) => /^(lost visible bars|newest closed bar gone|bars shifted|\d+ candle\(s\) removed)/.test(w))
/** what an /api/bars answer says of itself: {tailStatus, verifiedThrough, newest, rows}; times as the server gave them */
export function answerFacts(text) {
  let j; try { j = JSON.parse(text) } catch { return { unread: 'not JSON' } }
  const bars = Array.isArray(j) ? j : j && Array.isArray(j.bars) ? j.bars : null, last = bars && bars.length ? bars[bars.length - 1] : null
  return { tailStatus: j?.tail_status ?? null, verifiedThrough: j?.verified_through ?? null, newest: last ? last.t ?? last.time ?? null : null, rows: bars ? bars.length : null, ...(j?.reason ? { reason: j.reason } : {}) }
}
/**
 * The /api/bars answers the page took for one chart from the press to the end of the watch. `seen`: [{id, url, sentWall, doneWall,
 * status, cache}] as the browser reported them; `page`: __sweep.net()'s answer (t0, origin, the sweep's own requests, the exact
 * times of those it timed). -> [{id, url, ms, sent, status}] by arrival, ms after the press. The sweep's own question is not one.
 */
export function answersOf(seen, { sym, tf, page, endWall }) {
  if (page?.t0 == null) return []
  const key = (x) => String(x).toUpperCase().replace(/\./g, '-'), t0 = page.origin + page.t0, out = []
  for (const x of seen) {
    const m = /\/api\/bars\/([^/?]+)\?(.*)$/.exec(x.url); if (!m || x.doneWall == null || x.doneWall < t0 || x.sentWall > endWall) continue
    let s = m[1]; try { s = decodeURIComponent(s) } catch { /* as it is */ }
    if (key(s) !== key(sym) || (/(?:^|&)tf=([^&]*)/.exec(m[2]) || [])[1] !== String(tf)) continue
    if (page.own.some((o) => x.url.endsWith(o.u) && Math.abs(x.sentWall - page.origin - o.t) < 500)) continue
    const near = page.e.filter((e) => e[0] === x.url && Math.abs(e[1] - (x.sentWall - page.origin)) < 250).sort((p, q) => Math.abs(p[1] - (x.sentWall - page.origin)) - Math.abs(q[1] - (x.sentWall - page.origin)))[0]
    out.push({ id: x.id, url: chartUrl(x.url), ms: near && near[4] > 0 ? r1(near[4] - page.t0) : r1(x.doneWall - t0), sent: near ? r1(near[1] - page.t0) : r1(x.sentWall - t0), status: x.status ?? null })
  }
  return out.sort((p, q) => p.ms - q.ms)
}

// ── a date jump, and the way back
const BACK_DAYS = { D: 6, W: 14, M: 45 }
/** is a chart whose right edge is at `ms` at the present? */
export const atPresent = (ms, tf, now) => ms != null && now - ms <= (BACK_DAYS[tf] || 6) * 86400000
/** ...or still at the date it was sent to? */
export const atDate = (ms, dateMs, tf, now) => ms != null && dateMs != null && !atPresent(ms, tf, now) && Math.abs(ms - dateMs) <= 45 * 86400000
const DATED = new Set(['range', 'date', 'click-wide', 'click-dated'])
export const CLOCK_WARN_MS = 2000
/** the PC's clock minus the server's, from [[sent, got, Date header]] in ms: {ms, pm}. The header is whole seconds, so each answer
 *  gives a range; they are put together. null: not one answer carried a time, or they contradict each other. */
export function clockError(samples) {
  if (!Array.isArray(samples) || !samples.length) return null
  let lo = -Infinity, hi = Infinity
  for (const [sent, got, date] of samples) { lo = Math.max(lo, sent - (date + 1000)); hi = Math.min(hi, got - date) }
  return lo <= hi ? { ms: Math.round((lo + hi) / 2), pm: Math.ceil((hi - lo) / 2) } : null
}
/** the clock in the summary's heading: `c`: {start, end}, each a clockError */
export function clockLine(c) {
  const one = (x) => (x ? `${(Math.abs(x.ms) / 1000).toFixed(1)} s ${x.ms < 0 ? 'slow' : 'fast'} (give or take ${(x.pm / 1000).toFixed(1)} s)` : 'not read')
  const bad = [c?.start, c?.end].some((x) => x && Math.abs(x.ms) > CLOCK_WARN_MS)
  const t = `PC clock against the server's: ${one(c?.start)}${c?.end !== undefined ? ` at the start, ${one(c.end)} at the end` : ''}`
  return bad ? `*** WARNING: ${t}. MARKET-HOURS ROWS ABOUT JUST-CLOSED BARS ARE SUSPECT ***` : t
}
/** why a run's range and date rows cannot be relied on, or null. `back`: {tried, confirmed, stuck} of its returns to the present */
export function unreliableWhy(recs, back) {
  if (!recs.some((r) => DATED.has(r.trigger)) || !recs.some((r) => r.trigger === 'date')) return null
  if (!back || !back.tried) return 'no return to the present after a date jump was confirmed in this run'
  if (back.stuck) return `${back.stuck} of ${back.tried} charts sent to a date were still there when the next switch came`
  return back.confirmed ? null : `none of ${back.tried} charts sent to a date was seen back at the present`
}
export const datedRow = (line) => { const m = /^[^|\s]+\|([a-z-]+)(?=[|\s])/.exec(line); return !!m && DATED.has(m[1]) }
/** the summary with those rows marked */
export const markUnreliable = (text, why) => (why ? text.split('\n').map((l) => (datedRow(l) ? `${l}  UNRELIABLE` : l)).join('\n') : text)
/** "ran out of tickers", in words: `t`: {left, ranOut, at, minutes, asked, list, stages: [{stage, round, wanted, got}]} */
export function tickersLine(t) {
  if (!t) return null
  const name = t.list === 'popular' ? 'the popular list' : t.list === 'wide' ? 'the wider list' : 'the list'
  if (!t.ranOut) return `TICKERS LEFT in ${name}: ${t.left}`
  const short = (t.stages || []).map((s) => `${s.stage} got ${s.got} of ${s.wanted}`).join(', ')
  return `*** RAN OUT OF TICKERS: ${name} is used up; the run stopped after ${t.minutes} of its ${t.asked} minutes, so it is NOT a full run${short ? ` (short: ${short})` : ''}. --fresh starts the list again ***`
}

/**
 * packs.json: the device packs of the run, for wm-go.py. `reads`: what packSymbols() said at the start, and at the end (the app can
 * take in a newer pack meanwhile). A slot's tickers are those of ANY read (one that held it at any time was held), its build the last
 * one's. `final`: the packs were read at the end too. null: no slot could be read, so no file.
 */
export function packsFile(reads, { at, final = false }) {
  const slots = {}, changed = []
  for (const r of reads) for (const [slot, p] of Object.entries(r || {})) {
    if (!p || !Array.isArray(p.syms)) continue
    const was = slots[slot], syms = new Set([...(was ? was.syms : []), ...p.syms.map((x) => x.toUpperCase().replace(/\./g, '-'))])
    if (was && was.build !== p.build && !changed.includes(slot)) changed.push(slot)
    slots[slot] = { build: p.build, syms: [...syms].sort() }
  }
  return Object.keys(slots).length ? { at, final, changed, slots } : null
}
/** the extended-hours packs the device does not hold yet, of the server's `man` ({build, tfs}), from what it holds ({slot: build}) */
export const ethMissing = (man, held) => Object.keys(man?.tfs || {}).filter((tf) => !man.build || held?.[`e${tf}`] !== man.build)
/** charts by what the app painted from x whether the device packs hold the ticker */
export function sourceTable(recs) {
  const cs = []
  for (const r of recs) if (r.status === 'shown' || r.status === 'hang') for (const c of r.charts) if (!c.noData) cs.push({ c, held: r.held })
  return grouped(cs, ({ c, held }) => `${c.painted || 'no record'}|${held === true ? 'held' : held === false ? 'not held' : 'not known'}`, ({ c }) => ({ ms: c.ms, staged: !!c.staged?.length, deep: !!c.deep, inv: !!(c.invisible || c.volSmall), mism: !!c.mism?.nDiff, volr: !!c.mism?.volRound, rnd: !!c.mism?.rounding, setl: settlingOf(c), refb: !!c.refBehind, hang: c.hang, pass: c.ms != null && c.ms <= GOAL_MS && !c.staged?.length && !c.mism?.nDiff && !c.hang && !c.blank }))
}
const scoredOf = (recs) => recs.filter((r) => r.status === 'shown' || r.status === 'hang')
const whole = (r) => ({ ms: r.ms, staged: r.checks.b === false, deep: r.charts.some((c) => c.deep), inv: r.charts.some((c) => c.invisible || c.volSmall), mism: r.checks.c === false, volr: r.charts.some((c) => c.mism?.volRound), rnd: r.charts.some((c) => c.mism?.rounding), setl: r.charts.some(settlingOf), refb: r.charts.some((c) => c.refBehind), hang: r.charts.some((c) => c.hang), pass: r.pass })
const hasWM = (r) => r.charts.some((c) => c.tf === 'W' || c.tf === 'M')
/** switches by the pack that holds the ticker at the timeframes shown (r.pack), those with a W or M chart apart */
export const packTable = (recs) => grouped(scoredOf(recs).filter((r) => r.pack), (r) => `${r.pack}|${hasWM(r) ? 'a W or M chart' : 'no W/M'}`, whole)
/** every switch, with a W or M chart and without */
export const wmTable = (recs) => grouped(scoredOf(recs), (r) => (hasWM(r) ? 'all|a W or M chart' : 'all|no W/M'), whole)
/** which pack holds `sym` at the timeframes `tfs`: main, ext or missing (the worst of them; W and M only when nothing else is
 *  shown). `slots`: slot -> Set of symbols ('5' main, 'x5' ext) */
export function packOf(sym, tfs, slots) {
  const own = tfs.filter((t) => t !== 'W' && t !== 'M'), T = own.length ? own : tfs
  const rank = { main: 0, ext: 1, missing: 2 }; let worst = null
  for (const t of T) { const p = slots.get(t)?.has(sym) ? 'main' : slots.get(`x${t}`)?.has(sym) ? 'ext' : 'missing'; if (worst == null || rank[p] > rank[worst]) worst = p }
  return worst
}
/** (2026-12-25) the W / M the run requires (`require`) that the server's main manifest `want` (page-probe `manifests().main`)
 *  does not name: then no device can hold them, whatever the rig waits for. [] when it names them all, or when it could not
 *  be read (the wait then says what the device lacks, as before). The 12-25 runs waited 15 minutes and four page reopens
 *  for W / M the server's build 20261225T1302Z never named, and said "the device still lacks", which read as a rig fault. */
export function serverLacks(want, require) {
  if (!want || want.status !== 200 || !want.tfs || typeof want.tfs !== 'object') return []
  return require.filter((k) => (k === 'W' || k === 'M') && !Object.prototype.hasOwnProperty.call(want.tfs, k))
}
/** the reason a run stops when the server names none of the W / M it requires (`serverLacks`) */
export const serverLacksWhy = (lacks, want) => `server names no ${lacks.join(' / ')} (build ${want?.build ?? 'unknown'})`
/** (2026-12-26, the c-d5t smoke) THE PACK WAIT'S REOPEN RULE. A timeframe no chart on screen NAMES (workerCore: the ingest ask's
 *  `inView`) is downloaded only after the device's start jitter, a random 0 to DOWNLOAD_JITTER_MIN minutes drawn again by EVERY
 *  page load (a new worker). The member snapshot shows extended hours (the app default), so its 60m chart reads the '60e' key, the
 *  device serves none, and 60 / x60 are never named: they come by the jitter only. The rig opened the page again after 3 quiet
 *  minutes, and each reopen drew a new jitter: 0.7 a window of missing it, so base got 60 after 824 s and 4 reopens, cand never
 *  in 903 s. Now, while the device says its ingest is waiting out that jitter (`__uctDeviceInfo().jitter.waiting`), the page is
 *  NOT opened again until JITTER_QUIET_MS (the longest jitter and a minute to download); any other quiet stall reopens after
 *  REOPEN_QUIET_MS as before (a stalled first seed resumes from its bytes on disk). `info` null (not read): as before. */
export const DOWNLOAD_JITTER_MIN = 10
export const REOPEN_QUIET_MS = 3 * 60000
export const JITTER_QUIET_MS = (DOWNLOAD_JITTER_MIN + 1) * 60000
export function packReopen(info, quietMs) {
  const jit = info?.jitter?.waiting === true
  if (jit && quietMs < JITTER_QUIET_MS) return { reopen: false, why: `the device is waiting out its download jitter (0-${DOWNLOAD_JITTER_MIN} min, drawn again by every page open): not opened again before ${DOWNLOAD_JITTER_MIN + 1} quiet minutes` }
  if (quietMs < REOPEN_QUIET_MS) return { reopen: false, why: null }
  return { reopen: true, why: jit ? `nothing new in ${DOWNLOAD_JITTER_MIN + 1} minutes although the device waits its jitter` : `nothing new in ${Math.round(quietMs / 60000)} minutes` }
}
/** (the pack wait) did a download in progress grow since the last look? `was` / `now`: page-probe packProgress ({slot: {have, of}}).
 *  A wait whose bytes still arrive is not quiet (a slow D is never reopened: that would only resume it) */
export function packGrew(was, now) {
  for (const [slot, x] of Object.entries(now || {})) {
    if (Number.isFinite(x?.have) && !(x.have <= (was?.[slot]?.have ?? -1))) return true
    // (round 11, review G2) a pack held open by the worker reads no size: the store's usage growing while it is open is its growth
    if (x?.open && Number.isFinite(x.usage) && Number.isFinite(was?.[slot]?.usage) && x.usage > was[slot].usage) return true
  }
  return false
}
/** what the device's own records say of a pack wait (`__uctDeviceInfo()`): the jitter, the last ingest's statuses that are not
 *  'ingested' or 'current' (set when an ingest ENDS: a jitter wait still shows the one before), and the M5 / M7 records (no room, a pack backed off). Device facts only: slots, statuses, builds, counts, times. */
export function packStallFacts(info, prog = null) {
  const mb = (n) => (Number.isFinite(n) ? `${Math.round(n / 1e6)} MB` : '?')
  const parts = Object.entries(prog || {}).map(([slot, x]) => `partial ${slot} ${x?.open ? `held open (store ${mb(x?.usage)})` : mb(x?.have)} of ${mb(x?.of)}`)
  if (!info || typeof info !== 'object') return ['device info not read', ...parts].join('; ')
  if (info.none || info.err) return [`device info: ${String(info.none || info.err).slice(0, 80)}`, ...parts].join('; ')
  const out = [...parts]
  const j = info.jitter
  if (j) out.push(`jitter ${j.waiting === true ? 'WAITING' : 'not waiting'}${Number.isFinite(j.lastMs) ? ` (last drawn ${Math.round(j.lastMs / 1000)} s)` : ''}`)
  const li = Array.isArray(info.lastIngest) ? info.lastIngest : []
  const odd = li.filter((r) => r && r.status !== 'ingested' && r.status !== 'current')
  out.push(li.length ? `last ingest ${li.length - odd.length} fine${odd.length ? `, ${odd.slice(0, 8).map((r) => `${r.tf} ${r.status}${r.error ? ` (${String(r.error).slice(0, 60)})` : ''}`).join('; ')}` : ''}` : 'no ingest recorded')
  const st = info.ingestState || {}
  if (st.noRoom) out.push(`NO ROOM ${st.noRoom.tf ?? ''} ${st.noRoom.why ?? ''}`.trim())
  const bad = Object.entries(st.bad || {})
  if (bad.length) out.push(`backed off ${bad.map(([tf, b]) => `${tf} (${b.tries} tries, ${String(b.error || '').slice(0, 60)})`).join('; ')}`)
  return out.join('; ')
}
/** the tickers whose drawn chart jumps like an unapplied split, one line each */
export function splitLines(recs, named = {}) {
  const by = new Map()
  for (const r of recs) for (const c of r.charts || []) for (const j of c.jumps || []) { const o = by.get(r.sym); if (!o || j.x > o.x || (j.newest && !o.newest)) by.set(r.sym, { ...j, tf: c.tf }) }
  return [...by].sort((a, b) => (b[1].newest - a[1].newest) || b[1].x - a[1].x).map(([s, j]) => `${s}  ${j.tf}  ${isIntraday(j.tf) ? nyDate(j.t) : j.t}  ${j.from} -> ${j.to}  x${j.x}${j.newest ? '  NEWEST BAR' : ''}${named.symbols?.includes(s) ? `  on the app's own split list for ${named.session}` : ''}`)
}
function grouped(rows, key, of) {
  const g = new Map()
  for (const r of rows) { const k = key(r), x = of(r); if (!g.has(k)) g.set(k, { k, n: 0, le: 0, ms: [], staged: 0, deep: 0, inv: 0, mism: 0, rnd: 0, volr: 0, setl: 0, refb: 0, hang: 0, pass: 0 }); const o = g.get(k); o.n++; if (x.ms != null) { o.ms.push(x.ms); if (x.ms <= GOAL_MS) o.le++ } for (const f of ['staged', 'deep', 'inv', 'mism', 'rnd', 'volr', 'setl', 'refb', 'hang', 'pass']) if (x[f]) o[f]++ }
  return [...g.values()].sort((x, y) => (x.k < y.k ? -1 : 1)).map((o) => { const s = o.ms.sort((x, y) => x - y); return { ...o, pct: Math.round((1000 * o.le) / o.n) / 10, p50: pct(s, 0.5), p95: pct(s, 0.95), ms: undefined } })
}
const compact = (title, rows) => [title.padEnd(28) + ['n', '<=60%', 'p50', 'p95', 'staged', 'deep', 'invis', 'candles', 'rounding', 'volRound', 'settling', 'refBehnd', 'hang', 'pass'].map((h) => h.padStart(9)).join(''),
  ...rows.map((r) => r.k.padEnd(28) + [r.n, r.pct, r.p50, r.p95, r.staged, r.deep, r.inv, r.mism, r.rnd, r.volr, r.setl, r.refb, r.hang, r.pass].map((v) => String(v ?? '-').padStart(9)).join(''))]
export function summaryText(recs, head = []) {
  const rows = tableOf(recs)
  const pad = (v, w) => String(v ?? '-').padStart(w)
  const L = [...head, '', ...compact('surface|trigger (switches)', triggerTable(recs)), '', ...compact('pack|timeframes (switches)', [...packTable(recs), ...wmTable(recs)]), '', ...compact('painted from|pack (charts)', sourceTable(recs)), '', `${'surface|trigger|tf'.padEnd(28)}${['n', '<=60%', 'p50', 'p95', 'max', 'staged', 'deep', 'invis', 'n2.5s', 'stg2.5s', 'deep2.5s', 'candles', 'rounding', 'volRound', 'settling', 'refBehnd', 'hang', 'blank', 'nodata', 'unread'].map((h) => h.padStart(9)).join('')}`]
  for (const r of rows) L.push(`${r.k.padEnd(28)}${[r.n, r.pct, r.p50, r.p95, r.max, r.staged, r.deep, r.inv, r.long, r.lstaged, r.ldeep, r.mism, r.rnd, r.volr, r.setl, r.refb, r.hang, r.blank, r.nodata, r.unread].map((v) => pad(v, 9)).join('')}`)
  const sc = recs.filter((r) => r.status === 'shown' || r.status === 'hang'); const cnt = (f) => sc.filter(f).length
  L.push('', `SWITCHES ${recs.length}: scored ${sc.length}, no data on the server ${recs.filter((r) => r.status === 'nodata').length}, no change ${recs.filter((r) => r.status === 'no-change').length}, void ${recs.filter((r) => r.status === 'void').length}, rig errors ${recs.filter((r) => r.status === 'rig-error').length}`)
  if (sc.length) L.push(`WHOLE SWITCH (every chart): <=60 ms ${cnt((r) => r.checks.a === true)}/${sc.length} | staged ${cnt((r) => r.checks.b === false)} | candles differ ${cnt((r) => r.checks.c === false)} | hang, blank or page error ${cnt((r) => r.checks.d === false)} | PASS ALL ${cnt((r) => r.pass)}/${sc.length}`,
    settlingLine(recs),
    `NOT CHECKED (neither pass nor fail): staged ${cnt((r) => r.checks.b === null)}, candles ${cnt((r) => r.checks.c === null)} | volume compared on ${sc.filter((r) => r.charts.some((c) => c.mism?.volCompared > 0)).length} switches`,
    `by pack: held ${cnt((r) => r.held && r.pass)}/${cnt((r) => r.held)} pass, not held ${cnt((r) => !r.held && r.pass)}/${cnt((r) => !r.held)} pass`)
  const fp = firstPressLine(recs); if (fp) L.push(fp)
  const se = sessionLine(recs); if (se) L.push(se)
  L.push(holdLine(recs), stagedLine(recs), changeLine(recs))
  L.push('"settling": a closed bar still taking late prints (it closed at most the settle grace before the switch) that changed after the paint or differs from the server reference: counted apart, never a failure; an older closed bar stays strict. "refBehnd": the chart drew bars newer than the server reference read at the end of the watch: only the overlap was compared.')
  L.push('"staged": what the member sees changed after the first paint. "deep": older rows joined left of the view (nothing drawn changed; listed in deep.txt; --strict fails it). "invis": the prices of a drawn candle moved below 4 decimals and its volume by under 1%, either or both (invisible.txt; never a failure). "2.5s": only the switches watched for 2.5 s. "unread": the staged or candle check had nothing to read.')
  return L.join('\n')
}
/** a switch's sub-penny bars, one line a chart (rounding.txt) */
export const roundingLines = (r) => r.charts.filter((c) => c.mism?.rounding).map((c) => `${c.key}  ${r.surface}/${r.trigger}  ${c.mism.rounding} bar(s)  first ${JSON.stringify(c.mism.roundingBars[0])}`)
/** a switch's invisible changes, one line a chart (invisible.txt) */
export const invisibleLines = (r) => r.charts.filter((c) => c.invisible || c.volSmall).map((c) => `${c.key}  ${r.surface}/${r.trigger}  ${c.invisible || 0} candle(s), ${c.volSmall || 0} volume bar(s) under 1%  ${c.staged?.length ? 'STAGED for something else too  ' : ''}first ${JSON.stringify(c.invisibleBar)}`)
/** how far the staged candles moved: each staged chart by its biggest price move */
export function changeLine(recs) {
  const st = []
  for (const r of recs) for (const c of r.charts || []) if (c.staged?.some((w) => /candle\(s\) changed/.test(w))) st.push(c.change?.price?.pct ?? null)
  const seen = st.filter((x) => x != null), at = (lo, hi) => seen.filter((x) => x >= lo && x < hi).length
  return `CHANGED CANDLES, charts by their biggest price move: ${seen.length ? `under 0.01% ${at(0, 0.01)}, 0.01-0.1% ${at(0.01, 0.1)}, 0.1-1% ${at(0.1, 1)}, 1% and over ${at(1, Infinity)}` : 'none'}`
}
const isVolume = (w) => /^\d+ volume bar\(s\) changed/.test(w)
/** staged by its candles and bars, or by volume alone */
export function stagedLine(recs) {
  let price = 0, both = 0, vol = 0, small = 0
  for (const r of recs) for (const c of r.charts || []) { if (c.volSmall) small++; if (!c.staged?.length) continue; const v = c.staged.some(isVolume); if (c.staged.every(isVolume)) vol++; else { price++; if (v) both++ } }
  return `STAGED CHARTS ${price + vol}: by price or bars ${price} (${both} of them with a volume change too), BY VOLUME ALONE ${vol} (1% or more on a closed bar) | volume under 1%, not staged: ${small} (invisible.txt)`
}
/** (2026-12-15) the just-closed bars still settling and the references behind the chart, switch by switch: never failures */
export function settlingLine(recs) {
  const sc = recs.filter((r) => r.status === 'shown' || r.status === 'hang'), cs = sc.flatMap((r) => r.charts || [])
  const grace = [...new Set(sc.map((r) => r.graceMin).filter((x) => x != null))]
  return `SETTLING (never a failure${grace.length ? `; grace ${grace.join('/')} min` : ''}): switches ${sc.filter((r) => r.charts.some(settlingOf)).length} | charts changed after the paint ${cs.filter((c) => c.settling).length}, unlike the reference ${cs.filter((c) => c.mism?.settling).length} | REFERENCE BEHIND THE CHART (overlap compared): switches ${sc.filter((r) => r.charts.some((c) => c.refBehind)).length}, bars ${cs.reduce((a, c) => a + (c.refBehind || 0), 0)}`
}
/** the first D to W and D to M presses, on tickers never opened in the profile: their own line */
export function firstPressLine(recs) {
  const P = recs.filter((r) => r.press && r.neverOpened); if (!P.length) return null
  const part = (k) => {
    const all = P.filter((r) => r.press === k), x = all.filter((r) => r.status === 'shown' || r.status === 'hang'), ms = x.map((r) => r.ms).filter((v) => v != null).sort((a, b) => a - b)
    const le = ms.filter((v) => v <= GOAL_MS).length
    return `${k} ${x.length} (${x.length ? Math.round((1000 * le) / x.length) / 10 : 0}% within 60 ms, p50 ${pct(ms, 0.5) ?? '-'}, p95 ${pct(ms, 0.95) ?? '-'}, staged ${x.filter((r) => r.checks.b === false).length}, older rows joined ${x.filter((r) => r.charts.some((c) => c.deep)).length}, candles differ ${x.filter((r) => r.checks.c === false).length}, hang ${x.filter((r) => r.status === 'hang').length}, no data ${all.filter((r) => r.status === 'nodata').length})`
  }
  const n = P.filter((r) => r.status === 'shown' || r.status === 'hang').length, by = (o) => P.filter((r) => r.opened === o).length
  const pop = P.filter((r) => r.list === 'popular').length, wide = P.filter((r) => r.list === 'wider').length, listOf = pop + wide === 0 ? 'popular or wider list: not recorded' : pop === 0 ? `ALL ${wide} FROM THE WIDER LIST, NONE POPULAR` : `${pop} popular, ${wide} from the WIDER LIST`
  const gap = P.map((r) => r.charts[0]?.sincePaint).filter((v) => v != null).sort((a, b) => a - b)
  return `FIRST PRESS FROM D, tickers never opened in this profile (${listOf}): ${part('D>W')}; ${part('D>M')} | opened by typing ${by('typed')}, by a click ${by('click')} | pressed after the D paint: ${gap.length ? `${pct(gap, 0.5)} ms (median), ${gap[0]} at the soonest${gap[0] < 1000 ? ', UNDER A SECOND' : ''}` : 'not known'}${n < FIRST_PRESSES ? ` | ONLY ${n} SCORED, ${FIRST_PRESSES} ARE NEEDED` : ''}`
}
/** the fewest scored first presses that say anything */
export const FIRST_PRESSES = 40
export const deepLine = (r) => `${r.sym}  ${r.surface}/${r.trigger}  watched ${r.watch} ms  ${r.charts.filter((c) => c.deep).map((c) => `[${c.key} +${c.deep} rows, painted=${c.painted ?? '-'} route=${c.route ?? '-'}]`).join(' ')}`
/** the forced prepare-route switches (a chart each) by what held them: `short:<rows>/<need>` counted together */
export function holdLine(recs) {
  const n = new Map(); let all = 0
  for (const r of recs) for (const c of r.charts || []) if (c.hold) { all++; for (const h of c.hold.split(',')) { const k = h.startsWith('short:') ? 'short' : h; n.set(k, (n.get(k) || 0) + 1) } }
  return `HELD (forced prepare-route charts, what kept the rows off): ${all ? `${all}: ${[...n].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')}` : 'none recorded (a build without #4554 records none)'}`
}
/** a unix time as New York's date and time; a date as it is */
export const stampOf = (t) => (typeof t === 'number' ? new Date((t + nyOff(t)) * 1000).toISOString().slice(0, 16) : t ?? 'null')
export function failLines(r) {
  return `${r.sym}  ${r.surface}/${r.trigger}  ${r.charts.filter((c) => !c.noData).map((c) => `[${c.key} ${c.ms ?? 'never'}ms route=${c.route ?? '-'} pre=${c.pre ?? '-'} painted=${c.painted ?? '-'}/${c.reason ?? '-'}/${c.devWhy ?? '-'} gate=${c.gate ?? '-'} wait=${c.wait ?? '-'} hold=${c.hold ?? '-'}${c.behind ? ` BEHIND ${c.behind.unread ? `store unread (${c.behind.unread})` : `verifiedThrough=${stampOf(c.behind.verifiedThrough)} deviceRows=${c.behind.deviceRows} source=${c.behind.source} restSeen=${c.behind.restSeen} storeNewest=${stampOf(c.behind.newestBar)}`} drawnNewest=${stampOf(c.behind.newestDrawn)} serverNewest=${stampOf(c.behind.newestServer)}` : ''}]`).join(' ')} buffer=${(r.dec || []).join(',') || '-'} load=${r.load ?? '-'}%  why: ${r.why.join(' ; ')}`
}

// ── the pixel check ─────────────────────────────────────────────────────────
/** an 8-bit RGB or RGBA non-interlaced PNG (what Chrome's captureScreenshot writes) */
export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG')
  let w = 0, h = 0, ch = 0; const idat = []
  for (let p = 8; p + 8 <= buf.length;) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), d = p + 8
    if (type === 'IHDR') { w = buf.readUInt32BE(d); h = buf.readUInt32BE(d + 4); const ct = buf[d + 9]; if (buf[d + 8] !== 8 || (ct !== 2 && ct !== 6) || buf[d + 12] !== 0) throw new Error('unsupported PNG'); ch = ct === 6 ? 4 : 3 }
    else if (type === 'IDAT') idat.push(buf.subarray(d, d + len))
    else if (type === 'IEND') break
    p = d + len + 4
  }
  const raw = inflateSync(Buffer.concat(idat)), stride = w * ch, px = Buffer.alloc(stride * h)
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)], o = y * stride, s = y * (stride + 1) + 1
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[o + x - ch] : 0, b = y ? px[o + x - stride] : 0, c = x >= ch && y ? px[o + x - stride - ch] : 0
      let v = raw[s + x]
      if (ft === 1) v += a; else if (ft === 2) v += b; else if (ft === 3) v += (a + b) >> 1
      else if (ft === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c }
      px[o + x] = v & 255
    }
  }
  return { w, h, ch, px }
}
/** the share of a chart's plot area (no header, legend or axis) whose colour stands out of its background */
export function inkShare(img, rect) {
  const [l, t, W, H] = rect
  const x0 = Math.max(0, Math.round(l + W * 0.1)), x1 = Math.min(img.w, Math.round(l + W * 0.9)), y0 = Math.max(0, Math.round(t + H * 0.25)), y1 = Math.min(img.h, Math.round(t + H * 0.8))
  if (x1 - x0 < 20 || y1 - y0 < 20) return null
  const hist = new Map(); let n = 0
  const at = (x, y) => (y * img.w + x) * img.ch
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = at(x, y); const k = ((img.px[i] >> 3) << 10) | ((img.px[i + 1] >> 3) << 5) | (img.px[i + 2] >> 3); hist.set(k, (hist.get(k) || 0) + 1); n++ }
  const top = [...hist].sort((a, b) => b[1] - a[1])[0][0]
  const R = ((top >> 10) << 3) + 4, G = (((top >> 5) & 31) << 3) + 4, B = ((top & 31) << 3) + 4
  let ink = 0
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = at(x, y); if (Math.max(Math.abs(img.px[i] - R), Math.abs(img.px[i + 1] - G), Math.abs(img.px[i + 2] - B)) > 36) ink++ }
  return ink / n
}
export const BLANK_INK = 0.0006

// ── THE TIME BOX (2026-12-25). A mix of boards is shared out by WALL TIME, not by tickers: each round is `roundMs` of the clock,
// each surface its fraction of it in turn (the last surface the rest), from one EPOCH both sides of a pair hold. Counted by
// tickers (--share range=16,charts=100) a board took whatever its tickers took, a different time on each side, so the two sides
// of a pair were on different boards at the same moment.
/** `--box-share range=0.6` over `surfaces` in order: [{ s, from, to }] (fractions of a round, the last surface the rest) */
export function boxPlan(surfaces, shares) {
  const last = surfaces[surfaces.length - 1]
  if (surfaces.length < 2 || new Set(surfaces).size !== surfaces.length) throw new Error('--timebox: two surfaces or more, each once (--surfaces range,charts)')
  for (const k of Object.keys(shares)) if (!surfaces.includes(k) || k === last) throw new Error(`--box-share ${k}: one of ${surfaces.slice(0, -1).join(', ')} (the last surface, ${last}, takes the rest)`)
  const out = []
  let at = 0
  for (const s of surfaces.slice(0, -1)) {
    const f = shares[s]
    if (!(f > 0 && f < 1)) throw new Error(`--box-share ${s}=F: F between 0 and 1, for every surface but the last (${last})`)
    out.push({ s, from: at, to: at + f }); at += f
  }
  if (!(at < 1 - 1e-9)) throw new Error(`--box-share: the shares add up to ${at.toFixed(3)}; ${last} must be left some of the round`)
  out.push({ s: last, from: at, to: 1 })
  return out
}
/** the window of the box that the moment `now` (ms) falls in: { s, k (the round, from 0), start, end (ms) }. Before the epoch: the first. */
export function boxWindow(plan, epoch, roundMs, now) {
  const t = Math.max(0, now - epoch), k = Math.floor(t / roundMs), off = (t - k * roundMs) / roundMs
  const w = plan.find((p) => off < p.to) || plan[plan.length - 1]
  const at = (f) => epoch + k * roundMs + Math.round(f * roundMs)
  return { s: w.s, k, start: at(w.from), end: at(w.to) }
}
/** The sides of a pair meet in `dir` before the box starts (pair.py --sync): each writes ready-<slot>.json once it is ready to
 *  time (after its packs, which one side can wait 10 minutes longer for), and both take the same epoch, the later side's ready
 *  moment plus `leadMs`, so both switch boards at the same moments. A side whose peer stopped before it was ready (gone-<slot>),
 *  or ended, or was not ready in `waitMs`, is boxed alone (its pair has no rows of the other side to pair with anyway). */
export async function meetPeers({ dir, slot, peers = 2, leadMs = 5000, waitMs, now = Date.now, sleep, stop = () => false }) {
  const ready = now()
  const tmp = join(dir, `.ready-${slot}.tmp`)
  writeFileSync(tmp, JSON.stringify({ slot, at: ready })); renameSync(tmp, join(dir, `ready-${slot}.json`))
  for (;;) {
    const names = readdirSync(dir), at = []
    for (const f of names) if (/^ready-\d+\.json$/.test(f)) { try { at.push(Number(JSON.parse(readFileSync(join(dir, f), 'utf8')).at)) } catch { /* the next look */ } }
    // (gone first: a peer that went on alone after its own wait, and ended, left its ready file behind)
    const gone = names.some((f) => /^gone-\d+$/.test(f) && f !== `gone-${slot}`), late = now() - ready > waitMs, stopped = stop()
    if (!gone && at.length >= peers && at.every(Number.isFinite)) return { epoch: Math.max(...at) + leadMs, alone: false, waitedMs: now() - ready }
    if (gone || late || stopped) return { epoch: now() + leadMs, alone: true, waitedMs: now() - ready, why: gone ? 'the other side stopped before it was ready' : stopped ? 'this run was stopped' : `the other side was not ready in ${Math.round(waitMs / 60000)} min` }
    await sleep(1000)
  }
}
/** a side that ends before it was ready says so, so its peer does not wait for it */
export function goneFromSync(dir, slot) { try { writeFileSync(join(dir, `gone-${slot}`), '') } catch { /* the peer's own limit ends its wait */ } }

// ── THE QUIET DATE TURN (rig design 3 of the all mix, 2026-12-26) ──────────────────────────────────────────────────
// The two sides of a pair are two browsers on ONE runner. In the mix=all A/A of 2026-12-25 (c-aaun normal, c-aaus slow),
// slot 2 was faster on date jumps in 8 of 8 pairs on both devices (p50 -40 / -55 ms, slow p90 -545 ms).
// It was NOT one side warming production for the other:
//   * 97% (normal) and 85% (slow) of the date jumps made no network request;
//   * a file the other side had already asked for came up in 1 of 250 / 35 of 1724 requests;
//   * the side that reached a date SECOND (slot 1, a median 10-13 s behind in ~90% of the matched steps) was the SLOWER one.
// It was the other browser's CPU. A date jump that overlapped the other side's own date jump took about 3x as long (normal p50
// 270 against 77-80 ms with the other side on any other switch or idle). Slot 1, behind, landed its jumps on slot 2's.
// So a date jump is taken in TURNS (dateTurn). At each step of the range board, each side first lets its own page go quiet
// (settle: no long frame and no bars request in flight for 1 s, at most 8 s), then arrives. The side named first (turnFirst,
// alternating by step) jumps and goes back to the present, then settles again, so its own tail is untimed and never lands on
// the other's jump. Then it hands over, and the other jumps while the first waits idle.
// The quiet stamp is TRUTHFUL. Every turn writes its own jump interval (start to after its settle) into the sync dir. After
// the jump, the row is quiet only when no jump interval of the peer overlapped it, whatever the hand-over did (a peer that
// timed out, a lost side's one look, the window's end). verdict.py grades date on quiet rows alone.
// Design 3 locksteps the whole range board, not only its date jumps: both sides start each step together, so the contention of
// its clicks, timeframe and range presses differs from design 1 too. Its noise is its own A/A's.
// (Design 2, 2026-12-26 earlier: the same turns with no settle and a stamp predicted before the jump; its rows carry `quiet`.)
//
// THE RANGE PLAN (rig design 4, 2026-12-26). Design 3's A/A (c-d3n / c-d3s) took every date jump quiet, and the date noise did not
// drop (normal sd_d 49.9 ms, slow 190; slot 2 - slot 1 -24 / -167): the two SLOTS drove DIFFERENT tickers. Round 1 of the range
// board takes the same tickers on both sides, but its click picked a row of the list AS SHOWN (the visible rows, in the list's
// display order, which is the bench ACCOUNT's), and round 2 took the next tickers of each side's own queue, which its time-boxed
// /charts stage had used up by however many switches fitted. So slot 1 and slot 2 drew two different streams (TLT QQQ GLD .. or
// ORCL APP CSCO .. against IWM QQQ SLV ..), the same in every pair. Design 4 draws ONE plan before anything is timed: every other
// ticker of the queue as drawn (the popular list's order, or the packs' sorted tickers shuffled by the seed), RANGE_BLOCK of them
// a box round, taken out of the /charts queue. Round r of the range board lists block r, and the click of turn step k is the plan's
// ticker k of that block, found in the list by name (scrolled to), never by its place on screen; the date and the pane are keyed by
// the same (round, step). Both sides of a pair drive the IDENTICAL ticker / date sequence, whatever the account or the clock.
//
// DESIGN 5 (2026-12-26, review R5). Design 4's plan came from the BUILD (the packs' tickers, or the popular queue after the
// ledger), so a candidate that changed the packs' membership drew another plan and every such A/B read MORE; and every pair of a
// run drove the same plan, so later pairs met windows earlier pairs had warmed and one ticker's bug sat in every pair. Design 5
// draws the plan from RANGE_UNIVERSE (range-universe.json: a fixed, sorted list committed in the rig, read by no build and no
// ledger), shuffled by (seed, pair) alone: the two sides of a pair drive one plan, the pairs of a run different ones. A planned
// ticker this side cannot click is a MISS (counted by reason) and its turn is skipped, never the end of the stage. Both sides
// start from ONE member snapshot (isolate.mjs, member-snapshot.json), in every mix.
//
// DESIGN 6 (2026-12-26): THE TYPED GAP and ONE /charts SEQUENCE (lib.mjs typedGap, sweep.mjs typedSwitch and boxedRounds). Design 5
// timed a typed ticker on both sides seconds apart (the same /charts sequence from one epoch: the two switches of a matched typed
// ticker 1.3 s apart at the median on normal, 5.4 s on slow), and the side that typed it SECOND found the server warm for it:
// within 4 s of the peer's switch it painted much faster (second over first, median ln: normal -0.41 under 1 s, -0.69 at 1-2 s,
// -0.21 at 2-4 s; slow -0.21, -0.16, -0.05), past 4 s no different (-0.01 to +0.03 at 4-16 s), over c-d5n, c-d5w and the 8 PR
// runs of 2026-12-26. Which side was second was NOT the slot's (slots alternate by pair) but whichever side ran behind, mostly the
// whole pair long, so one build's typed times were set by the other build's requests: a candidate that runs ahead pays the cold
// fetch, one that falls behind is warmed. Design 6: before a typed switch each side stamps the ticker in the --sync folder and
// waits, untimed, until TYPED_GAP_MS after the peer's stamp of the same ticker when the peer stamped it first. And the /charts
// stage of a box round takes its tickers by the WINDOW's length, not the time left when it began (the same tickers on both sides
// while both run every stage; a skipped stage still splits them, sweep.mjs boxedRounds): design 5 took ceil(left / 2),
// so a stage that began a second later on one side took one ticker fewer and every later round of that pair typed and clicked
// DIFFERENT tickers on the two sides (c-d5w pairs 2 and 3: 13 and 15 typed tickers of each side unmatched).
// DESIGN 7 (2026-12-27): everything of design 6, and a range press's first paint is the move of its VIEW (page-probe viewThere), no
// longer a change of the store's row count under the old view; the views of a watch are read in their order (viewSteps). The range
// rows' `ms` and every staged count of the all mix change meaning (Origin@60 was staged on 44 of 115 slow presses of master's own
// design-6 rows with no second picture), so design 7 reads only its own A/A (`<device>/all@7`), never design 6's.
export const TURN_DESIGN = 7
/** (design 6) THE TYPED GAP's spacing: from the peer's stamp of a ticker to this side's typing of it (past 4 s no warm server was seen) */
export const TYPED_GAP_MS = 8000
const typedStamp = (dir, sym, slot) => join(dir, `typed-${String(sym).replace(/[^A-Za-z0-9._-]/g, '_')}-${slot}.json`)
/**
 * (design 6) THE TYPED GAP: stamp `sym` for this side, look for the peer's stamp of it, and when the peer stamped it FIRST (an
 * earlier stamp; the same ms: the lower slot) wait until `gapMs` after that stamp (untimed: the switch is armed after it). A side
 * that stamped first never waits: the peer sees its stamp (`seeMs` after each stamp is the look) and waits for it. Returns
 * {second, waitedMs, peerAgoMs}: peerAgoMs = from the peer's stamp to the end of the wait (null: no stamp of the peer's yet).
 */
export async function typedGap({ dir, slot, sym, gapMs = TYPED_GAP_MS, now = Date.now, sleep, stop = () => false, seeMs = 40 }) {
  const at = now()
  putTurn(typedStamp(dir, sym, slot), { slot, at })
  await sleep(seeMs)
  const peer = readTurn(typedStamp(dir, sym, 3 - slot))
  if (!peer || !Number.isFinite(peer.at)) return { second: false, waitedMs: 0, peerAgoMs: null }
  const second = peer.at < at || (peer.at === at && (3 - slot) < slot)
  const t0 = now()
  if (second) while (!stop() && now() < peer.at + gapMs) await sleep(Math.min(200, peer.at + gapMs - now()))
  return { second, waitedMs: now() - t0, peerAgoMs: now() - peer.at }
}
// node lib.mjs --self-check: the typed gap (two simulated sides on one clock)
export async function typedGapSelfCheck({ gap = typedGap, tmpDir }) {
  const fails = []
  const dir = join(tmpDir, 'typed-gap'); mkdirSync(dir, { recursive: true })
  let t = 1000
  const now = () => t, sleep = async (ms) => { t += Math.max(1, ms) }
  // (a) slot 1 stamps first: it goes at once; slot 2 stamping 1.5 s later waits until 8 s after slot 1's stamp
  const a1 = await gap({ dir, slot: 1, sym: 'AAPL', now, sleep })
  t += 1500
  const a2 = await gap({ dir, slot: 2, sym: 'AAPL', now, sleep })
  if (a1.second || a1.waitedMs !== 0) fails.push(`typed gap: the first side waited ${JSON.stringify(a1)}`)
  if (!a2.second || a2.peerAgoMs < TYPED_GAP_MS || a2.waitedMs < TYPED_GAP_MS - 1500 - 100) fails.push(`typed gap: the second side 1.5 s behind did not wait out ${TYPED_GAP_MS} ms: ${JSON.stringify(a2)}`)
  // (b) the peer typed it long ago: no wait
  t += 60000
  const b2 = await gap({ dir, slot: 1, sym: 'MSFT', now, sleep }); t += 20000
  const b1 = await gap({ dir, slot: 2, sym: 'MSFT', now, sleep })
  if (b2.waitedMs !== 0 || b1.waitedMs !== 0 || !b1.second) fails.push(`typed gap: a peer 20 s ahead still made a side wait: ${JSON.stringify([b2, b1])}`)
  // (c) the same ms on both sides (each sees the other): exactly one waits, slot 2
  putTurn(typedStamp(dir, 'NVDA', 2), { slot: 2, at: 500000 })
  const c1 = await gap({ dir, slot: 1, sym: 'NVDA', now: () => 500000, sleep: async () => {} })
  let tt = 500000
  const c2 = await gap({ dir, slot: 2, sym: 'NVDA', now: () => tt, sleep: async (ms) => { tt += Math.max(1, ms) } })
  if (c1.second || c1.waitedMs !== 0 || !c2.second || c2.peerAgoMs < TYPED_GAP_MS) fails.push(`typed gap: a tie did not send slot 1 first and make slot 2 wait: ${JSON.stringify([c1, c2])}`)
  // (d) the stage ends during the wait: it stops waiting
  t += 60000
  await gap({ dir, slot: 1, sym: 'TSLA', now, sleep })
  const d2 = await gap({ dir, slot: 2, sym: 'TSLA', now, sleep, stop: () => true })
  if (d2.waitedMs !== 0) fails.push(`typed gap: a stopped side kept waiting ${d2.waitedMs} ms`)
  return fails
}
export const RANGE_BLOCK = 60
/** the range plan: `src` in order, once each, RANGE_BLOCK for each of `rounds` box rounds (src is already the seed's shuffle) */
export function rangePlan(src, rounds) {
  const out = [], seen = new Set()
  for (let j = 0; j < src.length && out.length < rounds * RANGE_BLOCK; j++) if (!seen.has(src[j])) { seen.add(src[j]); out.push(src[j]) }
  return out
}
/** the seed of pair `pair`'s plan: (seed, pair) only, never the build, the packs, the ledger or the clock */
export const planSeed = (seed, pair) => (Math.imul((seed >>> 0) ^ 0x9e3779b9, 2654435761) ^ Math.imul((pair >>> 0) + 1, 40503)) >>> 0
/** the plan's tickers of box round `round` (from 1): the range board's list */
export const planBlock = (plan, round) => plan.slice((round - 1) * RANGE_BLOCK, round * RANGE_BLOCK)
/** the plan's key of turn step `step` of box round `round`: its click, date and pane are drawn from it */
export const planKey = (round, step) => (round - 1) * RANGE_BLOCK + step
/** the ticker turn step `step` of box round `round` clicks, or null past its block */
export const planAt = (plan, round, step) => (step >= 0 && step < RANGE_BLOCK ? plan[planKey(round, step)] ?? null : null)
/** a short fingerprint of a plan: the two sides' must be equal (verdict.py reads it) */
export const planHash = (plan) => { let h = 2166136261; for (const c of plan.join(',')) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h.toString(16) }
// node lib.mjs --self-check: the range plan
export function planSelfCheck() {
  const fails = [], src = Array.from({ length: 400 }, (_, i) => `T${i}`)
  const p = rangePlan(src, 3)
  if (p.length !== 3 * RANGE_BLOCK || p[0] !== 'T0' || p[1] !== 'T1' || new Set(p).size !== p.length) fails.push(`rangePlan: ${p.length} tickers, first ${p.slice(0, 3)}`)
  if (planSeed(7, 1) !== planSeed(7, 1) || planSeed(7, 1) === planSeed(7, 2) || planSeed(7, 1) === planSeed(8, 1)) fails.push('planSeed: one per (seed, pair)')
  if (rangePlan([...src].reverse(), 3).join() === p.join()) fails.push('rangePlan does not follow its source order')
  const b1 = planBlock(p, 1), b2 = planBlock(p, 2)
  if (b1.length !== RANGE_BLOCK || b1.some((x) => b2.includes(x))) fails.push('planBlock: the rounds\' blocks overlap or are short')
  if (planAt(p, 2, 0) !== b2[0] || planAt(p, 1, 5) !== b1[5] || planAt(p, 1, RANGE_BLOCK) !== null || planKey(2, 3) !== RANGE_BLOCK + 3) fails.push('planAt / planKey')
  if (planHash(p) !== planHash([...p]) || planHash(p) === planHash(rangePlan(src.slice(1), 3))) fails.push('planHash')
  return fails
}
/** (round 8, review B2) THE BOOT CHECK's rows, PURE so it runs both in the page (sweep.mjs embeds its source) and in the self-check.
 *  `rects` the list rows' boxes, `view` the list's scroll viewport already cut to the window ({left, top, right, bottom}),
 *  `hitAt(i, x, y)` what the page has at a point: 'self' (row i or inside it), 'list' (the list's own subtree), null (nothing),
 *  else a name. A row is clipped to the viewport first: one that shows less than 8 x 20 px of itself is NOT SHOWN (scrolled
 *  off, under the widget's edge), never covered. A shown row is hit at the centre of its CLIPPED box; only something outside the
 *  list there covers it (the list's own body or padding is not a cover, nor a point with nothing). Must stay self-contained. */
export function bootRows(rects, view, hitAt) {
  let rows = 0, covered = 0, hidden = 0
  const by = {}
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]
    const l = Math.max(r.left, view.left), t = Math.max(r.top, view.top), rr = Math.min(r.left + r.width, view.right), b = Math.min(r.top + r.height, view.bottom)
    if (rr - l < 20 || b - t < 8) { hidden++; continue }
    rows++
    const h = hitAt(i, l + Math.min(40, (rr - l) / 2), (t + b) / 2)
    if (h === 'self' || h === 'list' || h == null) continue
    covered++
    by[h] = (by[h] || 0) + 1
  }
  return { rows, covered, coveredBy: by, hidden }
}
// node lib.mjs --self-check: the boot check's rows, calibrated on the c-d5s smoke (run 51925460954): 0 dialogs and 3 of 7 rows read
// "covered" by the list's own body (pick mode), the widget's resize handle and nothing, while the plan clicked every ticker
// node lib.mjs --self-check: the pack wait's reopen rule (c-d5t: 60 / x60 by the jitter only, a reopen every 3 minutes drew it again)
export function packWaitSelfCheck() {
  const fails = []
  const jit = { jitter: { waiting: true, lastMs: 420000 }, lastIngest: [{ tf: '5', status: 'ingested' }], ingestState: { bad: {} } }
  if (packReopen(jit, 3 * 60000 + 5000).reopen) fails.push('packReopen: a device waiting its jitter was opened again after 3 minutes (that draws the jitter again)')
  if (!packReopen(jit, JITTER_QUIET_MS).reopen) fails.push('packReopen: a jitter wait past the longest jitter must reopen')
  const stalled = { jitter: { waiting: false }, lastIngest: [] }
  if (!packReopen(stalled, 3 * 60000 + 5000).reopen) fails.push('packReopen: a stall that is not the jitter must reopen after 3 quiet minutes, as before')
  if (packReopen(stalled, 60000).reopen || packReopen(null, 60000).reopen) fails.push('packReopen: reopened before 3 quiet minutes')
  if (!packReopen(null, 3 * 60000 + 5000).reopen) fails.push('packReopen: device info not read must reopen after 3 minutes, as before')
  const f = packStallFacts({ jitter: { waiting: true, lastMs: 420000 }, lastIngest: [{ tf: '5', status: 'ingested' }, { tf: 'D', status: 'error', error: 'network' }], ingestState: { bad: { D: { tries: 1, error: 'sha256' } }, noRoom: null } })
  for (const want of ['jitter WAITING (last drawn 420 s)', 'last ingest 1 fine, D error (network)', 'backed off D (1 tries, sha256)']) if (!f.includes(want)) fails.push(`packStallFacts: "${want}" not in "${f}"`)
  if (packStallFacts(null) !== 'device info not read') fails.push('packStallFacts: a missing info must say so')
  if (!packStallFacts(null, { D: { have: 52e6, of: 147e6 } }).includes('partial D 52 MB of 147 MB')) fails.push('packStallFacts: a partial download not named')
  if (!packGrew({ D: { have: 1 } }, { D: { have: 2 } }) || !packGrew({}, { D: { have: 0 } })) fails.push('packGrew: a growing (or new) partial must read as moving')
  if (packGrew({ D: { have: 2 } }, { D: { have: 2 } }) || packGrew({ D: { have: 2 } }, { D: { have: null } }) || packGrew(null, {})) fails.push('packGrew: a still or unreadable partial read as moving')
  // (round 11, G2) a pack held open grows by the store's usage; a still store, a first look or no usage is not growth
  if (!packGrew({ D: { have: null, open: true, usage: 5e7 } }, { D: { have: null, open: true, usage: 6e7 } })) fails.push('packGrew: a pack held open whose store grew must read as moving')
  if (packGrew({ D: { have: null, open: true, usage: 6e7 } }, { D: { have: null, open: true, usage: 6e7 } }) || packGrew({}, { D: { have: null, open: true, usage: 6e7 } })
      || packGrew({ D: { have: null, open: true, usage: null } }, { D: { have: null, open: true, usage: null } })) fails.push('packGrew: a held-open pack with a still (or unread) store read as moving')
  if (!packStallFacts(null, { D: { have: null, of: 147e6, open: true, usage: 9e7 } }).includes('partial D held open (store 90 MB) of 147 MB')) fails.push('packStallFacts: a held-open pack must say so')
  return fails
}
export function bootRowsSelfCheck() {
  const fails = []
  const view = { left: 0, top: 100, right: 300, bottom: 296 }   // the list's scroll viewport: 7 rows of 28 px
  const rects = Array.from({ length: 10 }, (_, i) => ({ left: 0, top: 100 + 28 * i, width: 300, height: 28 }))
  // the page as the smoke saw it: rows 0-6 in view answer themselves; below the viewport the list body (pick mode, its own
  // subtree), then the widget's resize handle, then nothing (past the window)
  const smoke = (i, x, y) => y < 296 ? 'self' : y < 324 ? 'list' : y < 352 ? 'div._rzHandle_x' : null
  const got = bootRows(rects, view, smoke)
  if (got.covered !== 0 || got.rows !== 7 || got.hidden !== 3) fails.push(`bootRows: the c-d5s board read ${got.covered} covered of ${got.rows} (hidden ${got.hidden}), wanted 0 of 7 ("clear")`)
  // the old reading, for the record: the UNclipped centres of the rows below the viewport land on those three
  const old = rects.slice(7).map((r) => smoke(0, 20, r.top + r.height / 2))
  if (old.join() !== 'list,div._rzHandle_x,') fails.push(`bootRows: the smoke's fixture no longer reproduces its three "covers": ${old}`)
  // the control: a real cover (a tour card over rows 2-3) is still covered
  const tour = (i, x, y) => (y > 150 && y < 210 ? 'div.tourCard' : 'self')
  const t = bootRows(rects, view, tour)
  if (t.covered !== 2 || t.coveredBy['div.tourCard'] !== 2) fails.push(`bootRows: a tour over two rows read ${t.covered} covered ${JSON.stringify(t.coveredBy)}`)
  // a shown row whose centre lands on the list's own body (pick mode's overlay, a gap in the row) is not covered by it
  const own = bootRows(rects.slice(0, 7), view, (i, x, y) => (i === 2 ? 'list' : 'self'))
  if (own.covered !== 0 || own.rows !== 7) fails.push(`bootRows: the list's own subtree read as a cover: ${JSON.stringify(own)}`)
  // a row half under the viewport's edge is hit at its CLIPPED centre (inside the view)
  const edge = bootRows([{ left: 0, top: 280, width: 300, height: 28 }], view, (i, x, y) => (y < 296 ? 'self' : 'div._rzHandle_x'))
  if (edge.rows !== 1 || edge.covered !== 0) fails.push(`bootRows: a row cut by the viewport's edge read ${JSON.stringify(edge)}`)
  return fails
}
/** the slot that takes the first date jump of step `step` of box round `round` */
export const turnFirst = (round, step) => ((round + step) % 2) + 1
const turnFile = (dir, what, key, slot) => join(dir, `turn-${what}-${key}-${slot}.json`)
const keyOf = (scope, step) => `${scope}-${step}`
const putTurn = (f, o) => { const t = `${f}.tmp`; writeFileSync(t, JSON.stringify(o)); renameSync(t, f) }
const readTurn = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')) } catch { return null } }
/** The steps of a stage: keyed by its box WINDOW (the same on both sides, from one epoch), counted on across a stage entered twice
 *  in one window; every loop of the stage takes a step, a failed one too (skipTurn), so the two sides' counts stay together. */
export function turnSteps() {
  const next = new Map()
  return { take: (scope) => { const n = next.get(scope) || 0; next.set(scope, n + 1); return n }, taken: (scope) => next.get(scope) || 0 }
}
/** wait for `file` of the peer: {got} or {why} (gone, left, stopped, late) */
async function waitTurn({ dir, slot, scope, file, waitMs, now, sleep, stop, t0 }) {
  for (;;) {
    const got = readTurn(file)
    if (got) return { got }
    if (existsSync(join(dir, `gone-${3 - slot}`))) return { why: 'the other side has gone' }
    if (existsSync(turnFile(dir, 'out', scope, 3 - slot))) return { why: 'the other side left the stage' }
    if (stop()) return { why: 'stopped' }
    if (now() - t0 > waitMs) return { why: `the other side did not answer in ${Math.round(waitMs / 1000)} s` }
    await sleep(50)
  }
}
/** every jump interval the peer wrote: [{key, start, end|null}] */
function peerJumps(dir, slot) {
  const out = [], re = new RegExp(`^turn-jump-(.+)-${3 - slot}\\.json$`)
  for (const f of readdirSync(dir)) { const m = re.exec(f); if (m) { const j = readTurn(join(dir, f)); if (j && Number.isFinite(j.start)) out.push({ key: m[1], start: j.start, end: Number.isFinite(j.end) ? j.end : null }) } }
  return out
}
/** ms of [a, b] covered by the peer's jumps (a jump still open runs to b) */
export function overlapMs(jumps, a, b) { let ms = 0; for (const j of jumps) ms += Math.max(0, Math.min(b, j.end ?? b) - Math.max(a, j.start)); return ms }
/** a step this side could not take (an error before its jump, no ticker left): said at once, so the peer never waits for it */
export function skipTurn({ dir, slot, scope, step, now = Date.now }) {
  const key = keyOf(scope, step), t = now()
  putTurn(turnFile(dir, 'at', key, slot), { slot, at: t, skipped: true }); putTurn(turnFile(dir, 'done', key, slot), { slot, at: t, skipped: true, alone: true })
}
/**
 * ONE date turn: settle, arrive, wait (first: for the peer to arrive; second: for the peer's turn to be over), jump, settle,
 * hand over, (first) wait for the peer's turn to be over. `jump()` makes the date jump and the way back; `settle()` resolves
 * the ms it waited for this side's page to go quiet. `state.lost` (per stage): a peer that did not ARRIVE once is looked for
 * once a turn after that, never waited for; the wait for the peer's done is always the whole waitMs (only the stage's end at
 * the ARRIVAL stops a turn: a first side never cuts the second's jump short).
 * Returns { key, first, stopped, alone, quiet, overlapMs, settleMs: {arrive, done}, waitedMs, why, jumped }.
 */
// THE CROSS-WARM STAMP (design 4): one sequence means the side that jumps SECOND asks the server for the same date windows seconds
// after the first did, so it can find the server's caches warm. `asked(start)` names the windows this side's jump fetched (lake or
// origin, from `start`); they go into its jump file, and the second side's turn counts how many of its own the peer asked for
// FIRST (`windows.peerFirst`, `peerAsked`). verdict.py holds the share of cross-warmed jumps equal between base and the candidate.
export async function dateTurn({ dir, slot, scope, step, round, jump, settle = async () => 0, asked = null, state = {}, waitMs = 45000, now = Date.now, sleep, stop = () => false }) {
  const first = turnFirst(round, step) === slot, key = keyOf(scope, step), t0 = now()
  const out = { key, first, stopped: false, alone: false, quiet: false, overlapMs: 0, settleMs: { arrive: 0, done: 0 }, waitedMs: 0, why: null, jumped: null }
  out.settleMs.arrive = await settle()
  putTurn(turnFile(dir, 'at', key, slot), { slot, at: now() })
  const tw = now()
  const w = await waitTurn({ dir, slot, scope, file: turnFile(dir, first ? 'at' : 'done', key, 3 - slot), waitMs: first && state.lost ? 0 : waitMs, now, sleep, stop, t0: tw })
  out.waitedMs = now() - tw
  if (w.why === 'stopped') { out.stopped = true; out.why = 'stopped'; putTurn(turnFile(dir, 'done', key, slot), { slot, at: now(), stopped: true }); return out }
  if (w.why) { out.alone = true; out.why = w.why; if (/did not answer/.test(w.why) && first) state.lost = true }
  else { out.alone = !!w.got.alone; if (out.alone) out.why = 'the other side went alone'; if (first) state.lost = false }
  const start = now(), jf = turnFile(dir, 'jump', key, slot)
  putTurn(jf, { start })
  let end = null
  try { out.jumped = await jump() } finally {
    out.settleMs.done = await settle()
    end = now()
    let mine = []
    let askedError = false
    try { mine = asked ? [...new Set(asked(start) || [])] : [] } catch { mine = []; askedError = true }
    putTurn(jf, asked ? { start, end, asked: mine } : { start, end })
    out.windows = asked ? { asked: mine.length, peerFirst: 0, ...(askedError ? { askedError: true } : {}) } : null
    putTurn(turnFile(dir, 'done', key, slot), { slot, at: end, alone: out.alone })
  }
  if (first && !out.alone) {
    const t1 = now(), e = await waitTurn({ dir, slot, scope, file: turnFile(dir, 'done', key, 3 - slot), waitMs, now, sleep, stop: () => false, t0: t1 })
    out.waitedMs += now() - t1
    if (e.why) { out.alone = true; out.why = e.why }
  }
  // THE STAMP, after the fact: quiet = no jump of the peer overlapped this one (start to the end of this side's settle)
  out.overlapMs = Math.round(overlapMs(peerJumps(dir, slot), start, end))
  out.quiet = out.overlapMs === 0
  if (out.windows) {
    const pj = readTurn(turnFile(dir, 'jump', key, 3 - slot)), theirs = new Set(pj && pj.start < start && Array.isArray(pj.asked) ? pj.asked : [])
    const mine = (readTurn(jf) || {}).asked || []
    out.peerAsked = mine.filter((k) => theirs.has(k))
    out.windows.peerFirst = out.peerAsked.length
  }
  return out
}
/** this side's range stage of `scope` is over (a `finally`): a peer still at its turns of that scope goes on alone at once */
export function leaveTurns(dir, slot, scope) { try { putTurn(turnFile(dir, 'out', scope, slot), { slot }) } catch { /* the peer's own limit ends its wait */ } }
/** a stage of `scope` entered again in its window: this side is back, its earlier leave no longer holds */
export function rejoinTurns(dir, slot, scope) { try { rmSync(turnFile(dir, 'out', scope, slot), { force: true }) } catch { /* the peer may wait once */ } }

// node lib.mjs --self-check: the quiet date turn (two simulated sides on one clock)
export async function turnSelfCheck({ turn = dateTurn, first = turnFirst, leave = leaveTurns, skip = skipTurn, steps = turnSteps, tmpDir }) {
  const fails = []
  let clock = 0
  const tick = async (ms) => { clock += ms; await new Promise((r) => setImmediate(r)) }
  const now = () => clock
  const dirOf = (name) => { const d = join(tmpDir, `turn-${name}`); mkdirSync(d, { recursive: true }); return d }
  const busy = async (ms) => { const end = clock + ms; while (clock < end) await tick(10) }
  // (a) who goes first alternates by step, and each slot is first in half the steps of a round, in every round
  for (let round = 1; round <= 3; round++) {
    const f = Array.from({ length: 10 }, (_, i) => first(round, i))
    if (f.filter((x) => x === 1).length !== 5 || f.some((x, i) => i && x === f[i - 1]) || f.some((x) => x !== 1 && x !== 2)) fails.push(`turnFirst of round ${round}: ${f.join(' ')}, wanted 1 and 2 by turns`)
  }
  // (b) two sides, four steps: each jump while the other side is idle, the first slot by turns, every row quiet; the second side's
  // jump starts only after the first side's tail has SETTLED (its settle is inside its turn), and each side's own settle is waited
  const d = dirOf('b'), log = []
  const side = async (slot, arriveAt, jumpMs, settleMs) => {
    const st = {}, res = []
    for (let s = 0; s < 4; s++) {
      while (clock < arriveAt + s * 1000) await tick(10)
      res.push(await turn({ dir: d, slot, scope: 'w0', step: s, round: 1, state: st, now, sleep: tick, waitMs: 45000,
        settle: async () => { await busy(settleMs); return settleMs },
        jump: async () => { log.push([clock, 'jump', slot, s]); await busy(jumpMs); log.push([clock, 'over', slot, s]); return 'row' } }))
    }
    return res
  }
  const [r1, r2] = await Promise.all([side(1, 0, 2000, 400), side(2, 3000, 1500, 700)])
  for (let s = 0; s < 4; s++) {
    const f = first(1, s), a = log.find((x) => x[1] === 'over' && x[2] === f && x[3] === s), b = log.find((x) => x[1] === 'jump' && x[2] === 3 - f && x[3] === s)
    const settleOfFirst = f === 1 ? 400 : 700
    if (!a || !b || b[0] < a[0] + settleOfFirst) fails.push(`step ${s}: the second side jumped at ${b && b[0]}, the first's jump was over at ${a && a[0]} and settles ${settleOfFirst} ms: wanted the second after the first's settle`)
    for (const [r, slot] of [[r1[s], 1], [r2[s], 2]]) if (!r.quiet || r.alone || r.first !== (f === slot) || r.overlapMs !== 0 || r.settleMs.arrive <= 0 || r.settleMs.done <= 0) fails.push(`step ${s} slot ${slot}: ${JSON.stringify(r)}, wanted quiet, not alone, first ${f === slot}, both settles waited`)
  }
  // (c) THE STAMP IS TRUTHFUL: a peer whose jump overlaps this one (it went on alone) makes this row NOT quiet, whatever the hand-over said
  const dc = dirOf('c'); clock = 0
  // (slot 1 is second at round 1 step 0: the peer's done says all is well, but its jump is still open)
  putTurn(turnFile(dc, 'done', keyOf('w', 0), 2), { slot: 2, at: 0, alone: false }); putTurn(turnFile(dc, 'jump', keyOf('w', 0), 2), { start: 100 })
  const c1 = await turn({ dir: dc, slot: 1, scope: 'w', step: 0, round: 1, now, sleep: tick, waitMs: 2000, jump: async () => { await busy(500) } })
  if (c1.quiet || c1.alone || !(c1.overlapMs >= 300)) fails.push(`a peer's jump overlapping this one: ${JSON.stringify(c1)}, wanted not quiet (overlap >= 300 ms) though the hand-over held`)
  // (d) a peer that never arrives: alone after the wait; the next turn as first is ONE look (lost), not another wait; a peer that
  // never jumped leaves the rows quiet (the stamp is what happened, not the hand-over). (Round 0, even steps: slot 1 is first.)
  const dd = dirOf('d'); clock = 0; const sd = {}
  const d1 = await turn({ dir: dd, slot: 1, scope: 'w', step: 0, round: 0, state: sd, now, sleep: tick, waitMs: 30000, jump: async () => {} })
  const d2 = await turn({ dir: dd, slot: 1, scope: 'w', step: 2, round: 0, state: sd, now, sleep: tick, waitMs: 30000, jump: async () => {} })
  if (!d1.alone || d1.waitedMs < 30000 || !sd.lost || !d2.alone || d2.waitedMs > 200 || !d1.quiet) fails.push(`a peer that never arrives: ${JSON.stringify([d1, d2, sd])}, wanted alone after 30 s, then lost: one look`)
  // (e) the peer answers again: a lost side that finds it on its one look is back in turns (lost cleared)
  putTurn(turnFile(dd, 'at', keyOf('w', 4), 2), { slot: 2, at: clock }); putTurn(turnFile(dd, 'done', keyOf('w', 4), 2), { slot: 2, at: clock, alone: false })
  const d3 = await turn({ dir: dd, slot: 1, scope: 'w', step: 4, round: 0, state: sd, now, sleep: tick, waitMs: 30000, jump: async () => {} })
  if (d3.alone || sd.lost) fails.push(`a lost side whose peer is back: ${JSON.stringify([d3, sd])}, wanted lost cleared`)
  // (f) a gone peer, a peer that left the stage: alone at once
  const df = dirOf('f'); goneFromSync(df, 2); clock = 0
  const f1 = await turn({ dir: df, slot: 1, scope: 'w', step: 0, round: 1, now, sleep: tick, jump: async () => {} })
  const dg = dirOf('g'); leave(dg, 2, 'w'); clock = 0
  const g1 = await turn({ dir: dg, slot: 1, scope: 'w', step: 0, round: 1, now, sleep: tick, waitMs: 30000, jump: async () => {} })
  const g2 = await turn({ dir: dg, slot: 1, scope: 'x', step: 0, round: 1, now, sleep: tick, waitMs: 30000, jump: async () => {} })
  if (!f1.alone || f1.waitedMs > 1000 || !g1.alone || g1.waitedMs > 1000 || !g2.alone || g2.waitedMs < 30000) fails.push(`a gone / departed peer: ${JSON.stringify([f1, g1, g2])}, wanted alone at once (another scope waited for)`)
  // (g) the stage's end at the arrival: STOPPED (no jump, never "alone"); the stage's end during the first's wait for the second's done
  // does NOT cut it short (the second's jump is still on)
  const dh = dirOf('h'); clock = 0; let jumped = false
  const h1 = await turn({ dir: dh, slot: 2, scope: 'w', step: 0, round: 1, now, sleep: tick, stop: () => true, jump: async () => { jumped = true } })
  if (!h1.stopped || h1.alone || jumped || h1.why !== 'stopped') fails.push(`a stopped turn: ${JSON.stringify(h1)}, wanted stopped, not alone, no jump`)
  const di = dirOf('i'); clock = 0; putTurn(turnFile(di, 'at', keyOf('w', 0), 2), { slot: 2, at: 0 })
  const i1p = turn({ dir: di, slot: 1, scope: 'w', step: 0, round: 0, now, sleep: tick, waitMs: 30000, stop: () => clock > 50, jump: async () => {} })
  const i2 = (async () => { while (clock < 3000) await tick(10); putTurn(turnFile(di, 'done', keyOf('w', 0), 2), { slot: 2, at: clock, alone: false }) })()
  const [i1] = await Promise.all([i1p, i2])
  if (i1.alone || i1.waitedMs < 2500) fails.push(`the stage's end during the first's wait for the second's done: ${JSON.stringify(i1)}, wanted the wait kept to the second's done`)
  // (h) a skipped step answers at once: the peer neither waits as first nor as second
  const dj = dirOf('j'); clock = 0; skip({ dir: dj, slot: 2, scope: 'w', step: 0, now }); skip({ dir: dj, slot: 2, scope: 'w', step: 1, now })
  const j0 = await turn({ dir: dj, slot: 1, scope: 'w', step: 0, round: 1, now, sleep: tick, waitMs: 30000, jump: async () => {} })
  const j1 = await turn({ dir: dj, slot: 1, scope: 'w', step: 1, round: 1, now, sleep: tick, waitMs: 30000, jump: async () => {} })
  if (j0.waitedMs > 1000 || j1.waitedMs > 1000 || !j0.quiet || !j1.quiet) fails.push(`a skipped step of the peer: ${JSON.stringify([j0, j1])}, wanted no wait either way`)
  // (i) the steps of a window count on across a second entry of the stage; another window counts from 0
  const S = steps(); const a = [S.take('w1'), S.take('w1'), S.take('w1'), S.take('w2'), S.take('w1')]
  if (a.join() !== '0,1,2,0,3') fails.push(`turnSteps: ${a.join()}, wanted 0,1,2,0,3`)
  // THE CROSS-WARM STAMP: the second side counts the windows the first asked for before it; the first side counts none
  {
    const dw = join(tmpDir, 'turn-warm'); mkdirSync(dw, { recursive: true })
    let clock = 0
    const tick = async (ms) => { clock += Math.max(1, ms) }
    const win = { 1: ['A_5@to=1', 'B_5@to=1'], 2: ['A_5@to=1', 'C_5@to=1'] }
    const side = (sl) => dateTurn({ dir: dw, slot: sl, scope: 'w', step: 0, round: 1, now: () => clock, sleep: tick, waitMs: 5000, asked: () => win[sl], jump: async () => { await tick(50) } })
    const [o1, o2] = await Promise.all([side(1), side(2)])   // (round 1, step 0: slot 2 first)
    const [fst, snd] = o2.first ? [o2, o1] : [o1, o2]
    if (!fst.windows || fst.windows.peerFirst !== 0 || !snd.windows || snd.windows.peerFirst !== 1 || snd.peerAsked[0] !== 'A_5@to=1' || snd.windows.asked !== 2)
      fails.push(`cross-warm stamp: first ${JSON.stringify(fst.windows)}, second ${JSON.stringify(snd.windows)} ${JSON.stringify(snd.peerAsked)}`)
    const bad = await dateTurn({ dir: dw, slot: 1, scope: 'u', step: 0, round: 1, now: () => clock, sleep: tick, waitMs: 0, asked: () => { throw new Error('x') }, jump: async () => {} })
    if (!bad.windows || bad.windows.askedError !== true || bad.windows.asked !== 0) fails.push(`cross-warm stamp: a throwing asked() is not flagged (${JSON.stringify(bad.windows)})`)
    const none = await dateTurn({ dir: dw, slot: 1, scope: 'v', step: 0, round: 1, now: () => clock, sleep: tick, waitMs: 0, jump: async () => {} })
    if (none.windows !== null && none.windows !== undefined) fails.push('cross-warm stamp without `asked`: windows should be null (designs before 4)')
  }
  return fails
}

// node lib.mjs --self-check: the time box's windows and the sides' meeting
export async function boxSelfCheck({ plan: planOf = boxPlan, windowOf = boxWindow, meet = meetPeers, tmpDir }) {
  const fails = []
  const R = 600000, E = Date.UTC(2026, 11, 25, 19, 0, 0), P = planOf(['range', 'charts'], { range: 0.6 })
  // (a) the windows: range for the first 360 s of every round, /charts for the 240 s after, round after round
  const want = [[E - 5000, 'range', 0, E, E + 360000], [E, 'range', 0, E, E + 360000], [E + 359999, 'range', 0, E, E + 360000], [E + 360000, 'charts', 0, E + 360000, E + 600000],
    [E + 599999, 'charts', 0, E + 360000, E + 600000], [E + 600000, 'range', 1, E + 600000, E + 960000], [E + 1199999, 'charts', 1, E + 960000, E + 1200000]]
  for (const [t, s, k, a, b] of want) {
    const w = windowOf(P, E, R, t)
    if (w.s !== s || w.k !== k || w.start !== a || w.end !== b) fails.push(`the window at epoch${t - E >= 0 ? '+' : ''}${(t - E) / 1000} s: ${w.s} round ${w.k} ${(w.start - E) / 1000}-${(w.end - E) / 1000} s, wanted ${s} round ${k} ${(a - E) / 1000}-${(b - E) / 1000} s`)
  }
  // (b) a plan it cannot hold is refused: a share for the last surface, a share of 1, none for the first, one surface, an unknown one
  for (const [what, ss, sh] of [['the last surface given a share', ['range', 'charts'], { range: 0.3, charts: 0.5 }], ['a share of 1', ['range', 'charts'], { range: 1 }], ['no share for the first', ['range', 'charts'], {}],
    ['one surface', ['charts'], {}], ['an unknown surface', ['range', 'charts'], { range: 0.5, grid: 0.2 }]]) {
    try { planOf(ss, sh); fails.push(`a box plan with ${what} was allowed`) } catch { /* refused, as it must be */ }
  }
  // (c) two sides ready 7 minutes apart (one waited for its packs) take ONE epoch, the later one's ready moment + the lead, so
  // every window starts and ends at the same moment on both
  const meetIn = (name) => { const d = join(tmpDir, name); mkdirSync(d, { recursive: true }); return d }
  let clock = E
  const tick = async (ms) => { clock += ms; await new Promise((r) => setImmediate(r)) }
  const d1 = meetIn('c'), late = E + 420000
  const one = meet({ dir: d1, slot: 1, waitMs: 30 * 60000, now: () => clock, sleep: tick })
  const two = (async () => { while (clock < late) await tick(1000); return meet({ dir: d1, slot: 2, waitMs: 30 * 60000, now: () => clock, sleep: tick }) })()
  const [m1, m2] = await Promise.all([one, two])
  if (m1.alone || m2.alone || m1.epoch !== m2.epoch || m1.epoch < late + 5000 || m1.epoch > late + 7000) fails.push(`two sides ready 7 minutes apart: epochs ${(m1.epoch - E) / 1000} / ${(m2.epoch - E) / 1000} s (alone ${m1.alone}/${m2.alone}), wanted one epoch at the later side's ready + 5 s (${(late + 5000 - E) / 1000} s)`)
  else for (const t of [m1.epoch, m1.epoch + 359999, m1.epoch + 360000, m1.epoch + 1000000]) { const a = windowOf(P, m1.epoch, R, t), b = windowOf(P, m2.epoch, R, t); if (a.s !== b.s || a.end !== b.end) fails.push(`the two sides on different boards at epoch+${(t - m1.epoch) / 1000} s: ${a.s} / ${b.s}`) }
  // (d) a peer that stopped before it was ready: this side goes on alone at once, not after the whole wait
  const d2 = meetIn('d'); goneFromSync(d2, 2); clock = E
  const m3 = await meet({ dir: d2, slot: 1, waitMs: 30 * 60000, now: () => clock, sleep: tick })
  if (!m3.alone || m3.waitedMs > 5000 || !/stopped before/.test(m3.why || '')) fails.push(`a peer gone before it was ready: ${JSON.stringify(m3)}, wanted alone within 5 s`)
  // (d2) a peer that was ready, went on alone and ENDED (its ready file left behind): alone, not an epoch from a run that is over
  const d4 = meetIn('d2'); writeFileSync(join(d4, 'ready-2.json'), JSON.stringify({ slot: 2, at: E - 1800000 })); goneFromSync(d4, 2); clock = E
  const m5 = await meet({ dir: d4, slot: 1, waitMs: 30 * 60000, now: () => clock, sleep: tick })
  if (!m5.alone) fails.push(`a peer whose run is over (ready and gone): paired on epoch ${(m5.epoch - E) / 1000} s, wanted alone`)
  // (e) a peer never ready: alone after the wait, not before it, and not forever
  const d3 = meetIn('e'); clock = E
  const m4 = await meet({ dir: d3, slot: 1, waitMs: 120000, now: () => clock, sleep: tick })
  if (!m4.alone || m4.waitedMs < 120000 || m4.waitedMs > 125000) fails.push(`a peer never ready: ${JSON.stringify(m4)}, wanted alone after 120-125 s`)
  return fails
}

// node lib.mjs --self-check: (design 7) THE RANGE PRESS'S FIRST PAINT and the order of a watch's views. Two halves:
//   stagedViewSelfCheck: stagedOf on recorded traces (design 6's shape and design 7's);
//   probeSelfCheck: the REAL page-probe.js in a simulated page (node:vm, a fake chart handle, frames and late frame callbacks under
//   the test's control), its record read by stagedOf: what the sweep would write.
export function stagedViewSelfCheck(staged = stagedOf) {
  const fails = []
  const R = (fr, tr, at, x = {}) => ({ at, sym: 'X', tf: '60', hk: '50000|1', ni: 49999, fr, tr, ...x })
  const snap = (label, at, visN, from, to, x = {}) => ({ label, at, rows: 50000, visN, from, to, oldest: 1, ...x })
  const flat = (from, to) => [snap('first', 20, 35, from, to), snap(300, 320, 35, from, to, { shift: [0, 0, 0] })]
  const ORIGIN = [50033.77, -49965.23], EDGE = [63.6, 3.95]
  const vm = (sg) => sg.staged.find((w) => w.startsWith('view moved')) || null
  // (a) design 6's record of a pending Origin press (DG, c-d6w pair 1): a log read (the old view) OLDER than the late first read (the
  // origin). Two views: still staged, but in their real order now (design 6 said "origin -> right edge"); design 7's probe never
  // writes this record (its first paint is the origin itself, (b))
  const a = staged({ first: R(...ORIGIN, undefined), log: [R(...EDGE, 294)], snaps: [snap('first', 583, 35, 10, 20), snap(60, 1044, 35, 10, 20, { shift: [0, 0, 0] })] })
  if (vm(a) !== 'view moved (63.6/3.95 -> 50033.77/-49965.23 bars) at +583 ms') fails.push(`a late first read after an older log read: ${JSON.stringify(a.staged)}, wanted "view moved (63.6/3.95 -> 50033.77/-49965.23 bars) at +583 ms"`)
  // (b) the ARTIFACT's shape as design 7 records it: rows arriving (hk, ni) before and after the late first read, the view never moving
  const b = staged({ first: R(...ORIGIN, 583), log: [R(...ORIGIN, 120, { hk: '55995|1' }), R(...ORIGIN, 700, { hk: '55995|1', ni: 55994 })], snaps: flat(10, 20) })
  if (b.staged.length) fails.push(`rows arriving under one view, read before and after a late first read: ${JSON.stringify(b.staged)}, wanted not staged`)
  // (c) a view that REALLY reverses: at the origin, then back at the right edge after the first read
  const c = staged({ first: R(...ORIGIN, 20), log: [R(...EDGE, 300)], snaps: flat(10, 20) })
  if (vm(c) !== 'view moved (50033.77/-49965.23 -> 63.6/3.95 bars) at +300 ms') fails.push(`a reversal after the first read: ${JSON.stringify(c.staged)}`)
  // (d) a fill under a stale view (DD, c-d6n pair 5: framed on the held first bar, the older rows fill the left half; no view move)
  const d = staged({ first: R(5130.77, -5063.23, 13), log: [R(5130.77, -5063.23, 161, { hk: '7093|1' })], snaps: [snap('first', 13, 35, 100, 200), snap(300, 313, 69, 90, 200, { shift: [0, 34, 0] })] })
  if (!d.staged.some((w) => w.startsWith('filled 35->69')) || vm(d)) fails.push(`a fill under the view: ${JSON.stringify(d.staged)}, wanted filled 35->69 and no view move`)
  // (e) two views both read before a late first read: the move between them, in order
  const e = staged({ first: R(300, 3.95, 340), log: [R(1900, 3.95, 150), R(300, 3.95, 250)], snaps: flat(10, 20) })
  if (vm(e) !== 'view moved (1900/3.95 -> 300/3.95 bars) at +250 ms') fails.push(`two views before a late first read: ${JSON.stringify(e.staged)}`)
  // (f) a design-6 record without a 'first' snapshot reads its log in log order against the first read, as before
  const f = staged({ first: R(...ORIGIN, undefined), log: [R(...EDGE, 300)], snaps: [snap(60, 100, 35, 10, 20), snap(150, 400, 35, 10, 20, { shift: [0, 0, 0] })] })
  if (!vm(f)) fails.push(`no first snapshot: ${JSON.stringify(f.staged)}, wanted the view move`)
  return fails
}

/** a page for page-probe.js: one chart `a`, its state `st` ({sym, tf, rows, store, storeOldest (the store's oldest bar: none = the chart's), from, to, toTime}), frames and message tasks on a test clock */
async function probePage(src) {
  const vm = await import('node:vm')
  const P = { clock: 1000, raf: [], msgs: [], timers: [], listeners: {} }
  const ctx = {
    console, __uctChartDebug: {},
    performance: { now: () => P.clock, setResourceTimingBufferSize() {}, addEventListener() {}, clearResourceTimings() {}, getEntriesByType: () => [], timeOrigin: 0 },
    requestAnimationFrame: (f) => P.raf.push(f),
    MessageChannel: function MessageChannel() { const p1 = { onmessage: null, close() {} }; this.port1 = p1; this.port2 = { postMessage: () => P.msgs.push({ at: P.clock, f: () => p1.onmessage && p1.onmessage({}) }) } },
    addEventListener: (t, f) => { (P.listeners[t] ||= []).push(f) },
    setTimeout: (f, ms = 0) => P.timers.push({ at: P.clock + ms, f }),
    document: { querySelector: () => null, visibilityState: 'visible' },
    sessionStorage: { getItem: () => null, removeItem() {} },
  }
  ctx.window = ctx; ctx.top = ctx
  vm.createContext(ctx); vm.runInContext(src, ctx)
  P.api = ctx.__sweep
  P.chart = (st) => {
    const at = () => { const n = st.rows.length; return [Math.max(0, Math.ceil(st.from - 0.5)), Math.min(n - 1, Math.floor(st.to + 0.5))] }
    ctx.__uctChartDebug.a = {
      drawnSeries: () => (st.rows.length ? { sym: st.sym, tf: st.tf } : null), visibleRange: () => ({ from: st.from, to: st.to }),
      newestIndex: () => (st.rows.length ? st.rows.length - 1 : null), historyKey: () => `${st.store}|${st.storeOldest ?? (st.rows.length ? st.rows[0].time : 0)}`,
      visibleTimeRange: () => (st.toTime != null ? { to: st.toTime } : null), renderedTail: () => { const [lo, hi] = at(); return st.rows.slice(lo, hi + 1) },
      history: () => ({ oldest: st.rows.length ? st.rows[0].time : null, count: st.rows.length }), newestBar: () => st.rows[st.rows.length - 1] || null }
  }
  // one frame: the due timers, then the frame callbacks; then the message tasks posted at least `late` ms ago (0: right after the frame)
  P.frame = (late) => {
    P.clock += 16.7
    for (const t of P.timers.filter((x) => x.at <= P.clock)) { P.timers.splice(P.timers.indexOf(t), 1); t.f() }
    const q = P.raf; P.raf = []; for (const f of q) f(P.clock)
    const due = P.msgs.filter((m) => P.clock - m.at >= late); P.msgs = P.msgs.filter((m) => !due.includes(m)); for (const m of due) m.f()
  }
  return P
}
/** the bars of a chart: n rows ending at the same newest bar whatever n is (older rows join on the left; a bar's prices by its time) */
const probeRows = (n, step = 3600, end = 1577880000) => Array.from({ length: n }, (_, i) => { const time = end - (n - 1 - i) * step, p = 100 + ((time / step) % 13); return { time, open: p, high: p + 1, low: p - 1, close: p + 0.5 } })

/** one press through the real probe: before = the chart's state, steps = [{at (ms after the press), set(st)}], late = how late the probe's
 *  after-frame task runs (ms). {ms, staged: [reasons], first, log} */
async function probePress(src, { before, steps, late = 0, kind = 'range', viewMs = null, ms = 5600 }) {
  const P = await probePage(src)
  const st = { sym: 'X', tf: '60', ...before }
  P.chart(st)
  P.api.arm({ sym: 'X', kind, charts: [{ id: 'a', tf: st.tf }], view: kind === 'date' ? { kind: 'date', ms: viewMs } : { kind: 'range' }, observe: 900, hang: 4000 })
  P.frame(0)
  const t0 = P.clock
  for (const f of P.listeners[kind === 'date' ? 'keydown' : 'click'] || []) f({ type: kind === 'date' ? 'keydown' : 'click', key: 'Enter', isTrusted: true, timeStamp: t0, target: null })
  const todo = steps.map((s) => ({ ...s }))
  while (P.clock - t0 < ms) { for (const s of todo) if (!s.done && P.clock - t0 >= s.at) { s.done = true; s.set(st) } P.frame(late) }
  const raw = JSON.parse(await P.api.finished()), c = raw.charts[0]
  return { status: raw.status, ms: c.ms, staged: c.ms == null ? null : stagedOf(c, { target: 'X' }).staged, first: c.first, log: c.log }
}

export async function probeSelfCheck({ probeSrc = null } = {}) {
  const src = probeSrc ?? readFileSync(new URL('./page-probe.js', import.meta.url), 'utf8')
  const fails = []
  const vmv = (r) => (r.staged || []).find((w) => w.startsWith('view moved'))
  const edge = (n, fr = 63.6, tr = 3.95) => ({ from: n - 1 - fr, to: n - 1 + tr })
  const prepend = (st, k) => { st.rows = probeRows(st.rows.length + k); st.from += k; st.to += k }   // older rows in, the view on the same bars
  const say = (name, r, want) => fails.push(`${name}: status ${r.status}, ms ${r.ms == null ? '-' : Math.round(r.ms)}, staged ${JSON.stringify(r.staged)}; wanted ${want}`)
  // (A) THE ARTIFACT: an Origin press pending on a 60m pane; the store's rows (30 ms), then the chart's (120 ms), arrive under the OLD
  // view; the view moves to the origin at 400 ms; the probe's after-frame task runs 500 ms late (the slow device). Design 7: ONE
  // paint, at the move (ms ~400), not staged. (Design 6 painted it at 30 ms and staged it "view moved".)
  const A = (late) => probePress(src, { late, before: { rows: probeRows(5000), store: 5000, ...edge(5000) }, steps: [
    { at: 30, set: (st) => { st.store = 50000; st.storeOldest = probeRows(50000)[0].time } },   // (the store's rows, OLDER bars: a prepend)
    { at: 120, set: (st) => { prepend(st, 45000); delete st.storeOldest } },
    { at: 400, set: (st) => { st.from = -33.77; st.to = 33.77 } }] })
  for (const late of [500, 0]) {
    const r = await A(late)
    if (r.status !== 'ok' || r.staged == null || r.staged.length || !(r.ms >= 383 && r.ms <= 420)) say(`an Origin press pending under the old view (after-frame ${late} ms late)`, r, 'one paint at the move (~400 ms), not staged')
  }
  // (B) a FILL UNDER A STALE VIEW: the origin framed on the 5,098 rows held (the left half blank), 1,995 older rows fill it at 300 ms
  const B = await probePress(src, { before: { rows: probeRows(5098), store: 5098, ...edge(5098) }, steps: [
    { at: 40, set: (st) => { st.from = -33.77; st.to = 33.77 } },
    { at: 300, set: (st) => { st.store = 7093; prepend(st, 1995) } }] })
  if (!(B.staged || []).some((w) => w.startsWith('filled 35->69')) || vmv(B)) say('rows filling the blank left half under the origin', B, 'staged "filled 35->69", no view move')
  // (C) a BLANK LEFT EDGE (3M on a 5m pane framed past the 100 rows drawn; 300 older rows drawn 260 ms later)
  const C = await probePress(src, { before: { tf: '5', rows: probeRows(100, 300), store: 100, ...edge(100, 62, 4) }, steps: [
    { at: 40, set: (st) => { st.from = -200; st.to = 103 } },
    { at: 300, set: (st) => { st.store = 400; st.rows = probeRows(400, 300); st.from += 300; st.to += 300 } }] })
  if (!(C.staged || []).some((w) => w.startsWith('filled 100->300'))) say('a blank left edge filled', C, 'staged "filled 100->300"')
  // (D) a view that REALLY reverses: 1Y at 40 ms, back to the old view at 300 ms; and (E) the same, the reversal after a late first read
  const D = (late, back) => probePress(src, { late, before: { rows: probeRows(2000), store: 2000, ...edge(2000) }, steps: [
    { at: 40, set: (st) => { Object.assign(st, edge(2000, 1763.6, 3.95)) } },
    { at: back, set: (st) => { Object.assign(st, edge(2000)) } }] })
  const d1 = await D(0, 300), d2 = await D(200, 600)
  if (!vmv(d1) || !/^view moved \(1763\.6\/3\.95 -> 63\.6\/3\.95 bars\)/.test(vmv(d1))) say('1Y then back to the old view', d1, 'staged "view moved (1763.6/3.95 -> 63.6/3.95 bars)"')
  if (!vmv(d2)) say('1Y then back after a late first read', d2, 'staged "view moved"')
  // (G) review of #6608: a picture change under the OLD view before the move still paints, so the move after it stays staged: the old
  // view's blank left edge filled by older rows (G1), newer bars appended under a right-anchored old view (G2); each on time and late.
  // (A, a prepend under a view inside the rows, stays one paint: the control.) (H) a 1.2-bar nudge, then the real move: staged (the
  // 1-bar threshold); a 0.9-bar nudge is no paint. With the after-frame callback 500 ms late each paints at the change all the same, but
  // the move falls before the late re-read and is not seen (the known limit of a late callback, designs 6 and 7: a follow-up)
  const G1 = (late) => probePress(src, { late, before: { rows: probeRows(100), store: 100, ...edge(100, 150, 3.95) }, steps: [
    { at: 50, set: (st) => { st.store = 400; prepend(st, 300) } },
    { at: 400, set: (st) => { Object.assign(st, edge(400, 250, 3.95)) } }] })
  const G2 = (late) => probePress(src, { late, before: { rows: probeRows(2000, 3600, 1577880000 - 10 * 3600), store: 2000, ...edge(2000) }, steps: [
    { at: 50, set: (st) => { st.rows = probeRows(2010); st.store = 2010; Object.assign(st, edge(2010)) } },
    { at: 400, set: (st) => { Object.assign(st, edge(2010, 1763.6, 3.95)) } }] })
  const H = (late, by) => probePress(src, { late, before: { rows: probeRows(2000), store: 2000, ...edge(2000) }, steps: [
    { at: 50, set: (st) => { Object.assign(st, edge(2000, 63.6 + by, 3.95)) } },
    { at: 400, set: (st) => { Object.assign(st, edge(2000, 1763.6, 3.95)) } }] })
  for (const late of [0, 500]) {
    const g1 = await G1(late), g2 = await G2(late), h = await H(late, 1.2)
    const want = late ? '' : ', staged'
    if ((!late && !(g1.staged || []).length) || !(g1.ms < 100)) say(`the old view's blank left edge filled, then the move (after-frame ${late} ms late)`, g1, `painted at the fill (~50 ms)${want}`)
    if ((!late && !(g2.staged || []).length) || !(g2.ms < 100)) say(`bars appended under the old view, then the move (after-frame ${late} ms late)`, g2, `painted at the append (~50 ms)${want}`)
    if ((!late && !vmv(h)) || !(h.ms < 100)) say(`a 1.2-bar nudge, then the move (after-frame ${late} ms late)`, h, `painted at the nudge (~50 ms)${want} "view moved"`)
  }
  const h9 = await H(0, 0.9)
  if (h9.staged == null || h9.staged.length || !(h9.ms >= 383)) say('a 0.9-bar nudge, then the move', h9, 'one paint at the move (~400 ms), not staged')
  // (F) a DATE JUMP whose window replaces the series at the same distance from its newest bar (fr / tr unchanged, the rows changed,
  // the right edge at the date): it paints when the window is drawn (the row count stays a date jump's sign, design 6 and 7)
  const day = Date.UTC(2020, 0, 15)
  const F = await probePress(src, { kind: 'date', viewMs: day, before: { rows: probeRows(2000), store: 2000, ...edge(2000), toTime: 1577880000 }, steps: [
    { at: 150, set: (st) => { st.rows = probeRows(1800, 3600, day / 1000); st.store = 1800; Object.assign(st, edge(1800)); st.toTime = day / 1000 } }] })
  if (F.status !== 'ok' || !(F.ms >= 133 && F.ms <= 170)) say('a date window drawn at the same distance from its newest bar', F, 'painted at ~150 ms')
  return fails
}

// node lib.mjs --self-check: the candle comparison's regular-hours window can be wrong both ways (2026-12-25)
export function halfDaySelfCheck(compare = compareBars) {
  const fails = []
  // chart times are the New York wall clock (fromChart); the server's are unix seconds (EST in December: +5 h)
  const wall = (d, h, m) => Date.UTC(2026, 11, d, h, m) / 1000, real = (d, h, m) => wall(d, h, m) + 18000
  const bar = (t, i) => [t, 10 + i, 11 + i, 9 + i, 10.5 + i, 1000 + i]
  const span = (d, h0, m0, h1, m1, at) => { const o = []; for (let t = h0 * 60 + m0, i = 0; t < h1 * 60 + m1; t += 5, i++) o.push(bar(at(d, Math.floor(t / 60), t % 60), i)); return o }
  const run = (d, drawnTo, srvTo, nowSec) => compare({ tf: '5', eth: false, drawn: span(d, 9, 30, ...drawnTo, wall), srv: span(d, 9, 30, ...srvTo, real), forming: false, nowSec, atEdge: true })
  // (a) the 2026-12-24 half day read at 20:00 ET: the chart drawn to its 13:00 close, the server holding post-market to 17:00
  const a = run(24, [13, 0], [17, 0], real(24, 20, 0))
  if (a.nDiff !== 0 || !a.compared) fails.push(`a half day drawn to its 13:00 close, post-market on the server: nDiff ${a.nDiff} ${JSON.stringify(a.kinds)} (compared ${a.compared}), wanted 0`)
  // (b) the same day with the chart stalled at 12:00: still behind, by the 12 regular-hours bars 12:00-12:55 and no more
  const b = run(24, [12, 0], [17, 0], real(24, 20, 0))
  if (!(b.diff || []).some((x) => x.what === 'behind the server by 12 bar(s)')) fails.push(`a half-day chart stalled at 12:00: ${JSON.stringify(b.kinds)} ${JSON.stringify(b.diff[0])}, wanted behind the server by 12 bar(s)`)
  // (c) a full day (2026-12-23) stalled at the half day's close is still behind until 16:00: 36 bars 13:00-15:55
  const c = run(23, [13, 0], [20, 0], real(23, 21, 0))
  if (!(c.diff || []).some((x) => x.what === 'behind the server by 36 bar(s)')) fails.push(`a full day stalled at 13:00: ${JSON.stringify(c.kinds)}, wanted behind the server by 36 bar(s)`)
  // (d) a full day drawn to 16:00 with post-market on the server: nothing differs
  const d = run(23, [16, 0], [20, 0], real(23, 21, 0))
  if (d.nDiff !== 0) fails.push(`a full day drawn to 16:00, post-market on the server: nDiff ${d.nDiff} ${JSON.stringify(d.kinds)}, wanted 0`)
  if (rthCloseMin(nyDayNo(real(24, 12, 0))) !== 780 || rthCloseMin(nyDayNo(real(23, 12, 0))) !== 960) fails.push('the calendar: 2026-12-24 must close at 13:00, 2026-12-23 at 16:00')
  return fails
}
if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('/switch-rig/lib.mjs') && process.argv.includes('--self-check')) {
  const { mkdtempSync } = await import('node:fs'), { tmpdir } = await import('node:os')
  const tmpDir = mkdtempSync(join(tmpdir(), 'rig-box-'))
  let fails
  try { fails = [...halfDaySelfCheck(), ...await boxSelfCheck({ tmpDir }), ...await turnSelfCheck({ tmpDir }), ...await typedGapSelfCheck({ tmpDir }), ...planSelfCheck(), ...bootRowsSelfCheck(), ...packWaitSelfCheck(), ...stagedViewSelfCheck(), ...await probeSelfCheck()] } finally { rmSync(tmpDir, { recursive: true, force: true }) }
  for (const f of fails) console.log('self-check FAILED:', f)
  console.log(fails.length ? `${fails.length} failure(s)` : 'lib self-check: a half day drawn to 13:00 matches its post-market server, a stalled one is behind by 12, a full day closes at 16:00 both ways; the time box: its windows and refusals, two sides ready 7 minutes apart on one epoch, a gone or absent peer; the quiet date turn: first by turns, each jump after the other side settled, a truthful stamp, lost and back, gone / departed / stopped / skipped peers, steps per window; the typed gap (design 6): the second side waits out 8 s from the first side stamp, a peer long ahead costs nothing, a tie goes to slot 1, a stopped side stops; the range plan (design 5): one plan in the order of its source, one per (seed, pair), a block a round, keyed by (round, step); the boot check: the c-d5s board clear, a real cover caught, rows clipped to the viewport; the pack wait: a jitter wait never reopened before the longest jitter, any other stall after 3 minutes, the device facts named; the range press (design 7, the real page-probe in a simulated page): an Origin press pending under the old view paints once at its move, not staged, a fill under the origin, a blank left edge filled and a view that reverses are staged, a picture change under the old view (a blank left edge filled, bars appended) or a 1.2-bar nudge before the move paints and stays staged, a 0.9-bar one does not; a date window drawn at the same distance from its newest bar paints; a watch\'s views in the order they were read')
  process.exit(fails.length ? 1 : 0)
}
