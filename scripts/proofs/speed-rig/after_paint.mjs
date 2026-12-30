// WHAT CHANGES AFTER THE PICTURE IS THERE? (2026-12-30, for the drawn-rows switch: a regular-hours chart's first answer reaches
// further back with it, so where the device's copy or the lake painted first, it may correct candles that are on screen.)
//
// The switch passes grade when a chart is painted, and whether its view jumps. They do not look at the candles. With
// --after-paint=1 (typed Enters) this holds, per press and per chart, the candles of the first frame with the new symbol against
// those the chart holds when the pass moves on, some seconds later:
//   changed   a closed candle in view that has another open, high, low or close now (`late`: the last closed one, still settling)
//   came      a candle in view that was not there; `went`: one that is not there any more
//   moved     candles the view's left edge moved by, beyond what new candles push out
//   short     candles the view had room for on its left at the first frame, and had none
//   off       changed candles outside the view (a member who scrolls back or zooms out finds them corrected)
// Reading every candle costs the page some ms right after each chart's first paint, so speed comes from passes without it.
//
// Of an A/B run (<dir>/A/..., <dir>/B/...) the last lines hold each side's sum, a timeframe a line.
//
//   node after_paint.mjs <dir or pass .json ...> [--rows]      node after_paint.mjs --self-check
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// in the page, right before the press: each chart's candles once, in the task after its first frame that draws another series
function arm() {
  const A = (window.__afterPaint = { on: true, c: {} })
  const h = (id) => (window.__uctChartDebug || {})[id]
  const name = (id) => { try { const d = h(id).drawnSeries(); return d ? d.sym + '|' + d.tf : null } catch { return null } }
  A.read = (id) => {
    const c = h(id)
    const lr = c.visibleRange()
    return { at: performance.now(), name: name(id), ni: c.newestIndex(), lr: lr ? [lr.from, lr.to] : null,
      rows: (c.renderedTail(1e6) || []).filter((b) => b.open != null).map((b) => [b.time, b.open, b.high, b.low, b.close]) }
  }
  const was = {}
  for (const id of ['flip-chart', 'flip-chart-2']) if (h(id)) was[id] = name(id)
  const q = []
  const ch = new MessageChannel()
  ch.port1.onmessage = () => { const id = q.shift(); try { A.c[id].first = A.read(id) } catch (e) { A.c[id].error = String(e).slice(0, 120) } }
  const tick = () => {
    if (!A.on) return
    for (const id of Object.keys(was)) if (!A.c[id] && name(id) && name(id) !== was[id]) { A.c[id] = {}; q.push(id); ch.port2.postMessage(0) }
    window.requestAnimationFrame(tick)
  }
  window.requestAnimationFrame(tick)
  return true
}
function take() {
  const A = window.__afterPaint
  if (!A) return null
  A.on = false
  for (const id of Object.keys(A.c)) { try { A.c[id].last = A.read(id) } catch (e) { A.c[id].error = String(e).slice(0, 120) } }
  return A.c
}
export const AFTER_ARM_JS = `(${arm.toString()})()`
export const AFTER_TAKE_JS = `(${take.toString()})()`

/** The rows in view of one read: [first, last] index, and how many the view has room for left of the oldest one. */
function inView(s) {
  const n = s.rows.length
  const at = (l) => n - 1 - (s.ni - l)
  const from = Math.ceil(at(s.lr[0]) - 1e-6)
  return { from: Math.max(0, from), to: Math.min(n - 1, Math.floor(at(s.lr[1]) + 1e-6)), room: Math.max(0, -from) }
}

/** One chart of one press: what its first frame's candles became. null: no first frame, no candle, or another series by now. */
export function readAfter(c) {
  const a = c && c.first, b = c && c.last
  if (!a || !b || a.name !== b.name || !a.rows.length || !b.rows.length || !a.lr || !b.lr) return null
  const v = inView(a), w = inView(b)
  const now = new Map(b.rows.map((r) => [r[0], r])), had = new Set(a.rows.map((r) => r[0]))
  const newest = a.rows[a.rows.length - 1][0], before = a.rows.length > 1 ? a.rows[a.rows.length - 2][0] : null
  const other = (r) => { const n = now.get(r[0]); return !!n && r.some((x, k) => Math.abs(x - n[k]) > 1e-9) }
  const seen = a.rows.slice(v.from, v.to + 1).filter((r) => r[0] < newest)
  const rest = a.rows.slice(0, v.from)
  const changed = seen.filter(other)
  const left = a.rows[v.from][0]
  const grown = b.rows.filter((r) => r[0] > newest).length
  // the candle now first in view: how many of today's rows lie between it and the one that was
  const was = b.rows.findIndex((r) => r[0] >= left)
  return {
    name: a.name, seen: seen.length, short: v.room, ms: Math.round(b.at - a.at), grown,
    changed: changed.filter((r) => r[0] !== before).length, late: changed.filter((r) => r[0] === before).length,
    went: seen.filter((r) => !now.has(r[0])).length, came: b.rows.filter((r) => r[0] > left && r[0] < newest && !had.has(r[0])).length,
    // (a view with room left of its oldest candle fills up as older ones land: that is `short`, not a move)
    moved: was < 0 || v.room > 0 ? 0 : Math.max(0, Math.abs(w.from - was) - grown),
    off: rest.filter(other).length + rest.filter((r) => !now.has(r[0])).length,
    examples: changed.slice(0, 3).map((r) => [r, now.get(r[0])]),
  }
}

const FIELDS = ['short', 'changed', 'late', 'came', 'went', 'moved', 'off']
/** Every press of one pass file: [{ sym, chart, ...readAfter }]. */
export function pressesOf(out) {
  return (out.flips || []).flatMap((f) => Object.entries(f.after || {}).filter(([, r]) => r).map(([chart, r]) => ({ sym: f.sym, chart, ...r })))
}
export function summary(rows) {
  const n = (k) => { const x = rows.filter((r) => r[k] > 0); return x.length ? `${k} on ${x.length} (${x.reduce((s, r) => s + r[k], 0)} candles)` : `${k} 0` }
  return `${rows.length} charts, ${rows.reduce((s, r) => s + r.seen, 0)} candles in view | ${FIELDS.map(n).join(' | ')}`
}

/** The sums of an A/B run: { 'A 5m': rows, ... } from [['A/name@1.json', rows], ...]; {} without two sides. */
export function bySide(passes) {
  const sums = {}
  for (const [f, rows] of passes) {
    const side = /(?:^|\/)([AB])\//.exec(f)?.[1]
    if (side) for (const r of rows) (sums[`${side} ${r.name.split('|')[1]}m`] ||= []).push(r)
  }
  return new Set(Object.keys(sums).map((k) => k[0])).size === 2 ? sums : {}
}

function files(p) {
  if (!statSync(p).isDirectory()) return [p]
  return readdirSync(p).flatMap((f) => files(join(p, f))).filter((f) => f.endsWith('.json') && !/\.(jump|trace)\.json$/.test(f))
}

function selfCheck() {
  const ok = (x, what) => { if (!x) { console.error(`self-check FAILED: ${what}`); process.exit(1) } }
  const row = (t, c = 10) => [t, 10, 11, 9, c]
  const s = (rows, lr, at = 0, name = 'A|5') => ({ at, name, rows, ni: rows.length - 1, lr })
  const ten = Array.from({ length: 10 }, (_, i) => row(i + 1))
  const same = readAfter({ first: s(ten, [4, 12]), last: s(ten, [4, 12], 3000) })
  ok(same.seen === 5 && FIELDS.every((k) => same[k] === 0) && same.ms === 3000, `nothing changed: ${JSON.stringify(same)}`)
  // older rows land on the left (every index moves on), a new candle on the right pushes the view by one
  const older = [row(-1), row(0), ...ten, row(11)]
  const grew = readAfter({ first: s(ten, [4, 12]), last: { ...s(older, [7, 15]), ni: 12 } })
  ok(FIELDS.every((k) => grew[k] === 0) && grew.grown === 1, `older rows and a new candle: ${JSON.stringify(grew)}`)
  const fix = ten.map((r) => (r[0] === 7 ? row(7, 10.5) : r[0] === 2 ? row(2, 10.5) : r[0] === 9 ? row(9, 10.5) : r[0] === 10 ? row(10, 10.5) : r))
  const got = readAfter({ first: s(ten, [4, 12]), last: s(fix, [4, 12]) })
  ok(got.changed === 1 && got.off === 1 && got.late === 1 && got.examples[0][0][0] === 7, `one in view, one off it, the last closed one, the running one: ${JSON.stringify(got)}`)
  const gap = readAfter({ first: s(ten.filter((r) => r[0] !== 8), [3, 11]), last: s(ten.filter((r) => r[0] !== 6), [3, 11]) })
  ok(gap.came === 1 && gap.went === 1, `one came, one went: ${JSON.stringify(gap)}`)
  ok(readAfter({ first: s(ten, [4, 12]), last: s(ten, [1, 12]) }).moved === 3, 'the view moved by three')
  const short = readAfter({ first: s(ten, [-5, 12]), last: s(older, [-3, 14]) })
  ok(short.short === 5 && short.moved === 0, `room for five more: ${JSON.stringify(short)}`)
  ok(readAfter({ first: s(ten, [4, 12]), last: s(ten, [4, 12], 0, 'B|5') }) === null && readAfter({}) === null, 'another series, or no first frame')
  // the page's half: two charts, one of which draws the new symbol two frames later; the reads are each chart's first new frame
  const w = { frames: [], __uctChartDebug: {}, requestAnimationFrame(f) { this.frames.push(f) } }
  const chart = (sym) => ({ sym, rows: ten, drawnSeries() { return { sym: this.sym, tf: '5' } }, visibleRange: () => ({ from: 4, to: 12 }), newestIndex: () => 9, renderedTail() { return this.rows.map(([time, open, high, low, close]) => ({ time, open, high, low, close })) } })
  w.__uctChartDebug = { 'flip-chart': chart('OLD'), 'flip-chart-2': chart('OLD') }
  const posted = []
  globalThis.window = w
  const real = globalThis.MessageChannel
  globalThis.MessageChannel = class { constructor() { this.port1 = {}; this.port2 = { postMessage: () => posted.push(this.port1) } } }
  const frame = () => { for (const f of w.frames.splice(0)) f(); for (const p of posted.splice(0)) p.onmessage() }
  ;(0, eval)(AFTER_ARM_JS)
  frame()
  ok(!Object.keys(w.__afterPaint.c).length, 'nothing is read while the old symbol stands')
  w.__uctChartDebug['flip-chart'].sym = 'NEW'; frame()
  w.__uctChartDebug['flip-chart'].rows = fix; frame()
  w.__uctChartDebug['flip-chart-2'].sym = 'NEW'; frame()
  const raw = (0, eval)(AFTER_TAKE_JS)
  globalThis.MessageChannel = real
  const one = readAfter(raw['flip-chart']), two = readAfter(raw['flip-chart-2'])
  ok(one && one.changed === 1 && two && FIELDS.every((k) => two[k] === 0), `the page's half: ${JSON.stringify([one, two])}`)
  frame(); ok(w.frames.length === 0, 'it stops when it is read')
  ok(/changed on 1 \(1 candles\)/.test(summary([one, two])), summary([one, two]))
  const ab = bySide([['A/p@1.json', [one]], ['A/p@2.json', [two]], ['B/p@1.json', [two]]])
  ok(Object.keys(ab).join() === 'A 5m,B 5m' && ab['A 5m'].length === 2 && ab['B 5m'].length === 1, JSON.stringify(Object.keys(ab)))
  ok(!Object.keys(bySide([['A/p@1.json', [one]]])).length && !Object.keys(bySide([['p.json', [one]]])).length, 'one side is no comparison')
  console.log('self-check OK')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  if (args.includes('--self-check')) selfCheck()
  else {
    const byPass = new Map()
    for (const f of args.filter((a) => !a.startsWith('--')).flatMap(files)) {
      let out
      try { out = JSON.parse(readFileSync(f, 'utf8')) } catch { continue }
      const rows = pressesOf(out)
      if (rows.length) byPass.set(f.replace(/\\/g, '/').split('/').slice(-2).join('/'), rows)
    }
    if (!byPass.size) { console.error('no pass with --after-paint=1 here'); process.exit(1) }
    for (const [f, rows] of [...byPass].sort()) {
      console.log(`${f}\n  ${summary(rows)}`)
      if (args.includes('--rows')) for (const r of rows) if (FIELDS.some((k) => r[k] > 0)) console.log(`    ${r.name.padEnd(9)} ${FIELDS.filter((k) => r[k] > 0).map((k) => `${k} ${r[k]}`).join(', ')}${r.examples.length ? '  e.g. ' + r.examples.map(([a, b]) => `${new Date(a[0] * 1000).toISOString().slice(5, 16)} ${a.slice(1).join('/')} -> ${b.slice(1).join('/')}`).join('; ') : ''}`)
    }
    for (const [side, rows] of Object.entries(bySide([...byPass])).sort()) console.log(`${side}: ${summary(rows)}`)
  }
}
