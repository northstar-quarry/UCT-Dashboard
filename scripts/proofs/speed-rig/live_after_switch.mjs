// HOW SOON IS THE CURRENT CANDLE THERE? (2026-12-29, a member: "every time i switch to new chart on intraday timeframe
// there is a little lag in loading the current price and correct current candle")
//
// The switch passes grade when the new symbol's chart is PAINTED. What it paints first is the newest copy the page holds
// (up to about a minute old, and on 1m without the running minute); the live stream then brings the candle up to now.
// This reads that second moment, per press and per chart, from a pass run with --stream-log=1:
//   shown    the first frame with the new symbol's name and candles
//   current  the first frame from then on whose newest bar is one the live stream had sent for this chart by then
//   behind   current - shown: how long a member looks at a candle that is not the current one
// and where the time went: when the page asked for the pair (`asked`), when that connection opened, its first live bar.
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
          try { const d = JSON.parse(ev.data); if (L.length < 40000) L.push([now(), id, 'bar', d.sym, String(d.tf), d.bar.t, d.bar.c, d.bar.final === true ? 1 : 0]) } catch { /* not a bar */ }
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

/** A timeframe press's first frame with the other timeframe's candles: the ticker stays, so it is told by the newest candle's time (it
 *  moved by something else than one candle of the old timeframe) or by how many candles there are. */
function otherTimeframe(c, old, fromTf) {
  if (!old) return true
  const by = c.nb[0] - old.nb[0]
  return (by !== 0 && by !== Number(fromTf) * 60) || (c.ni != null && old.ni != null && Math.abs(c.ni - old.ni) > 2)
}

/** One press, one chart. `log`: the run's stream log so far (every press's rows, in order); `tf`: the chart's minutes. */
export function readPress(p, chart, tf, log) {
  const at = (f) => f.c && f.c[chart]
  const frames = p.frames.filter(at)
  const pre = frames.filter((f) => f.t < p.key).pop()
  const old = pre && at(pre).nb
  const shownF = p.dir === 'tf' ? frames.find((f) => f.t >= p.key && at(f).nb && otherTimeframe(at(f), old && at(pre), p.fromTf))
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
  // the chart's bar times are the exchange's wall clock: the whole hours between them and the stream's
  const nbShown = at(shownF).nb
  let current = null
  for (const f of frames) {
    if (f.t < shownF.t) continue
    const nb = at(f).nb
    if (nb && mine.some((r) => r[0] <= f.t && f.t - r[0] < 1500 && same(r[6], nb[1]) && (nb[0] * 1000 - r[5]) % 3600000 === 0)) { current = f; break }
  }
  const rel = (x) => (x == null ? null : Math.round(x - p.key))
  const live = first ? first[6] : null
  return { sym: p.sym, chart, tf, shown: rel(shownF.t), asked: c0 ? rel(c0.asked) : null, open: c0 ? rel(c0.open) : null, firstBar: first ? rel(first[0]) : null,
    current: current ? rel(current.t) : null, behind: current ? Math.round(current.t - shownF.t) : null,
    // what the first picture was off by: whole bars missing at its right edge, and the price against the first live one
    barsMissing: first ? Math.round((((first[5] / 1000 - nbShown[0]) % 3600 + 3600) % 3600) / 60 / Number(tf)) % 60 : null,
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
  return { n: rows.length, neverCurrent: rows.filter((r) => r.why || r.current == null).length, shown: q(of('shown'), 0.5), asked: q(of('asked'), 0.5), firstBar: q(of('firstBar'), 0.5),
    current50: q(of('current'), 0.5), current90: q(of('current'), 0.9), behind50: q(of('behind'), 0.5), behind90: q(of('behind'), 0.9), behindMax: q(of('behind'), 1),
    reconnects: q(of('reconnects'), 0.5) }
}

function selfCheck() {
  const fr = (t, hs, nb) => ({ t, c: { 'flip-chart': { hs, nb } } })
  const T = 1800000000
  const press = (late) => ({ sym: 'QQQ', key: 1000,
    frames: [fr(990, 'OLD', [T, 50]), fr(1016, 'OLD', [T, 50]), fr(1033, 'QQQ', [T, 400]), fr(1300, 'QQQ', [T, 400]), fr(late, 'QQQ', [T, 401]), fr(3000, 'QQQ', [T, 401])],
    stream: [[950, 1, 'new', 'SPY:5', ''], [1400, 2, 'new', 'QQQ:5,SPY:5', ''], [1450, 2, 'open'], [late - 10, 2, 'bar', 'QQQ', '5', T * 1000, 401, 0]] })
  const r = readRun([press(1550)], ['5'])[0]
  const want = { shown: 33, asked: 400, open: 450, firstBar: 540, current: 550, behind: 517, barsMissing: 0, reconnects: 1 }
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
    frames: [fr(990, 'QQQ', [T + 600, 50]), fr(1010, 'QQQ', [T + 900, 50]), fr(1040, 'QQQ', [T, 50]), fr(1200, 'QQQ', [T, 51])],
    stream: [[900, 3, 'new', 'QQQ:15', ''], [980, 3, 'open'], [1190, 3, 'bar', 'QQQ', '15', T * 1000, 51, 0]] }
  const t = readRun([tfPress], ['5', '60'])
  if (t.length !== 1 || t[0].tf !== '15' || t[0].shown !== 40 || t[0].current !== 200) throw new Error(`self-check: a timeframe press ${JSON.stringify(t)}`)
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
