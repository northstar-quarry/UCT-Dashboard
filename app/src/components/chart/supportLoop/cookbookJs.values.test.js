// ⭐⭐ (2026-12-07) THE COOKBOOK'S JAVASCRIPT SNIPPETS ARE VALUE-CHECKED, IN THE SCRIPT LANE'S OWN RUNTIME.
//
// `api/data/cookbook_blocks.json` hands the JS lane a snippet per block. Its formula form is value-checked by the call
// expansions (`tests/test_call_expansions_parity.py`) and its Pine form by `assistantRecipes.values.test.js`; this file
// holds the JS form to the same hand references (written again here in JavaScript, from the same definitions): each
// snippet is run VERBATIM inside a `compute(bar)` through `jsLane/jsSandbox.js` (the sandbox the JS lane runs member
// scripts in) on fixed bars, and every output is compared bar by bar to a plain loop over the same bars.
//   * HARNESS gives a block only what its snippet says it needs from the script around it (`a`/`b`, `anchorHit`,
//     `event`, `conds`) and the names it returns. Nothing in a snippet is rewritten except where a value is declared
//     inside a block (volume_profile_slice's `poc`), which is lifted out by one marked line.
//   * ⛔ EVERY BLOCK HAS A HARNESS: a block added to the JSON without one is red here, never skipped.
//   * ⛔ EVERY CHECK FIRES: each reference has a non-trivial number of non-null (or true) values, so a run of nulls
//     cannot pass as "equal".
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { loadSandbox, runScript } from '../engine/jsLane/jsSandbox.js'
import { computeFor, columnErrors } from '../engine/nativeRegistry'
import { resetScriptColumns, warmScriptLane } from '../engine/scriptColumns'
import { readTree, readDefinition } from '../engine/jsLane/scriptReads.js'
import { parseFormula } from '../engine/ast/parse'
import { recipeBars } from './assistantRecipes'
import { AFTER, BARS as HOLIDAY_BARS, daysOf } from '../../../testing/createIndicator/cookbookHolidays.testkit.js'
import '../engine/jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BOOK = JSON.parse(fs.readFileSync(path.join(ROOT, 'api/data/cookbook_blocks.json'), 'utf8'))
const FX = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/ast/p5_cross_context_parity.json'), 'utf8'))
const BLOCK = Object.fromEntries(BOOK.blocks.map((b) => [b.id, b]))
const DAILY = recipeBars('daily')
const INTRADAY = recipeBars('intraday')

let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const num = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : (Number.isFinite(v) ? v : null))
const colOf = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))

/** the snippet inside a compute(bar), with the harness's lines before it and its return after */
function sourceOf(id, h) {
  let js = BLOCK[id].js
  if (h.lift) js = h.lift(js)
  const inputs = Object.fromEntries(Object.entries(h.inputs || {}).map(([k, v]) => [k, { default: v }]))
  const outs = Object.fromEntries(h.returns.map((k) => [k, {}]))
  const ret = h.returns.map((k) => `${k}: __n(${h.expr?.[k] ?? k})`).join(', ')
  return `indicator({ inputs: ${JSON.stringify(inputs)}, outputs: ${JSON.stringify(outs)}${h.decl || ''}, compute(bar) {
var __n = function (v) { return typeof v === 'boolean' ? (v ? 1 : 0) : v }
${h.before || ''}
${js}
return { ${ret} } } })`
}

const run = (id, h, bars) => {
  const r = runScript(Q, sourceOf(id, h), { bars })
  return Object.fromEntries(h.returns.map((k) => [k, colOf(r.columns[k])]))
}

/** equal bar by bar, and the reference is not all nulls / all zeros */
function same(got, ref, label, { minHits = 3 } = {}) {
  expect(got, label).toHaveLength(ref.length)
  const hits = ref.filter((v) => v !== null && v !== 0).length
  expect(hits, `${label}: the reference has too few values to prove anything`).toBeGreaterThanOrEqual(minHits)
  ref.forEach((x, i) => {
    if (x === null) expect(got[i], `${label} @${i}`).toBe(null)
    else expect(got[i], `${label} @${i}`).toBeCloseTo(x, 9)
  })
}

// ---- hand references (plain loops over the bars) ----
const H = (bars) => ({ o: bars.map((b) => b.o), h: bars.map((b) => b.h), l: bars.map((b) => b.l), c: bars.map((b) => b.c), v: bars.map((b) => b.v) })
/** recursive average seeded by the first full sma (Pine's ta.ema / ta.rma) */
function recursive(xs, len, alpha) {
  const out = new Array(xs.length).fill(null)
  let prev = null
  for (let i = 0; i < xs.length; i++) {
    if (prev === null) {
      if (i - len + 1 < 0) continue
      const w = xs.slice(i - len + 1, i + 1)
      if (w.some((x) => x === null)) continue
      prev = w.reduce((s, x) => s + x, 0) / len
    } else prev = xs[i] === null ? null : alpha * xs[i] + (1 - alpha) * prev
    out[i] = prev
  }
  return out
}
const ema = (xs, n) => recursive(xs, n, 2 / (n + 1))
const rma = (xs, n) => recursive(xs, n, 1 / n)
function rsi(c, n) {
  const up = c.map((x, i) => (i === 0 ? null : Math.max(x - c[i - 1], 0)))
  const dn = c.map((x, i) => (i === 0 ? null : Math.max(c[i - 1] - x, 0)))
  const u = rma(up, n), d = rma(dn, n)
  return u.map((x, i) => (x === null || d[i] === null ? null : d[i] === 0 ? (x === 0 ? 50 : 100) : 100 - 100 / (1 + x / d[i])))
}
function atr(s, n) {
  const tr = s.h.map((h, i) => (i === 0 ? h - s.l[i] : Math.max(h - s.l[i], Math.abs(h - s.c[i - 1]), Math.abs(s.l[i] - s.c[i - 1]))))
  return rma(tr, n)
}
const win = (xs, i, n) => (i - n + 1 < 0 ? null : xs.slice(i - n + 1, i + 1))
const highest = (xs, i, n) => { const w = win(xs, i, n); return w && !w.some((x) => x === null) ? Math.max(...w) : null }
const lowest = (xs, i, n) => { const w = win(xs, i, n); return w && !w.some((x) => x === null) ? Math.min(...w) : null }
/** the confirmed pivot (low when `low`, else high) of bar i-R, null if none */
function pivotAt(xs, i, L, R, low) {
  if (i - R < 0) return null
  const c = xs[i - R]
  if (c === null) return null
  for (let k = 0; k <= L + R; k++) {
    if (k === R) continue
    const v = i - k >= 0 ? xs[i - k] : null
    if (v === null) return null
    if (low ? (v < c || (k < R && v === c)) : (v > c || (k < R && v === c))) return null
  }
  return c
}
const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
function nySession(sec) {
  const p = Object.fromEntries(NY.formatToParts(new Date(sec * 1000)).map((x) => [x.type, x.value]))
  return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) }
}

/** (2026-12-09, plan D3) a block's FORMULA form, parsed by the door's own parser and run by the formula lane: column v */
let formulaRev = 0
function formulaOf(src, bars, secondary = new Map()) {
  const r = parseFormula(src)
  expect(r.ok, `${src}: ${r.error}`).toBe(true)
  const id = `u_cookbook_f${++formulaRev}`
  const ctx = { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null, secondary }
  const cols = computeFor({ ...readDefinition({ id }, 'X', '', 'close'), id, compute: { kind: 'ast', fn: `f:${id}`, rev: 1, ast: r.ast } }, bars, {}, ctx)
  expect(columnErrors(cols)).toEqual({})
  return colOf(cols.v)
}
const sma = (xs, i, n) => { const w = win(xs, i, n); return w && !w.some((x) => x === null) ? w.reduce((a, x) => a + x, 0) / n : null }
/** hand bars from [high, low] pairs (open = close = the middle), one weekday apart */
const handBars = (hl) => hl.map(([h, l], i) => { const d = new Date(Date.UTC(2024, 0, 1 + i + 2 * Math.floor(i / 5))); return { t: d.toISOString().slice(0, 10), o: (h + l) / 2, h, l, c: (h + l) / 2, v: 1 } })

// ---- the harness: per block, what the script around the snippet supplies, and its reference ----
const HARNESS = {
  divergence: {
    inputs: { oscLength: 14, left: 5, right: 5, kind: 'regular', on: 'wicks' },
    before: "bar.set('osc', bar.ta.rsi('close', bar.input.oscLength))",
    returns: ['bull'],
    check() {
      for (const kind of ['regular', 'hidden']) {
        const h = { ...this, inputs: { ...this.inputs, kind } }
        const got = run('divergence', h, DAILY).bull
        const s = H(DAILY), osc = rsi(s.c, 14)
        const ref = []; let pl, ol
        for (let i = 0; i < DAILY.length; i++) {
          const p = pivotAt(s.l, i, 5, 5, true), o = pivotAt(osc, i, 5, 5, true)
          let bull = false
          if (p !== null && o !== null) { if (pl !== undefined) bull = kind === 'regular' ? (p < pl && o > ol) : (p > pl && o < ol); pl = p; ol = o }
          ref.push(num(bull))
        }
        same(got, ref, `divergence ${kind}`)
      }
    },
  },
  session_range: {
    inputs: { minutes: 30 },
    returns: ['orHigh', 'orLow'],
    check() {
      const got = run('session_range', this, INTRADAY), s = H(INTRADAY)
      const rh = [], rl = []; let hi = null, lo = null, prevDay = null
      INTRADAY.forEach((b, i) => {
        const { day, minute } = nySession(b.t)
        if (day !== prevDay) { hi = null; lo = null }
        prevDay = day
        if (minute >= 570 && minute < 960 && minute < 570 + 30) { hi = Math.max(hi ?? s.h[i], s.h[i]); lo = Math.min(lo ?? s.l[i], s.l[i]) }
        rh.push(hi); rl.push(lo)
      })
      same(got.orHigh, rh, 'opening range high', { minHits: 1000 })
      same(got.orLow, rl, 'opening range low', { minHits: 1000 })
      // ⛔ it resets: the first bar of each session is its own range
      expect(new Set(rh).size).toBeGreaterThan(30)
    },
  },
  anchored_vwap: {
    before: 'var anchorHit = bar.index === 300 || bar.index === 1200',
    returns: ['avwap'],
    check() {
      const got = run('anchored_vwap', this, DAILY).avwap
      const ref = []; let pv, v
      DAILY.forEach((b, i) => {
        if (i === 300 || i === 1200) { pv = 0; v = 0 }
        if (v !== undefined) { pv += (b.h + b.l + b.c) / 3 * b.v; v += b.v }
        ref.push(v ? pv / v : null)
      })
      same(got, ref, 'anchored vwap', { minHits: 1500 })
    },
  },
  pivots_swings: {
    inputs: { left: 5, right: 5 },
    returns: ['ph'],
    check() {
      const got = run('pivots_swings', this, DAILY).ph, s = H(DAILY)
      same(got, DAILY.map((_, i) => pivotAt(s.h, i, 5, 5, false)), 'pivot high', { minHits: 50 })
    },
  },
  atr_bands_stops: {
    inputs: { length: 22, multiplier: 3 },
    returns: ['longStop', 'shortStop'],
    check() {
      const got = run('atr_bands_stops', this, DAILY), s = H(DAILY), a = atr(s, 22)
      const lng = [], sht = []
      DAILY.forEach((_, i) => {
        const hh = highest(s.h, i, 22), ll = lowest(s.l, i, 22)
        lng.push(a[i] === null || hh === null ? null : hh - 3 * a[i]); sht.push(a[i] === null || ll === null ? null : ll + 3 * a[i])
      })
      same(got.longStop, lng, 'chandelier long', { minHits: 1900 })
      same(got.shortStop, sht, 'chandelier short', { minHits: 1900 })
    },
  },
  relative_strength: {
    decl: ", symbols: ['SPY']",
    returns: ['rsLine'],
    check() {
      const id = 'u_cookbook_rs'
      const d = { id, name: 'js', version: 1, compute: { kind: 'script', fn: `script:${id}`, rev: 1, source: sourceOf('relative_strength', this), symbols: ['SPY'] },
        outputs: [{ key: 'rsLine', type: 'line' }] }
      const ctx = { tf: FX.tf, symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null,
        secondary: new Map([['SPY', { status: 'available', bars: FX.symbols.SPY }]]) }
      const cols = computeFor(d, FX.bars, {}, ctx)
      expect(columnErrors(cols)).toEqual({})
      const spy = new Map(FX.symbols.SPY.map((b) => [b.t, b.c]))
      same(colOf(cols.rsLine), FX.bars.map((b) => (spy.has(b.t) ? b.c / spy.get(b.t) : null)), 'close / SPY', { minHits: 20 })
    },
  },
  volume_profile_slice: {
    inputs: { bars: 120, rows: 24 },
    before: 'var __poc = null',
    // ⛔ the ONE rewrite: `poc` is declared inside the snippet's `if (bar.isLast)` block, so it is lifted out by name
    lift: (js) => js.replace(/rows }\s*$/, 'rows; __poc = poc }'),
    returns: ['poc'],
    expr: { poc: '__poc' },
    check() {
      const src = sourceOf('volume_profile_slice', this)
      expect(src, 'the lift found the snippet\'s last line').toContain('__poc = poc }')
      const got = run('volume_profile_slice', this, DAILY).poc, s = H(DAILY), n = 120, rows = 24, last = DAILY.length - 1
      const hi = highest(s.h, last, n), lo = lowest(s.l, last, n), bins = new Array(rows).fill(0)
      for (let k = 0; k < n; k++) { const j = last - k; const p = (s.h[j] + s.l[j] + s.c[j]) / 3; bins[Math.min(rows - 1, Math.floor((p - lo) / (hi - lo) * rows))] += s.v[j] }
      const ref = DAILY.map(() => null); ref[last] = lo + (bins.indexOf(Math.max(...bins)) + 0.5) * (hi - lo) / rows
      same(got, ref, 'point of control', { minHits: 1 })
    },
  },
  mtf_read: {
    decl: ", timeframes: ['W']",
    returns: ['wClose'],
    check() {
      const id = 'u_cookbook_w'
      const d = { id, name: 'js', version: 1, compute: { kind: 'script', fn: `script:${id}`, rev: 1, source: sourceOf('mtf_read', this), timeframes: ['W'] },
        outputs: [{ key: 'wClose', type: 'line' }] }
      const ctx = { tf: FX.tf, symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null, secondary: new Map() }
      const cols = computeFor(d, FX.bars, {}, ctx)
      expect(columnErrors(cols)).toEqual({})
      // hand reference: the close of the last bar of the newest week BEFORE this bar's week (the forming week is never read)
      const weekOf = (t) => { const d0 = new Date(Date.UTC(Math.floor(t / 10000), Math.floor(t / 100) % 100 - 1, t % 100)); return d0.getTime() - ((d0.getUTCDay() + 6) % 7) * 86400000 }
      const ref = FX.bars.map((b) => { let v = null; for (const x of FX.bars) if (weekOf(x.t) < weekOf(b.t)) v = x.c; return v })
      same(colOf(cols.wClose), ref, 'last closed week', { minHits: 20 })
      // and it is the formula lane's tf(close, 'W')
      const f = computeFor({ ...readDefinition({ id: 'u_fw' }, 'X', '', 'close'), id: 'u_fw', compute: { kind: 'ast', fn: 'f:u_fw', rev: 1, ast: readTree('', 'W', 'close') } }, FX.bars, {}, ctx)
      same(colOf(cols.wClose), colOf(f.v), 'formula tf(close, W)', { minHits: 20 })
    },
  },
  state_machine: {
    inputs: { timeout: 5 },
    before: `var pc = bar.past('close'), pv = bar.past('volume')
var c1 = bar.close > bar.open, c2 = pc !== null && bar.close > pc, c3 = pv !== null && bar.volume > pv
var failed = pc !== null && bar.close < pc * 0.98`,
    returns: ['fired'],
    check() {
      const got = run('state_machine', this, DAILY).fired
      const ref = []; let stage = 0, since = 0
      DAILY.forEach((b, i) => {
        const pc = i ? DAILY[i - 1].c : null, pv = i ? DAILY[i - 1].v : null
        const conds = [b.c > b.o, pc !== null && b.c > pc, pv !== null && b.v > pv], failed = pc !== null && b.c < pc * 0.98
        since += 1
        if (stage > 0 && (failed || since > 5)) stage = 0
        if (stage < 3 && conds[stage]) { stage += 1; since = 0 }
        const fired = stage === 3; if (fired) stage = 0
        ref.push(num(fired))
      })
      same(got, ref, 'three-stage machine', { minHits: 20 })
    },
  },
  last_n_events: {
    inputs: { count: 3 },
    before: "var __ph = bar.past('high'), event = __ph !== null && bar.close > __ph",
    // `show` alone cannot see the trim (this bar's event was just pushed): the kept list is read too
    returns: ['show', 'kept', 'oldest'],
    expr: { kept: 'bar.state.ev.length', oldest: 'bar.state.ev.length ? bar.state.ev[0] : null' },
    check() {
      const got = run('last_n_events', this, DAILY)
      const ref = [], kept = [], oldest = []; const ev = []
      DAILY.forEach((b, i) => {
        const e = i > 0 && b.c > DAILY[i - 1].h
        if (e) { ev.push(i); if (ev.length > 3) ev.shift() }
        ref.push(num(ev.includes(i))); kept.push(ev.length); oldest.push(ev.length ? ev[0] : null)
      })
      same(got.show, ref, 'last n events', { minHits: 20 })
      same(got.kept, kept, 'events kept', { minHits: 1900 })
      expect(Math.max(...got.kept), 'never more than count kept').toBe(3)
      same(got.oldest, oldest, 'oldest kept event', { minHits: 1900 })
    },
  },
  gap_detection: {
    returns: ['gapPct', 'gapUp', 'gapDown'],
    check() {
      const got = run('gap_detection', this, DAILY)
      const pct = [], up = [], dn = []
      DAILY.forEach((b, i) => {
        const p = i ? DAILY[i - 1] : null
        pct.push(p ? 100 * (b.o - p.c) / p.c : null); up.push(num(!!p && b.l > p.h)); dn.push(num(!!p && b.h < p.l))
      })
      same(got.gapPct, pct, 'gap %', { minHits: 1900 })
      same(got.gapUp, up, 'gap up', { minHits: 5 })
      same(got.gapDown, dn, 'gap down', { minHits: 5 })
      // ⛔ a touch is not a gap: random bars never touch exactly, so the edge is held on bars made for it
      const edge = [{ t: '2024-01-02', o: 10, h: 11, l: 9, c: 10, v: 1 }, { t: '2024-01-03', o: 11.5, h: 12, l: 11, c: 11.5, v: 1 },
        { t: '2024-01-04', o: 11, h: 12, l: 11, c: 11.5, v: 1 }, { t: '2024-01-05', o: 10.5, h: 11, l: 10, c: 10.5, v: 1 }]
      const e = run('gap_detection', this, edge)
      expect(e.gapUp, 'low == prior high is no gap up').toEqual([0, 0, 0, 0])
      expect(e.gapDown, 'high == prior low is no gap down').toEqual([0, 0, 0, 0])
      const strict = run('gap_detection', this, [edge[0], { ...edge[1], l: 11.01 }, { ...edge[2], h: 10.99 }])
      expect(strict.gapUp).toEqual([0, 1, 0])
      expect(strict.gapDown).toEqual([0, 0, 1])
    },
  },
  cross_confirmed: {
    inputs: { bars: 3 },
    before: "var a = bar.close, b = bar.ta.ema('close', 21)",
    returns: ['confirmed'],
    check() {
      const got = run('cross_confirmed', this, DAILY).confirmed, s = H(DAILY), e = ema(s.c, 21), k = 3
      const d = s.c.map((c, i) => (e[i] === null ? null : c - e[i]))
      const ref = DAILY.map((_, i) => {
        const low = lowest(d, i, k), d0 = i - (k - 1) >= 0 ? d[i - (k - 1)] : null, d1 = i - k >= 0 ? d[i - k] : null
        return num(low !== null && low > 0 && d0 !== null && d1 !== null && d1 <= 0)
      })
      same(got, ref, 'confirmed cross over', { minHits: 10 })
    },
  },

  // ---- (2026-12-09, plan D3) the cookbook grows: eight blocks, each against its own hand reference ----
  trend_template: {
    inputs: { risingBars: 21, yearBars: 252, nearHighPct: 25, aboveLowPct: 30 },
    returns: ['passed', 'allPass'],
    check() {
      const got = run('trend_template', this, DAILY), s = H(DAILY)
      const passed = [], all = []
      DAILY.forEach((_, i) => {
        const c = s.c[i], a50 = sma(s.c, i, 50), a150 = sma(s.c, i, 150), a200 = sma(s.c, i, 200), a200p = i >= 21 ? sma(s.c, i - 21, 200) : null
        const hi = highest(s.h, i, 252), lo = lowest(s.l, i, 252)
        if ([a50, a150, a200, a200p, hi, lo].some((x) => x === null)) { passed.push(null); all.push(0); return }
        let n = 0
        if (c > a150 && c > a200) n++
        if (a150 > a200) n++
        if (a200 > a200p) n++
        if (a50 > a150 && a50 > a200) n++
        if (c > a50) n++
        if (c >= lo * 1.3) n++
        if (c >= hi * 0.75) n++
        passed.push(n); all.push(num(n === 7))
      })
      same(got.passed, passed, 'trend template rules passing', { minHits: 1500 })
      same(got.allPass, all, 'trend template all pass', { minHits: 20 })
      expect(new Set(passed.filter((x) => x !== null)).size, 'the count is not stuck').toBeGreaterThanOrEqual(5)
      // the formula form is the all-pass flag, in the formula lane
      same(formulaOf(BLOCK.trend_template.formula, DAILY).map((x) => x ?? 0), all, 'formula all pass', { minHits: 20 })
    },
  },
  rs_line_new_high: {
    decl: ", symbols: ['SPY']",
    inputs: { length: 252 },
    returns: ['rsNewHigh', 'rsLeads'],
    check() {
      const bars = DAILY.map((b) => ({ ...b, t: Number(b.t.replace(/-/g, '')) }))
      const spy = bars.map((b, i) => { const c = 120 + 15 * Math.sin(i / 20) - i * 0.03; return { t: b.t, o: c, h: c, l: c, c, v: 1 } })
      const secondary = new Map([['SPY', { status: 'available', bars: spy }]])
      const id = 'u_cookbook_rsnh'
      const d = { id, name: 'js', version: 1, compute: { kind: 'script', fn: `script:${id}`, rev: 1, source: sourceOf('rs_line_new_high', this), symbols: ['SPY'] },
        outputs: [{ key: 'rsNewHigh', type: 'line' }, { key: 'rsLeads', type: 'line' }] }
      const ctx = { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null, secondary }
      const cols = computeFor(d, bars, {}, ctx)
      expect(columnErrors(cols)).toEqual({})
      const c = bars.map((b) => b.c), rs = bars.map((b, i) => b.c / spy[i].c)
      const nh = [], leads = []
      bars.forEach((_, i) => {
        const rh = highest(rs, i, 252), ch = highest(c, i, 252)
        const n = rh !== null && rs[i] >= rh
        nh.push(num(n)); leads.push(num(n && ch !== null && c[i] < ch))
      })
      same(colOf(cols.rsNewHigh), nh, 'RS line new high', { minHits: 20 })
      same(colOf(cols.rsLeads), leads, 'RS new high before price', { minHits: 3 })
      expect(leads.filter(Boolean).length, 'RS leading is a subset, not every RS high').toBeLessThan(nh.filter(Boolean).length)
      // the formula form (its first sentence) in the formula lane
      const f = formulaOf(BLOCK.rs_line_new_high.formula.split(';')[0], bars, secondary)
      same(f.map((x) => x ?? 0), nh, 'formula RS new high', { minHits: 20 })
    },
  },
  contraction_pullbacks: {
    inputs: { swing: 5 },
    returns: ['pivot', 'depth', 'contractions'],
    check() {
      const got = run('contraction_pullbacks', this, DAILY), s = H(DAILY), R = 5
      const piv = [], dep = [], cnt = []
      let hi = null, depth = null, count = 0, open = false
      DAILY.forEach((_, i) => {
        const ph = pivotAt(s.h, i, R, R, false), pl = pivotAt(s.l, i, R, R, true)
        if (ph !== null) { hi = ph; open = true }
        if (pl !== null && open) { const d = 100 * (hi - pl) / hi; count = depth !== null && d < depth ? count + 1 : 1; depth = d; open = false }
        piv.push(hi); dep.push(depth); cnt.push(count)
      })
      same(got.pivot, piv, 'vcp pivot', { minHits: 1900 })
      same(got.depth, dep, 'vcp pullback depth', { minHits: 1900 })
      same(got.contractions, cnt, 'vcp contractions', { minHits: 1900 })
      expect(Math.max(...cnt), 'a run of contractions happens').toBeGreaterThanOrEqual(3)
      // hand-checked: pullbacks of 20%, 10%, 5% (three contractions, pivot 9.4), then a 27% one resets the count to 1
      const hand = handBars([[9, 8.5], [10, 9.5], [9, 8], [9.5, 8.6], [9, 8.55], [9.4, 9], [9.1, 8.93], [9.2, 9.1], [9.6, 9.3], [9, 7], [9.2, 8]])
      const e = run('contraction_pullbacks', { ...this, inputs: { swing: 1 } }, hand)
      expect(e.contractions[7]).toBe(3)
      expect(e.pivot[7]).toBe(9.4)
      expect(e.depth[7]).toBeCloseTo(100 * (9.4 - 8.93) / 9.4, 9)
      expect(e.depth[4]).toBeCloseTo(20, 9)                 // the first pullback, 10 -> 8, confirmed a bar late
      expect(e.contractions[10]).toBe(1)
      expect(e.pivot[10]).toBe(9.6)
      expect(e.depth[10]).toBeCloseTo(100 * 2.6 / 9.6, 9)
    },
  },
  fair_value_gap: {
    inputs: { maxZones: 1000 },
    returns: ['bullOpen', 'bearOpen', 'lastTop', 'lastFill'],
    expr: { lastTop: 'lastBull ? lastBull.top : null', lastFill: 'lastBull ? lastBull.fill : null' },
    check() {
      const got = run('fair_value_gap', this, DAILY), s = H(DAILY)
      // every zone ever made, with the deepest share of it a LATER bar traded into
      const zones = []
      const bo = [], be = [], top = [], fill = []
      DAILY.forEach((_, i) => {
        for (const z of zones) {
          const into = z.bull ? (z.top - s.l[i]) / (z.top - z.bottom) : (s.h[i] - z.bottom) / (z.top - z.bottom)
          z.fill = Math.max(z.fill, Math.min(1, into))
        }
        if (i >= 2 && s.l[i] > s.h[i - 2]) zones.push({ bull: true, top: s.l[i], bottom: s.h[i - 2], fill: 0 })
        if (i >= 2 && s.h[i] < s.l[i - 2]) zones.push({ bull: false, top: s.l[i - 2], bottom: s.h[i], fill: 0 })
        const openBull = zones.filter((z) => z.bull && z.fill < 1), openBear = zones.filter((z) => !z.bull && z.fill < 1)
        const last = openBull.length ? openBull[openBull.length - 1] : null
        bo.push(openBull.length); be.push(openBear.length); top.push(last ? last.top : null); fill.push(last ? last.fill : null)
      })
      same(got.bullOpen, bo, 'open bullish gaps', { minHits: 1000 })
      same(got.bearOpen, be, 'open bearish gaps', { minHits: 1000 })
      same(got.lastTop, top, 'newest open bullish gap top', { minHits: 1000 })
      same(got.lastFill, fill, 'newest open bullish gap fill', { minHits: 50 })
      // hand-checked: a gap [10, 11] made on bar 2 (never its own fill), half filled on bar 3, filled (gone) on bar 5
      const hand = handBars([[10, 9], [12, 10.5], [13, 11], [12.5, 10.5], [12, 10.8], [11.5, 9.9]])
      const e = run('fair_value_gap', this, hand)
      expect(e.bullOpen).toEqual([0, 0, 1, 1, 1, 0])
      expect(e.lastTop).toEqual([null, null, 11, 11, 11, null])
      expect(e.lastFill).toEqual([null, null, 0, 0.5, 0.5, null])
      // maxZones keeps the newest: two open gaps, one kept
      const two = handBars([[10, 9], [12, 10.5], [13, 11], [15, 13.5]])
      expect(run('fair_value_gap', this, two).bullOpen).toEqual([0, 0, 1, 2])
      const one = run('fair_value_gap', { ...this, inputs: { maxZones: 1 } }, two)
      expect(one.bullOpen).toEqual([0, 0, 1, 1])
      expect(one.lastTop[3]).toBe(13.5)
    },
  },
  market_state_ftd: {
    inputs: { ftdDay: 4, ftdPct: 1.5, distPct: 0.2, distWindow: 25, distMax: 5 },
    returns: ['marketState', 'ftd', 'distCount'],
    check() {
      const got = run('market_state_ftd', this, DAILY), s = H(DAILY)
      const isDist = s.c.map((c, i) => i > 0 && 100 * (c - s.c[i - 1]) / s.c[i - 1] <= -0.2 && s.v[i] > s.v[i - 1])
      const st = [], ftds = [], dc = []
      let state = 0, day = 0, low = null, ftdLow = null
      DAILY.forEach((_, i) => {
        // the count: distribution days among this bar and the 24 before it
        let n = 0
        for (let j = Math.max(0, i - 24); j <= i; j++) if (isDist[j]) n++
        const chg = i > 0 ? 100 * (s.c[i] - s.c[i - 1]) / s.c[i - 1] : null, upVol = i > 0 && s.v[i] > s.v[i - 1]
        let ftd = false
        if (state === 0) {
          if (chg !== null && chg > 0) { state = 1; day = 1; low = Math.min(s.l[i], s.l[i - 1]) }
        } else if (state === 1) {
          day += 1
          if (s.l[i] < low) state = 0
          else if (day >= 4 && chg >= 1.5 && upVol) { state = 2; ftdLow = s.l[i]; ftd = true }
        } else if (s.c[i] < ftdLow || n >= 5) state = 0
        st.push(state); ftds.push(num(ftd)); dc.push(n)
      })
      same(got.marketState, st, 'market state', { minHits: 500 })
      same(got.ftd, ftds, 'follow-through days', { minHits: 10 })
      same(got.distCount, dc, 'distribution days in 25 bars', { minHits: 500 })
      expect(new Set(st), 'all three states are reached').toEqual(new Set([0, 1, 2]))
    },
  },
  forward_returns_table: {
    before: "var __p = bar.past('high'), signal = __p !== null && bar.close > __p",
    returns: ['avg5', 'avg20', 'avg60', 'hit20', 'n60'],
    expr: { avg5: 'avgRet(5)', avg20: 'avgRet(20)', avg60: 'avgRet(60)', hit20: 'hitRate(20)', n60: 's.fwd[60].n' },
    check() {
      const got = run('forward_returns_table', this, DAILY), s = H(DAILY)
      const sig = DAILY.map((b, i) => i > 0 && b.c > DAILY[i - 1].h)
      // brute force at every bar: only signals whose outcome bar (j + H) is this bar or older
      const stats = (i, H) => {
        const rets = []
        for (let j = 0; j + H <= i; j++) if (sig[j]) rets.push(100 * (s.c[j + H] / s.c[j] - 1))
        return rets
      }
      const avg = (r) => (r.length ? r.reduce((a, x) => a + x, 0) / r.length : null)
      const ref = { avg5: [], avg20: [], avg60: [], hit20: [], n60: [] }
      DAILY.forEach((_, i) => {
        ref.avg5.push(avg(stats(i, 5))); ref.avg20.push(avg(stats(i, 20))); ref.avg60.push(avg(stats(i, 60)))
        const r20 = stats(i, 20); ref.hit20.push(r20.length ? 100 * r20.filter((x) => x > 0).length / r20.length : null)
        ref.n60.push(stats(i, 60).length)
      })
      for (const k of Object.keys(ref)) same(got[k], ref[k], `forward returns ${k}`, { minHits: 1500 })
      // ⛔ no look-ahead: the last bar's 60-bar row leaves out the signals of the last 60 bars
      const last = DAILY.length - 1
      expect(got.n60[last]).toBe(sig.slice(0, last - 60 + 1).filter(Boolean).length)
      expect(got.n60[last]).toBeLessThan(sig.filter(Boolean).length)
    },
  },
  pocket_pivot: {
    inputs: { lookback: 10 },
    returns: ['pocketPivot'],
    check() {
      const got = run('pocket_pivot', this, DAILY).pocketPivot, s = H(DAILY)
      const ref = DAILY.map((_, i) => {
        if (i < 11) return 0
        let maxDown = 0
        for (let j = i - 10; j < i; j++) if (s.c[j] < s.c[j - 1]) maxDown = Math.max(maxDown, s.v[j])
        return num(s.c[i] > s.c[i - 1] && s.v[i] > maxDown)
      })
      same(got, ref, 'pocket pivot', { minHits: 30 })
      // the formula form, from the bar its window is whole
      const f = formulaOf(BLOCK.pocket_pivot.formula, DAILY).map((x) => x ?? 0)
      same(f.slice(11), ref.slice(11), 'formula pocket pivot', { minHits: 30 })
      // hand-checked: the up day must beat the LARGEST down-day volume, not the average
      const hand = handBars(Array.from({ length: 13 }, () => [11, 9]))
      const closes = [10, 9, 10, 9.5, 10, 11, 10.5, 11, 12, 11.5, 12, 11.8, 12.5], vols = [1, 500, 1, 300, 1, 1, 200, 1, 1, 100, 1, 50, 499]
      hand.forEach((b, i) => { b.c = closes[i]; b.v = vols[i] })
      // window bars 2..11 hold down days of 300, 200, 100, 50: 499 beats them (bar 1's 500 is outside the window)
      expect(run('pocket_pivot', this, hand).pocketPivot[12]).toBe(1)
      hand[12].v = 300
      expect(run('pocket_pivot', this, hand).pocketPivot[12]).toBe(0)
    },
  },
  half_days_holidays: {
    returns: ['afterHoliday'],
    check() { expect(daysOf(run('half_days_holidays', this, HOLIDAY_BARS).afterHoliday)).toEqual([AFTER, []]) },
  },
  opening_range: {
    inputs: { minutes: 30 },
    returns: ['orHigh', 'orLow', 'breakout', 'breakdown'],
    check() {
      const got = run('opening_range', this, INTRADAY), s = H(INTRADAY)
      const rh = [], rl = [], up = [], dn = []
      let hi = null, lo = null, prevDay = null, wentUp = false, wentDn = false
      INTRADAY.forEach((b, i) => {
        const { day, minute } = nySession(b.t)
        if (day !== prevDay) { hi = null; lo = null; wentUp = false; wentDn = false }
        prevDay = day
        const regular = minute >= 570 && minute < 960
        if (regular && minute < 600) { hi = Math.max(hi ?? s.h[i], s.h[i]); lo = Math.min(lo ?? s.l[i], s.l[i]) }
        const after = regular && minute >= 600 && hi !== null
        const o = after && !wentUp && s.c[i] > hi, d = after && !wentDn && s.c[i] < lo
        if (o) wentUp = true
        if (d) wentDn = true
        rh.push(hi); rl.push(lo); up.push(num(o)); dn.push(num(d))
      })
      same(got.orHigh, rh, 'opening range high', { minHits: 1000 })
      same(got.orLow, rl, 'opening range low', { minHits: 1000 })
      same(got.breakout, up, 'opening range breakout', { minHits: 10 })
      same(got.breakdown, dn, 'opening range breakdown', { minHits: 10 })
      // ⛔ once per session: never two breakouts in one day
      const perDay = {}
      INTRADAY.forEach((b, i) => { if (got.breakout[i]) { const k = nySession(b.t).day; perDay[k] = (perDay[k] || 0) + 1 } })
      expect(Math.max(...Object.values(perDay))).toBe(1)
    },
  },
}

describe('the cookbook\'s JavaScript snippets compute what their hand references compute', () => {
  it('⛔ every block in the cookbook has a harness here (none is skipped), and no harness names a block that is gone', () => {
    expect(Object.keys(HARNESS).sort()).toEqual(BOOK.blocks.map((b) => b.id).sort())
    for (const b of BOOK.blocks) expect(typeof b.js, b.id).toBe('string')
  })
  for (const id of Object.keys(HARNESS)) {
    it(`⭐ ${id}: the snippet, run verbatim in the script lane, equals its hand reference bar by bar`, () => {
      HARNESS[id].check()
    })
  }
})
