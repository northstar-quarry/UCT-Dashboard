// HOW SOON IS THE CURRENT CANDLE THERE? (2026-12-29, a member: "every time i switch to new chart on intraday timeframe
// there is a little lag in loading the current price and correct current candle")
//
// The switch passes grade when the new symbol's chart is PAINTED. What it paints first is the newest copy the page holds
// (up to about a minute old, and on 1m without the running minute); the live stream then brings the candle up to now.
// This reads that second moment, per press and per chart, from a pass run with --stream-log=1:
//   shown    the first frame with the new symbol's name and candles
//   current  the first frame from then on whose newest bar is one the live stream had sent for this chart by then
//   right    the same as a member sees it (2026-12-31, `isCurrent`): the candle and price on the chart are what a chart shows that was on the live
//            stream all along. `current` takes any bar of the last 1.5 s, so an old price passes; and it needs one, so a ticker that has not
//            traded for two seconds fails. `right` asks the trades themselves
//   behind   current - shown: how long a member looks at a candle that is not the current one
// and where the time went: when the page asked for the pair (`asked`), when that connection opened, its first live bar.
//
// NOBODY HAD TRADED YET (2026-12-31). A new minute (hour) has no candle before its first trade, and no page can show one: META's 1m chart read
// 1,951 ms late because that minute's first trade came 1.9 s after the press. Such a press says nothing about the page, so it is told apart by
// the trade's own time (`traded`, ms after the press):
//   none 'quiet'    the first live candle is a newer one than the picture's, its trade was done after the press, and the stream had spoken for this
//                   ticker before the press: it would have sent an earlier one at once
//   none 'unsure'   the same, but not one bar of the ticker before the press: also what a ticker looks like that the server had to start first
// The summary's `there` counts the others (a current candle was there to be shown), with `current` and `right` over those: how many within 60 ms,
// middle, 9 in 10, slowest.
//
//   node live_after_switch.mjs <dir or .jump.json ...> [--rows]      node live_after_switch.mjs --self-check
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, basename } from 'node:path'
import { pathToFileURL } from 'node:url'

// document-start: the page's /api/stream/bars connections and every bar they carried, on performance.now()'s clock
function streamLog() {
  if (window.top !== window || window.__streamLog) return
  const L = (window.__streamLog = [])
  const E = window.EventSource
  if (!E) return
  const now = () => Math.round(performance.now() * 10) / 10
  let n = 0
  const W = function (url, o) {
    const t0 = performance.now()
    const es = new E(url, o)
    try {
      const u = new URL(String(url), location.origin)
      if (u.pathname === '/api/stream/bars') {
        const id = ++n
        // the last field: ms of the page's main thread from this call to the end of the page's own callback
        const row = [now(), id, 'new', u.searchParams.get('bars') || '', u.searchParams.get('ahead') || '', null]
        L.push(row)
        queueMicrotask(() => { row[5] = Math.round((performance.now() - t0) * 100) / 100 })
        es.addEventListener('open', () => L.push([now(), id, 'open']))
        es.addEventListener('bar', (ev) => {
          try {
            // the last field: when the trade that made this frame was done at the exchange, on this page's clock (null: a frame without it)
            const d = JSON.parse(ev.data), t = now(), tt = d.bar.trade_ts
            if (L.length < 40000) L.push([t, id, 'bar', d.sym, String(d.tf), d.bar.t, d.bar.c, d.bar.final === true ? 1 : 0, tt ? Math.round(t - (Date.now() - tt)) : null])
          } catch { /* not a bar */ }
        })
        const close = es.close.bind(es)
        es.close = () => { L.push([now(), id, 'close']); close() }
      }
    } catch { /* the page's stream comes first */ }
    return es
  }
  W.prototype = E.prototype
  Object.assign(W, { CONNECTING: 0, OPEN: 1, CLOSED: 2 })
  window.EventSource = W
}
export const STREAM_LOG_JS = `(${streamLog.toString()})()`

const CHARTS = ['flip-chart', 'flip-chart-2']
const same = (a, b) => a != null && b != null && Math.abs(a - b) < 1e-6
const ET = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
const WALL = new Map()
/** A moment (ms) as the chart writes it: New York's wall clock, in seconds, as if it were UTC. */
export function wall(ms) {
  if (!WALL.has(ms)) {
    const o = Object.fromEntries(ET.formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]))
    WALL.set(ms, Date.UTC(o.year, o.month - 1, o.day, o.hour, o.minute, o.second) / 1000)
  }
  return WALL.get(ms)
}

/** What a chart that was on the live stream all along needs to show a trade: exchange to us 120-170 ms, us to the page 10-40, a frame. */
export const LIVE_LAG_MS = 200
/** Is `nb` ([time, price] of a chart's newest candle) the current one at the moment `t`? `rows`: every bar the stream sent for the pair, also those that
 *  came later than `t`; `closed`: connection -> when it ended.
 *  Yes when it is a bar of the stream whose trade was done by then, and a chart that was on the stream all along would show no later one yet:
 *    a bar that came as it happened   two frames (40 ms) after it arrived: the exchange's own delay is not the switch's
 *    a bar a connection began with    LIVE_LAG_MS after its trade: it was there for others before this connection opened (a log without the trades'
 *                                     times: after its arrival)
 *  A bar the page held from a connection that has ended proves nothing: what was traded since is not known. */
export function isCurrent(nb, t, rows, closed) {
  const later = (a, b) => a[5] > b[5] || (a[5] === b[5] && a[0] > b[0])
  const began = new Map()
  for (const r of rows) if (!began.has(r[1])) began.set(r[1], r[0])
  const due = (r) => (r[8] != null && r[0] <= began.get(r[1]) + 5 ? r[8] + LIVE_LAG_MS : r[0] + 40)
  let mine = null
  for (const r of rows) {
    if (!same(r[6], nb[1]) || wall(r[5]) !== nb[0] || !(r[7] || (r[8] ?? r[0]) <= t + 50)) continue
    if (r[0] <= t && closed.get(r[1]) <= t) continue
    if (!mine || later(r, mine)) mine = r
  }
  return !!mine && !rows.some((r) => later(r, mine) && due(r) <= t)
}

/** A timeframe press's first frame with the other timeframe's candles: the ticker stays, so it is told by the newest candle's time (it
 *  moved by something else than one candle of the old timeframe) or by how many candles there are. */
function otherTimeframe(c, old, fromTf) {
  if (!old) return true
  const by = c.nb[0] - old.nb[0]
  return (by !== 0 && by !== Number(fromTf) * 60) || (c.ni != null && old.ni != null && Math.abs(c.ni - old.ni) > 2)
}

/** A timeframe is chosen with the mouse: the chart answers the button going down, and the press is stamped with the click after it, about 85 ms
 *  later; a frame's own stamp is its start. So the other timeframe can stand in a frame from before the press's stamp. */
const PRESS_BEGAN_MS = 110

/** One press, one chart. `log`: the run's stream log so far (every press's rows, in order); `tf`: the chart's minutes. */
export function readPress(p, chart, tf, log) {
  const at = (f) => f.c && f.c[chart]
  const frames = p.frames.filter(at)
  const from = p.dir === 'tf' ? p.key - PRESS_BEGAN_MS : p.key
  const pre = frames.filter((f) => f.t < from).pop()
  const old = pre && at(pre).nb
  const shownF = p.dir === 'tf' ? frames.find((f) => f.t >= from && at(f).nb && otherTimeframe(at(f), old && at(pre), p.fromTf))
    : frames.find((f) => f.t >= p.key && at(f).hs === p.sym && at(f).nb && !(old && at(f).nb[0] === old[0] && same(at(f).nb[1], old[1])))
  if (!shownF) return { sym: p.sym, chart, tf, why: 'the new symbol was never shown' }
  const bars = log.filter((r) => r[2] === 'bar' && r[3] === p.sym && r[4] === tf && !r[7])
  const end = frames[frames.length - 1].t
  const mine = bars.filter((r) => r[0] <= end)
  const conn = new Map()
  for (const r of log) if (r[2] === 'new' && `${r[3]},${r[4]}`.split(',').includes(`${p.sym}:${tf}`)) conn.set(r[1], { asked: r[0] })
  for (const r of log) if (r[2] === 'open' && conn.has(r[1])) conn.get(r[1]).open = r[0]
  // the pair's first connection of THIS press: one asked for within the 5 s before the key (typing prepares the chart), or after
  const c0 = [...conn.values()].find((c) => c.asked >= p.key - 5000)
  const first = mine.find((r) => c0 && r[0] >= c0.asked)
  const nbShown = at(shownF).nb
  const closed = new Map(log.filter((r) => r[2] === 'close').map((r) => [r[1], r[0]]))
  const pair = log.filter((r) => r[2] === 'bar' && r[3] === p.sym && r[4] === tf && r[0] <= end)
  let current = null, right = null
  for (const f of frames) {
    if (f.t < shownF.t) continue
    const nb = at(f).nb
    if (!nb) continue
    if (!current && mine.some((r) => r[0] <= f.t && f.t - r[0] < 1500 && same(r[6], nb[1]) && wall(r[5]) === nb[0])) current = f
    if (!right && isCurrent(nb, f.t, pair, closed)) right = f
    if (current && right) break
  }
  const rel = (x) => (x == null ? null : Math.round(x - p.key)), seen = (f) => (f ? Math.max(0, rel(f.t)) : null)
  const live = first ? first[6] : null
  // what the first picture was off by, in whole bars missing at its right edge (below zero: the picture was ahead of the stream)
  const barsMissing = first ? Math.round((wall(first[5]) - nbShown[0]) / 60 / Number(tf)) : null
  // nobody had traded yet (the header): also not when the server's own answer brought the newer candle before the stream did
  const none = barsMissing > 0 && first[8] > p.key && !frames.some((f) => f.t > shownF.t && f.t < first[0] && at(f).nb && at(f).nb[0] > nbShown[0])
    ? (log.some((r) => r[2] === 'bar' && r[3] === p.sym && r[0] < p.key) ? 'quiet' : 'unsure') : null
  return { sym: p.sym, chart, tf, shown: seen(shownF), asked: c0 ? rel(c0.asked) : null, open: c0 ? rel(c0.open) : null, firstBar: first ? rel(first[0]) : null,
    traded: first ? rel(first[8]) : null, none,
    current: seen(current), right: seen(right), behind: current ? Math.round(current.t - shownF.t) : null,
    barsMissing,
    // its price against the first live one
    offPct: live ? Math.abs(nbShown[1] / live - 1) * 100 : null,
    reconnects: log.filter((r) => r[2] === 'new' && r[0] >= p.key && r[0] <= p.key + 2000).length }
}

export const TFS = { m5h1: ['5', '60'], m1: ['1', '15'], four: ['1', '15'] }
export function readRun(presses, tfs) {
  const rows = []; const log = []
  for (const p of presses) {
    log.push(...(p.stream || []))
    if (p.dir === 'tf') { if (Number(p.tf) > 0) rows.push(readPress(p, CHARTS[0], String(p.tf), log)); continue }   // (one chart's press)
    CHARTS.forEach((c, i) => { if (tfs[i]) rows.push(readPress(p, c, tfs[i], log)) })
  }
  return rows
}
/** The page's live bar connections from the first press to the end: how many it opened, a press and a minute; the most it opened
 *  in any 2 s; the most open at once. */
export function connections(presses) {
  const log = presses.flatMap((p) => p.stream || []).sort((a, b) => a[0] - b[0])
  const from = presses[0].key - 1000, end = presses[presses.length - 1].frames.slice(-1)[0].t
  const open = new Set(); const at = []; let most = 0
  for (const [t, id, what] of log) {
    if (what === 'new') { open.add(id); if (t >= from && t <= end) at.push(t) } else if (what === 'close') open.delete(id)
    if (t >= from && t <= end) most = Math.max(most, open.size)
  }
  return { opened: at.length, perPress: +(at.length / presses.length).toFixed(1), perMinute: +(at.length / ((end - from) / 60000)).toFixed(1),
    in2s: Math.max(0, ...at.map((t) => at.filter((x) => x >= t && x < t + 2000).length)), openAtOnce: most }
}
/** The regroups: for every pair carried from a closed connection to the next one, how long no developing bar came for it (ms):
 *  its last on the old connection to its first on the new one. */
export function regroupGaps(presses) {
  const log = presses.flatMap((p) => p.stream || []).sort((a, b) => a[0] - b[0])
  const conns = new Map()
  for (const r of log) {
    if (r[2] === 'new') conns.set(r[1], { at: r[0], pairs: new Set(`${r[3]},${r[4]}`.split(',').filter(Boolean)), first: new Map(), last: new Map(), closed: null })
    const c = conns.get(r[1])
    if (!c) continue
    if (r[2] === 'close') c.closed = r[0]
    if (r[2] === 'bar' && !r[7]) { const k = `${r[3]}:${r[4]}`; if (!c.first.has(k)) c.first.set(k, r[0]); c.last.set(k, r[0]) }
  }
  const all = [...conns.values()]
  const gaps = []
  for (const a of all) {
    if (a.closed == null) continue
    for (const [k, last] of a.last) {
      const b = all.find((x) => x !== a && x.pairs.has(k) && x.at >= a.closed - 50 && x.at <= a.closed + 50 && x.first.has(k))
      if (b) gaps.push(b.first.get(k) - last)
    }
  }
  return { pairs: gaps.length, p50: r0(q(gaps, 0.5)), p90: r0(q(gaps, 0.9)), max: r0(q(gaps, 1)) }
}
/** What opening one connection cost the page's main thread (ms). */
export function openCost(presses) {
  const v = presses.flatMap((p) => p.stream || []).filter((r) => r[2] === 'new' && r[5] != null).map((r) => r[5])
  return { n: v.length, p50: q(v, 0.5), p90: q(v, 0.9), max: q(v, 1) }
}
/** A page left alone after its last press: the connections it opened from 5 s after it to the end of the log. */
export function atRest(presses) {
  const log = presses.flatMap((p) => p.stream || []).sort((a, b) => a[0] - b[0])
  const from = presses[presses.length - 1].key + 5000, end = log[log.length - 1][0]
  return { seconds: Math.round((end - from) / 1000), opened: log.filter((r) => r[2] === 'new' && r[0] >= from).length }
}
const r0 = (x) => (x == null ? null : Math.round(x))
const q = (v, x) => { const s = v.filter((n) => n != null).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * x))] : null }
export function summary(rows) {
  const ok = rows.filter((r) => !r.why)
  const of = (k) => ok.map((r) => r[k])
  // the presses with a current candle to show: the stream spoke for the pair while the chart was looked at (or the chart itself never came)
  const there = rows.filter((r) => r.why || ((r.firstBar != null || r.right != null) && !r.none)), when = (k) => there.map((r) => (r.why || r[k] == null ? Infinity : r[k]))
  const fin = (x) => (Number.isFinite(x) ? x : null), reach = (v) => ({ in60: v.filter((x) => x <= 60).length, p50: fin(q(v, 0.5)), p90: fin(q(v, 0.9)), max: fin(q(v, 1)) })
  return { there: there.length, current: reach(when('current')), right: reach(when('right')),
    quiet: rows.filter((r) => r.none === 'quiet').length, unsure: rows.filter((r) => r.none === 'unsure').length,
    n: rows.length, neverCurrent: rows.filter((r) => r.why || r.current == null).length, shown: q(of('shown'), 0.5), asked: q(of('asked'), 0.5), firstBar: q(of('firstBar'), 0.5),
    current50: q(of('current'), 0.5), current90: q(of('current'), 0.9), behind50: q(of('behind'), 0.5), behind90: q(of('behind'), 0.9), behindMax: q(of('behind'), 1),
    reconnects: q(of('reconnects'), 0.5) }
}

function selfCheck() {
  const fr = (t, hs, nb) => ({ t, c: { 'flip-chart': { hs, nb } } })
  const T = 1800000000, W = wall(T * 1000)
  const press = (late) => ({ sym: 'QQQ', key: 1000,
    frames: [fr(990, 'OLD', [W, 50]), fr(1016, 'OLD', [W, 50]), fr(1033, 'QQQ', [W, 400]), fr(1300, 'QQQ', [W, 400]), fr(late, 'QQQ', [W, 401]), fr(3000, 'QQQ', [W, 401])],
    stream: [[950, 1, 'new', 'SPY:5', ''], [1400, 2, 'new', 'QQQ:5,SPY:5', ''], [1450, 2, 'open'], [late - 10, 2, 'bar', 'QQQ', '5', T * 1000, 401, 0]] })
  const r = readRun([press(1550)], ['5'])[0]
  const want = { shown: 33, asked: 400, open: 450, firstBar: 540, current: 550, right: 550, behind: 517, barsMissing: 0, reconnects: 1, none: null }
  for (const [k, v] of Object.entries(want)) if (r[k] !== v) throw new Error(`self-check: ${k} ${r[k]}, not ${v}`)
  const slow = readRun([press(2550)], ['5'])[0]
  if (!(slow.behind > r.behind + 900)) throw new Error('self-check: a later candle did not read later')
  const none = press(1550); none.stream = none.stream.slice(0, 2)
  if (readRun([none], ['5'])[0].current !== null) throw new Error('self-check: no live bar, yet the candle read as current')
  const c = connections([press(1550)])   // the page's connection from before the press, never closed here, counts as open
  if (c.opened !== 2 || c.openAtOnce !== 2 || c.in2s !== 2) throw new Error(`self-check: connections ${JSON.stringify(c)}`)
  // a regroup: SPY's last bar at 1380 on the old connection, its first at 1600 on the new one, which opened as the old closed
  const g = press(1550)
  g.stream.push([1380, 1, 'bar', 'SPY', '5', T * 1000, 9, 0], [1400.4, 1, 'close'], [1600, 2, 'bar', 'SPY', '5', T * 1000, 9, 0], [9000, 2, 'bar', 'SPY', '5', T * 1000, 9, 0])
  if (JSON.stringify(regroupGaps([g])) !== '{"pairs":1,"p50":220,"p90":220,"max":220}') throw new Error(`self-check: gaps ${JSON.stringify(regroupGaps([g]))}`)
  if (JSON.stringify(atRest([g])) !== '{"seconds":3,"opened":0}') throw new Error(`self-check: rest ${JSON.stringify(atRest([g]))}`)
  // a timeframe press: the ticker and the price stay, the newest candle's start goes back ten minutes; a new 5m candle is not the 15m chart
  const tfPress = { sym: 'QQQ', dir: 'tf', fromTf: '5', tf: '15', key: 1000,
    frames: [fr(880, 'QQQ', [W + 600, 50]), fr(990, 'QQQ', [W + 600, 50]), fr(1010, 'QQQ', [W + 900, 50]), fr(1040, 'QQQ', [W, 50]), fr(1200, 'QQQ', [W, 51])],
    stream: [[900, 3, 'new', 'QQQ:15', ''], [980, 3, 'open'], [1190, 3, 'bar', 'QQQ', '15', T * 1000, 51, 0]] }
  const t = readRun([tfPress], ['5', '60'])
  if (t.length !== 1 || t[0].tf !== '15' || t[0].shown !== 40 || t[0].current !== 200) throw new Error(`self-check: a timeframe press ${JSON.stringify(t)}`)
  // the same press answered while the button went down: the 15m chart stands in a frame stamped before the click; 1.2 s later older candles join
  const early = { ...tfPress, frames: [[890, W + 600, 50, 700], [950, W, 50, 420], [1010, W, 50, 420], [1195, W, 51, 420], [2200, W, 51, 900]]
    .map(([at, nb, price, ni]) => ({ t: at, c: { 'flip-chart': { hs: 'QQQ', nb: [nb, price], ni } } })) }
  const e = readRun([early], ['5', '60'])[0]
  if (e.shown !== 0 || e.current !== 195) throw new Error(`self-check: a timeframe answered at the button ${JSON.stringify(e)}`)
  // nobody had traded yet: the new candle's first trade is done 1.3 s after the press, and arrives 0.15 s later
  const later = (spoke, traded, answer, tf = '5') => ({ sym: 'QQQ', key: 1000,
    frames: [fr(990, 'OLD', [W, 50]), fr(1033, 'QQQ', [W, 400]), fr(1400, 'QQQ', answer ? [W + tf * 60, 401] : [W, 400]), fr(2460, 'QQQ', [W + tf * 60, 402]), fr(3000, 'QQQ', [W + tf * 60, 402])],
    stream: [...(spoke ? [[880, 1, 'new', 'QQQ:1', ''], [900, 1, 'bar', 'QQQ', '1', T * 1000, 400, 0, 750]] : []), [1010, 2, 'new', `QQQ:${tf}`, ''], [1040, 2, 'open'],
      [2450, 2, 'bar', 'QQQ', tf, (T + tf * 60) * 1000, 402, 0, traded]] })
  const says = (...a) => { const x = readRun([later(...a)], [a[3] || '5'])[0]; return `${x.none} ${x.traded} ${x.barsMissing} ${x.current}` }
  if (says(true, 2300) !== 'quiet 1300 1 1460') throw new Error(`self-check: a minute nobody had traded in reads ${says(true, 2300)}`)
  if (says(false, 2300) !== 'unsure 1300 1 1460') throw new Error(`self-check: a ticker the stream never spoke for reads ${says(false, 2300)}`)
  if (says(true, 700) !== 'null -300 1 1460') throw new Error(`self-check: a candle that was there before the press reads ${says(true, 700)}`)
  if (says(true, 2300, true) !== 'null 1300 1 1460') throw new Error(`self-check: a candle the server's answer had reads ${says(true, 2300, true)}`)
  if (says(true, null) !== 'null null 1 1460') throw new Error(`self-check: a log without the trade's time reads ${says(true, null)}`)
  const sum = summary([later(true, 2300), later(false, 2300), later(true, 700), press(1550)].map((x) => readRun([x], ['5'])[0]))
  if (JSON.stringify([sum.there, sum.quiet, sum.unsure, sum.current]) !== '[2,1,1,{"in60":0,"p50":1460,"p90":1460,"max":1460}]') throw new Error(`self-check: the summary ${JSON.stringify(sum)}`)
  // `right`: [bars of the 5m chart: arrived, connection, price, traded, final?, bucket], what the chart shows at 1033 and from 1200 on
  const reads = (bars, first, then, more = []) => { const x = readRun([{ sym: 'QQQ', key: 1000, frames: [fr(990, 'OLD', [W, 50]), fr(1033, 'QQQ', first), fr(1200, 'QQQ', then), fr(1500, 'QQQ', then)],
    stream: [[300, 2, 'new', 'QQQ:5', ''], [350, 2, 'open'], ...bars.map(([t, id, c, d, fin = 0, b = 0]) => [t, id, 'bar', 'QQQ', '5', (T + b) * 1000, c, fin, d]), ...more].sort((a, b) => a[0] - b[0]) }], ['5'])[0]; return `${x.current} ${x.right}` }
  const is = (what, got, want) => { if (got !== want) throw new Error(`self-check: ${what} reads ${got}, not ${want}`) }
  is('the price of half a second ago', reads([[500, 2, 401, 400], [700, 2, 402, 600]], [W, 401], [W, 402]), '33 200')
  is('the same in a log without the trades\' times', reads([[500, 2, 401], [700, 2, 402]], [W, 401], [W, 402]), '33 200')
  is('a trade of 0.1 s ago, still on its way', reads([[500, 2, 401, 400], [1010, 2, 402, 930]], [W, 401], [W, 402]), '33 33')
  is('no trade for three seconds', reads([[-2000, 2, 401, -2150]], [W, 401], [W, 401], [[-2100, 2, 'open']]), 'null 33')
  is('the same bar from a connection that has ended', reads([[-2000, 7, 401, -2150], [1190, 2, 402, 900]], [W, 401], [W, 402], [[500, 7, 'close']]), '200 200')
  is('a price the stream confirms later', reads([[1190, 2, 401, 700]], [W, 401], [W, 401]), '200 33')
  is('a closed candle, nobody traded since', reads([[380, 2, 401, null, 1]], [W, 401], [W, 401]), 'null 33')
  is('a closed candle, the next one traded for 0.6 s', reads([[380, 2, 401, null, 1], [620, 2, 402, 450, 0, 300]], [W, 401], [W + 300, 402]), '200 200')
  is('the same with the same price', reads([[380, 2, 401, null, 1], [620, 2, 401, 450, 0, 300]], [W, 401], [W + 300, 401]), '200 200')
  is('a closed candle the stream names later, without a time', reads([[1190, 2, 401, null, 1]], [W, 401], [W, 401]), 'null 33')
  is('a price that is traded only after the picture', reads([[500, 2, 401, 400], [1190, 2, 402, 1150]], [W, 402], [W, 402]), '200 200')
  is('a trade of 0.3 s ago that only a new connection tells', reads([[500, 2, 401, 400], [1190, 3, 402, 700]], [W, 401], [W, 402]), '33 200')
  is('a trade of 0.3 s ago that the exchange sent late', reads([[500, 2, 401, 400], [1010, 2, 402, 700]], [W, 401], [W, 402]), '33 33')
  // an hour that is missing on a 1h chart is one bar
  if (says(true, 700, false, '60') !== 'null -300 1 1460') throw new Error(`self-check: a missing hour reads ${says(true, 700, false, '60')}`)
  const own = press(1550); own.frames = own.frames.slice(0, 2)
  if (!readRun([own], ['5'])[0].why) throw new Error('self-check: the old chart read as the new one')
  console.log('live_after_switch: ok')
}

function files(a) {
  if (!statSync(a).isDirectory()) return [a]
  return readdirSync(a, { recursive: true }).map(String).filter((f) => /LIVE-[^/\\]*\.jump\.json$/.test(f)).map((f) => join(a, f))
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--self-check')) selfCheck()
  else {
    const args = process.argv.slice(2).filter((a) => !a.startsWith('--'))
    for (const f of args.flatMap(files).sort()) {
      const board = (/LIVE-([a-z0-9]+)-/.exec(basename(f)) || [])[1]
      const presses = JSON.parse(readFileSync(f, 'utf8'))
      const rows = readRun(presses, TFS[board] || [])
      console.log(`\n${f}`)
      const pace = presses.length > 1 ? Math.round((presses[presses.length - 1].key - presses[0].key) / (presses.length - 1)) : null
      console.log('  connections', JSON.stringify(connections(presses)), '| ms a press', pace)
      console.log('  regroup gaps', JSON.stringify(regroupGaps(presses)), '| opening one costs', JSON.stringify(openCost(presses)), '| at rest', JSON.stringify(atRest(presses)))
      for (const tf of [...new Set([...(TFS[board] || []), ...rows.map((r) => r.tf)])]) console.log(`  ${tf}m`, JSON.stringify(summary(rows.filter((r) => r.tf === tf))))
      if (process.argv.includes('--rows')) for (const r of rows) console.log('   ', JSON.stringify(r))
    }
  }
}
