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
    const es = new E(url, o)
    try {
      const u = new URL(String(url), location.origin)
      if (u.pathname === '/api/stream/bars') {
        const id = ++n
        L.push([now(), id, 'new', u.searchParams.get('bars') || '', u.searchParams.get('ahead') || ''])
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

/** One press, one chart. `log`: the run's stream log so far (every press's rows, in order); `tf`: the chart's minutes. */
export function readPress(p, chart, tf, log) {
  const at = (f) => f.c && f.c[chart]
  const frames = p.frames.filter(at)
  const pre = frames.filter((f) => f.t < p.key).pop()
  const old = pre && at(pre).nb
  const shownF = frames.find((f) => f.t >= p.key && at(f).hs === p.sym && at(f).nb && !(old && at(f).nb[0] === old[0] && same(at(f).nb[1], old[1])))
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

const TFS = { m5h1: ['5', '60'], m1: ['1', '15'] }
export function readRun(presses, tfs) {
  const rows = []; const log = []
  for (const p of presses) {
    log.push(...(p.stream || []))
    CHARTS.forEach((c, i) => { if (tfs[i]) rows.push(readPress(p, c, tfs[i], log)) })
  }
  return rows
}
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
      const rows = readRun(JSON.parse(readFileSync(f, 'utf8')), TFS[board] || [])
      console.log(`\n${f}`)
      for (const tf of TFS[board] || []) console.log(`  ${tf}m`, JSON.stringify(summary(rows.filter((r) => r.tf === tf))))
      if (process.argv.includes('--rows')) for (const r of rows) console.log('   ', JSON.stringify(r))
    }
  }
}
