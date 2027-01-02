// stay_read.mjs <a.jsonl> [<b.jsonl>] [--per=10]: what a page left open (stay_open.mjs) received and what its charts showed; with two files
// (the two sides of a LIVE-stay pass, open at the same time) also whether every minute's volume was the same on both and in the server's answer.
//   node stay_read.mjs --self-check
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const files = process.argv.slice(2).filter((a) => !a.startsWith('--')), per = Number((process.argv.find((a) => a.startsWith('--per=')) || '--per=10').slice(6))
const iso = (ms) => new Date(ms).toISOString().slice(11, 19), s1 = (ms) => (ms / 1000).toFixed(1)
const DTF = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
const ET = new Map()                                            // a moment (ms) as the chart writes it: New York's wall clock as if it were UTC, in seconds
const etOf = (ms) => { if (!ET.has(ms)) { const p = Object.fromEntries(DTF.formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)])); ET.set(ms, Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000) } return ET.get(ms) }
const shownHour = (ms) => { const h = (etOf(ms) % 86400) / 3600; return h >= 4 && h < 20 }          // the chart's axis: 04:00 to 20:00 New York
const hm = (et) => new Date(et * 1000).toISOString().slice(11, 16)
/** the longest `at` (times, ascending) stood still between a and b: from the last one before a to the first one after b */
const still = (at, a, b) => { let m = 0, last = a; for (const t of at) { if (t < a) { last = t; continue } m = Math.max(m, t - last); last = t; if (t > b) return m } return Math.max(m, b - last) }
const usual = (at, a, b) => { const x = at.filter((t) => t >= a && t <= b), d = x.slice(1).map((t, i) => t - x[i]).sort((p, q) => p - q); return d.length > 5 ? `${s1(d[Math.floor(d.length * 0.9)])} / ${s1(d.at(-1))}` : 'too few' }

function read(file) {
  const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  console.log(`\n=== ${file}`)
  for (const r of rows) if (r.opened || r.list !== undefined || r.err || r.pageError || r.fatal) console.log(iso(r.at), r.opened ? `open on ${r.opened}, page ${String(r.page).slice(0, 60)}` : JSON.stringify(r).slice(0, 220))
  const F = { 1: [], 5: [] }, C = { 1: [], 5: [] }, CON = new Map()  // every frame and every change of the chart's newest candle (wall ms); connection -> { asked, open, close, pairs }
  const V = { 1: new Map(), 5: new Map() }                      // candle -> its volume on the chart when it was first seen 3 s or more after its end
  const newest = { 1: null, 5: null }, H = { 1: [], 5: [] }, G = new Map(), firsts = [], seenPre = { 1: null, 5: null }
  const on = rows.find((r) => r.opened)?.opened                 // the ticker on screen: the prepared one's frames say nothing about these charts
  let loads = 0, perfWas = 0                                    // a page left alone loads itself again after a release (lib/quietReload.js): its connections are numbered from 1 again
  for (const r of rows) {
    if (!r.log) continue
    const off = r.wall - r.perf
    if (r.perf < perfWas) { loads++; for (const c of CON.values()) if (!c.close) c.gone ??= off; firsts.push(`${iso(off)} THE PAGE LOADED ITSELF AGAIN`) }
    perfWas = r.perf
    const k = Math.floor(r.wall / (per * 60000)), now = etOf(Math.floor(r.wall / 1000) * 1000)
    if (!G.has(k)) G.set(k, { n: { 1: 0, 5: 0 }, asked: 0, closed: 0, samples: 0, behind: { c1: 0, c5: 0 }, worst: 0, heap: 0, gap: 0, last: null })
    const g = G.get(k)
    for (const [t, tf] of r.clog || []) C[tf]?.push(off + t)
    for (const [tf, key] of [[1, 't1'], [5, 't5']]) for (const b of r[key] || []) if (now >= b[0] + tf * 60 + 3 && !V[tf].has(b[0])) V[tf].set(b[0], b[5])
    for (const e of r.log) {
      const at = off + e[0], id = loads ? `${loads}.${e[1]}` : String(e[1]), c = CON.get(id) || {}
      if (e[2] === 'new') { CON.set(id, { asked: at, pairs: e[3] }); g.asked++; firsts.push(`${iso(at)} asked #${id} ${e[3]}`) }
      else if (e[2] === 'open') { c.open = at; firsts.push(`${iso(at)} open #${id}`) }
      else if (e[2] === 'close') { c.close = at; g.closed++; firsts.push(`${iso(at)} closed #${id}`) }
      else if (e[2] === 'bar' && F[e[4]]) {
        const tf = e[4]
        F[tf].push(at); g.n[tf]++; if (g.last) g.gap = Math.max(g.gap, at - g.last); g.last = at
        if (on && e[3] !== on) continue
        if (!newest[tf] || e[5] >= newest[tf].t) {
          if (!newest[tf] || e[5] !== newest[tf].t || e[6] !== newest[tf].c) H[tf].push({ t: e[5], c: e[6], at })   // each candle and price the stream moved to, in order
          newest[tf] = { t: e[5], c: e[6], at }
        }
        if (seenPre[tf] == null && shownHour(e[5]) && e[5] > rows[0].at) seenPre[tf] = { t: e[5], at }
      }
    }
    g.samples++; g.heap = r.heap
    for (const [c, tf] of [['c1', '1'], ['c5', '5']]) {
      const f = newest[tf]; if (!f || !shownHour(f.t)) continue
      // behind: since when the stream has gone past what the chart shows (a chart that shows nothing the stream sent: since its last word)
      const h = H[tf], is = (x) => r[c] && r[c][0] === etOf(x.t) && Math.abs(r[c][1] - x.c) < 1e-6, i = h.findLastIndex(is), same = i >= 0 && i === h.length - 1
      const late = same ? 0 : r.wall - (i < 0 ? f.at : h[i + 1].at)
      if (late > 1500) { g.behind[c]++; g.worst = Math.max(g.worst, late) }
      if (same && seenPre[tf] && !seenPre[tf].shown && f.t >= seenPre[tf].t) seenPre[tf].shown = r.wall
    }
  }
  console.log('from      frames 1m/5m   asked closed  samples behind 1m/5m  worst s  longest quiet s  heap MB')
  for (const [k, g] of [...G].sort((a, b) => a[0] - b[0])) console.log(`${iso(k * per * 60000)}  ${String(g.n[1]).padStart(5)}/${String(g.n[5]).padEnd(5)}   ${String(g.asked).padStart(3)} ${String(g.closed).padStart(5)}   ${String(g.samples).padStart(5)}  ${g.behind.c1}/${g.behind.c5}  ${s1(g.worst).padStart(9)}  ${s1(g.gap).padStart(10)}   ${g.heap}`)
  console.log('connections: ' + firsts.slice(0, 60).join(' | '))
  for (const tf of ['1', '5']) if (seenPre[tf]) console.log(`${tf}m: first candle of the charts' hours came ${iso(seenPre[tf].at)}, on the chart by ${seenPre[tf].shown ? iso(seenPre[tf].shown) : 'NEVER'} (looked at every sample)`)
  console.log('a connection that ended, 5 minutes old or more (1m chart, seconds): age | until the next was open | longest without a frame, without a change on the chart, from 2 s before to 10 s after | the 2 minutes before: 9 in 10 / longest, frames; chart')
  for (const [id, c] of CON) {
    if (!c.open || !c.close || c.close - c.open < 300000) continue
    const rest = [...CON.values()].filter((x) => x !== c && x.open), other = rest.some((x) => x.open <= c.close && !((x.close ?? x.gone) <= c.close)), next = Math.min(...rest.filter((x) => x.open > c.close).map((x) => x.open))
    console.log(`  #${id} ${iso(c.close)}   ${s1(c.close - c.open).padStart(6)} | ${other ? 'one was open' : Number.isFinite(next) ? s1(next - c.close) : 'none'} | ${s1(still(F[1], c.close - 2000, c.close + 10000))}, ${s1(still(C[1], c.close - 2000, c.close + 10000))} | ${usual(F[1], c.close - 122000, c.close - 2000)}; ${usual(C[1], c.close - 122000, c.close - 2000)}`)
  }
  const end = rows.find((r) => r.end)?.end, server = { 1: new Map(), 5: new Map() }
  if (end && !end.err) for (const tf of ['1', '5']) {
    const E = end[tf], S = new Map(E.server.map((b) => [etOf(b[0] > 1e11 ? b[0] : b[0] * 1000), b])), from = etOf(rows[0].at), bad = []
    let n = 0, miss = 0
    for (const [t, b] of S) server[tf].set(t, b[5])
    for (const b of (E.chart || []).slice(0, -1)) { const s = S.get(b[0]); if (!s) { miss++; continue } n++; if ([1, 2, 3, 4, 5].some((i) => b[i] != null && Math.abs(b[i] - s[i]) > 1e-6)) bad.push([hm(b[0]), b.slice(1), s.slice(1)]) }
    const have = new Set((E.chart || []).map((b) => b[0])), hole = [...S.keys()].filter((t) => t > E.chart?.[0]?.[0] && t < E.chart?.at(-1)?.[0] && !have.has(t))
    console.log(`${tf}m at the end: ${n} candles beside the server's (price and volume), ${bad.length} differ, ${hole.length} missing on the chart, ${miss} the server has not; ${(E.chart || []).filter((b) => b[0] >= from).length} since the page opened, ${(E.chart || []).filter((b) => b[5] == null).length} without a volume`)
    for (const b of bad.slice(0, 8)) console.log(`   ${b[0]}  chart ${b[1].join(' ')} | server ${b[2].join(' ')}`)
  }
  const N = rows.find((r) => r.next)?.next
  if (N) {
    if (!N.sym || N.err || !N['1']) console.log(`the prepared next row: NOT READ ${JSON.stringify(N).slice(0, 160)}`)
    else for (const tf of ['1', '5']) {
      const S = new Map((N[tf].server || []).map((b) => [etOf(b[0] > 1e11 ? b[0] : b[0] * 1000), b]))
      const against = (chart) => { const c = (chart || []).slice(0, -1).filter((b) => S.has(b[0])), bad = c.filter((b) => [1, 2, 3, 4, 5].some((i) => b[i] != null && Math.abs(b[i] - S.get(b[0])[i]) > 1e-6)); return [c.length, bad] }
      const [n0, bad0] = N.first?.sym === N.sym ? against(N.first[tf]) : [0, []], [n1, bad1] = against(N[tf].chart)
      console.log(`${tf}m of the prepared next row, ${N.sym}: as it came forward ${n0} candles beside the server's, ${bad0.length} differ; 2.6 s later ${n1}, ${bad1.length} differ (price and volume)`)
      for (const b of [...bad0.slice(0, 4), ...bad1.slice(0, 4)]) console.log(`   ${hm(b[0])}  chart ${b.slice(1).join(' ')} | server ${S.get(b[0]).slice(1).join(' ')}`)
    }
  }
  return { file, V, server, cuts: [...CON.values()].filter((c) => c.open && c.close && c.close - c.open >= 300000).map((c) => c.close) }
}

function report(files) {
  const R = files.map(read)
  if (R.length !== 2) return
  const [a, b] = R
  for (const tf of [1, 5]) {
    const both = [...a.V[tf].keys()].filter((t) => b.V[tf].has(t)).sort((x, y) => x - y), sv = new Map([...a.server[tf], ...b.server[tf]])
    const diff = both.filter((t) => a.V[tf].get(t) !== b.V[tf].get(t)), offs = both.filter((t) => sv.has(t) && (a.V[tf].get(t) !== sv.get(t) || b.V[tf].get(t) !== sv.get(t)))
    console.log(`\n${tf}m, each candle's volume 3 to 5 s after its end: ${both.length} on both pages, ${diff.length} not the same on both, ${offs.length} not the server's of the end; without a volume ${both.filter((t) => a.V[tf].get(t) == null).length}`)
    for (const t of new Set([...diff, ...offs].slice(0, 20))) console.log(`   ${hm(t)}  first ${a.V[tf].get(t)}  second ${b.V[tf].get(t)}  server ${sv.get(t) ?? 'none'}`)
    for (const [i, r] of R.entries()) for (const c of r.cuts) { const m = etOf(Math.floor(c / 60000) * 60000); if (tf === 1) console.log(`   ${i ? 'second' : 'first'} page's connection ended ${iso(c)}: ${[m - 60, m, m + 60].map((t) => `${hm(t)} ${a.V[1].get(t)} / ${b.V[1].get(t)} / ${sv.get(t) ?? 'none'}`).join('   ')}   (first / second / server)`) }
  }
}

/** Two pages made up here, eight minutes long: the first one's connection is cut and the next stands 5.1 s later, the second one's is replaced while
 *  it still delivers. Each fault below must show in its own number, and only there. */
function selfCheck() {
  const T0 = Date.UTC(2026, 11, 30, 16, 0, 0), dir = mkdtempSync(join(tmpdir(), 'stay-read-')), vol = (m) => 1000 + 10 * m
  const page = (name, { cut, next, ends, twice, lost, frozen = 99 }) => {
    const out = [{ at: T0, opened: 'NVDA', page: name, entry: '' }], bar = (tf, i, v) => [etOf(T0 + i * tf * 60000), 10, 11, 9, 10 + (i % 3), v]
    const five = (i) => [0, 1, 2, 3, 4].reduce((v, m) => v + vol(i * 5 + m), 0)
    let sent = -1
    for (let t = 2000; t <= 480000; t += 2000) {
      const log = [], m = Math.floor(t / 60000)
      if (t === 2000) log.push([100, 1, 'new', 'NVDA:1,NVDA:5', '', 0], [200, 1, 'open'])
      for (const [at, id, what] of [[next - 100, 2, 'new'], [next, 2, 'open'], [cut, 1, 'close']]) if (at > t - 2000 && at <= t) log.push(what === 'new' ? [at, id, what, 'NVDA:1,NVDA:5', '', 0] : [at, id, what])
      for (let f = Math.max(sent + 1000, 1000); f <= t; f += 1000) {
        sent = f
        const id = f < cut ? 1 : f >= next ? 2 : 0
        if (id) for (const tf of [1, 5]) { const i = Math.floor(f / tf / 60000); log.push([f, id, 'bar', 'NVDA', String(tf), T0 + i * tf * 60000, 10 + (i % 3), 0, f - 150]) }
      }
      const seen = (tf, n) => { const i = Math.floor(t / tf / 60000); return Array.from({ length: n }, (_, k) => i - n + 1 + k).filter((x) => x >= 0).map((x) => bar(tf, x, tf === 5 ? five(x) : vol(x) * (x === twice ? 2 : 1) - (x === lost ? 7 : 0))) }
      const t1 = seen(1, 4), t5 = seen(5, 3)
      out.push({ at: T0 + t, wall: T0 + t, perf: t, c1: frozen <= m ? [etOf(T0 + frozen * 60000), 10 + (frozen % 3)] : [t1.at(-1)[0], t1.at(-1)[4]], c5: [t5.at(-1)[0], t5.at(-1)[4]], t1, t5, heap: 1, log, clog: [] })
    }
    const all = (tf, n, v) => Array.from({ length: n }, (_, i) => bar(tf, i, v(i)))
    const srv = (rows, tf) => rows.map((b, i) => [(T0 + i * tf * 60000) / 1000, ...b.slice(1)])
    const own = all(1, 9, (i) => vol(i)), fives = all(5, 2, five)
    out.push({ at: T0 + 481000, end: { 1: { chart: own.map((b, i) => (i === ends ? [...b.slice(0, 5), 1] : b)), server: srv(own, 1), st: 200 }, 5: { chart: fives, server: srv(fives, 5), st: 200 } } })
    const f = join(dir, `${name}.jsonl`)
    writeFileSync(f, out.map((r) => JSON.stringify(r)).join('\n'))
    return f
  }
  const A = { cut: 400000, next: 405100 }, B = { cut: 401000, next: 395000 }
  const says = (a, b) => {
    const was = console.log, lines = []
    console.log = (x) => lines.push(String(x))
    try { report([page('first', { ...A, ...a }), page('second', { ...B, ...b })]) } finally { console.log = was }
    const at = lines.findIndex((l) => l.includes('second.jsonl')), one = lines.slice(0, at), two = lines.slice(at), n = (ls, re) => (ls.map((l) => re.exec(l)).find(Boolean) || []).slice(1).join(' ')
    const behind = (ls) => ls.filter((l) => /^\d\d:\d\d:\d\d {2,}\d+\/\d+ /.test(l)).reduce((s, l) => s + Number(/ (\d+)\/\d+ +[\d.]+ +[\d.]+ +\d+$/.exec(l.trimEnd())?.[1] ?? NaN), 0)
    return { cut: n(one, /^ {2}#1 \S+ +([\d.]+ \| [^|]+?) \|/), renewed: n(two, /^ {2}#1 \S+ +([\d.]+ \| [^|]+?) \|/), volumes: n(two, /^\n1m, each .*?: (\d+) on both pages, (\d+) not the same on both, (\d+) not the server/),
      end: n(two, /^1m at the end: (\d+) candles .*?, (\d+) differ/), behind: `${behind(one)} ${behind(two)}` }
  }
  const good = { cut: '399.8 | 5.1', renewed: '400.8 | one was open', volumes: '7 0 0', end: '8 0', behind: '0 0' }
  const cases = [['as it should be', {}, {}, {}], ['a minute counted twice on the new page', {}, { twice: 6 }, { volumes: '7 1 1' }], ['a trade lost on both', { lost: 6 }, { lost: 6 }, { volumes: '7 0 1' }],
    ['the new one opens after the old one closed', {}, { next: 401900 }, { renewed: '400.8 | 0.9' }], ['a candle that differs at the end', {}, { ends: 3 }, { end: '8 1' }], ['a chart that stands still while the prices come', {}, { frozen: 6 }, { behind: '0 30' }]]
  let bad = 0
  for (const [what, a, b, want] of cases) {
    const got = says(a, b), w = { ...good, ...want }, off = Object.keys(w).filter((k) => got[k] !== w[k])
    if (off.length) { bad++; console.error(`self-check FAILED, ${what}: ${off.map((k) => `${k} "${got[k]}", not "${w[k]}"`).join('; ')}`) }
  }
  rmSync(dir, { recursive: true, force: true })
  if (bad) process.exit(1)
  console.log('stay_read: ok')
}

if (process.argv.includes('--self-check')) selfCheck()
else report(files)
