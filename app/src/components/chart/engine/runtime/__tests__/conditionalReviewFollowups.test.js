// app/src/components/chart/engine/runtime/__tests__/conditionalReviewFollowups.test.js
//
// ─── WS-C (Phase 3) review follow-ups, each reproduced first ─────────────────
//
//   H1  a parameter-SPECIALISED (held, C35) function in a `?:` arm / on the right
//       of v6 `and` was served every bar: its held body has no compiled flags.
//   H2  a function whose only state is a `var` in a `?:` arm was served every bar.
//   M1  `(expr)[k]` in a block was every-bar history; the `?:` route refused it.
//   M2  a dynamic offset in a pure subtree became one column and passed Pine's
//       history buffer without the VM stop (declared `max_bars_back`, or a chart
//       longer than 5,000 bars).
//   M3  v4 `iff(c, sma(close, 3), 0)` was served every bar; `?:` is refused.
//   L3  `ta.sma(source = close, length = 3)` in a block is the positional call.
import { describe, it, expect } from 'vitest'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { perRun, offBars } from './perRunOracle.js'
import { runGuardOf } from './condHistoryOutcome.js'

const mkBars = (n) => Array.from({ length: n }, (_, i) => ({
  t: 1600000000 + i * 86400, o: 100 + (i % 7), h: 104 + (i % 5), l: 96 - (i % 3), c: 100 + ((i * 37) % 11), v: 1000 + i,
}))
const BARS = mkBars(60)
const seriesOf = (bars) => ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
const built = (src, bars = BARS) => buildRuntimeIr(src, { bars, inputs: {} })
const refusalOf = (src, bars) => { const b = built(src, bars); return b.ok ? null : b.refusal }
function run(src, bars = BARS, listing = false) {
  const b = built(src, bars)
  if (!b.ok) throw new Error(`refused ${b.refusal.guard}: ${b.refusal.message}`)
  const program = lowerIrProgram(b.ir, { historyFromListing: listing })
  return execute(program, { bars: bars.length, series: seriesOf(bars), columns: program.columns, confirmed: true })
    .outputs.map((o) => Array.from(o))
}
const v6 = (body) => `//@version=6\nindicator("t")\n${body}`
const R4 = 'runtime:conditional-history'
// ⭐ HIST-S3 — never drawn per run: the build's refusal guard, else the guard the run stopped with
// at the first skip (`callSiteRuns`). These bars' `close > open` varies, so each is R4 either way.
const guardOf = (src, bars = BARS) => runGuardOf(src, { bars })
// ⭐ (engine 133) TradingView's rule for code that skips bars, written a second time (`perRunOracle.js`)
const UP = BARS.map((b) => b.c > b.o)
const inArm = (text, ran = UP) => { const w = perRun(text, ran, BARS); return BARS.map((_, i) => (ran[i] ? w[i] : UP[i] ? BARS[i].c : 0)) }
const answers = (src, want) => {
  expect(offBars(want, run(src)[0]).slice(0, 3), src).toEqual([])
  expect(want.filter((v) => Number.isFinite(v) && v !== 0).length, `${src}: nothing compared`).toBeGreaterThan(5)
}

describe('H1 — a held (parameter-specialised) function in an arm', () => {
  const fn = 'f(mode) =>\n    float base = na\n    if mode == "ATR"\n        base := ta.atr(3)\n    else\n        base := high - low\n    nz(base)\n'
  it('⭐ (engine 133, ⚰️ refused) in a `?:` arm it is the arm\'s own runs\'; on the right of v6 `and`, the bars the right side runs on (engine 135)', () => {
    const atr = inArm('nz(ta.atr(3))')
    for (const [tail, want] of [
      ['y = close > open ? f("ATR") : 0.0\nplot(y)\n', atr],
      ['m = input.string("ATR", "m")\ny = close > open ? f(m) : 0.0\nplot(y)\n', atr],
    ]) answers(v6(fn + tail), want)
    answers(v6(`${fn}plot(close > open and f("ATR") > 1 ? 1 : 0)\n`), atr.map((v, i) => (UP[i] && v > 1 ? 1 : 0)))
  })
  it('CONTROL: called on every bar it is still served', () => {
    expect(refusalOf(v6(`${fn}plot(f("ATR"))\n`))).toBeNull()
  })
  it('CONTROL: a held function with NO history in its body is served in an arm (its source is read, not guessed)', () => {
    const pure = 'g(mode) =>\n    float r = na\n    if mode == "A"\n        r := close\n    else\n        r := open\n    r\n'
    const sw = 'h(mode) =>\n    switch mode\n        "A" => close\n        => open\n'
    for (const src of [`${pure}plot(close > open ? g("A") : 0.0)\n`, `${sw}plot(close > open ? h("A") : 0.0)\n`]) {
      const b = built(v6(src))
      if (!b.ok) expect(b.refusal.guard, src).not.toBe(R4)
    }
  })
})

describe('H2 — a function whose state is a `var`, in an arm', () => {
  // ⚰️ (2026-12-12, feat/own-functions-in-a-branch) a counter and an accumulator in a `?:` arm count the RUNS of that call, as TradingView does
  // (`vw-cond-own-function-v5` / `-v6` row A5, `count(x)`; graded in ownFunctionInABranch.test.js): served there now.
  it('a counter and an accumulator in a `?:` arm are served (captured), and on the right of v6 `and` (`hist-check-10` `q_fn`)', () => {
    for (const src of [
      'f() =>\n    var float c = 0.0\n    c += 1\n    c\ny = close > open ? f() : 0.0\nplot(y)\n',
      'g(x) =>\n    var float s = 0.0\n    s := s + x\n    s\nplot(close > open ? g(close) : 0.0)\n',
    ]) {
      expect(guardOf(v6(src)), src).toBeNull()
    }
    const and = 'f() =>\n    var float c = 0.0\n    c += 1\n    c > 3\nplot(close > open and f() ? 1 : 0)\n'
    let n = 0
    answers(v6(and), UP.map((u) => { if (u) n += 1; return u && n > 3 ? 1 : 0 }))
  })
  it('⭐ (engine 133, ⚰️ refused) an own function of one built-in, in an arm: the call\'s own runs\'', () => {
    for (const body of ['f(x) => ta.barssince(x > open)', 'f(x) => ta.valuewhen(x > open, x, 0)', 'f(x) => ta.valuewhen(x > open, x, 1)', 'f(x) => ta.crossover(x, open) ? 1.0 : 0.0']) {
      const text = body.slice(body.indexOf('=>') + 3).replace(/\bx\b/g, 'close')
      const w = inArm(text)
      // (from the listing: off it, a crossing on the call's first run is not known, and is blank)
      expect(offBars(w, run(v6(`${body}\nplot(close > open ? f(close) : 0.0)\n`), BARS, true)[0]).slice(0, 3), body).toEqual([])
    }
  })
  it('⭐ (engine 133, ⚰️ refused) an own function with a branch inside its body, in an arm', () => {
    for (const body of ['f(x) =>\n    float r = x\n    if x > open\n        r := ta.sma(x, 3)\n    r', 'f(x) =>\n    var float n = 0.0\n    if x > open\n        n += 1\n    n']) {
      let n = 0
      const want = body.includes('ta.sma') ? inArm('ta.sma(close, 3)') : UP.map((u) => { if (u) n += 1; return u ? n : 0 })
      answers(v6(`${body}\nplot(close > open ? f(close) : 0.0)\n`), want)
    }
  })
  // ⛔ (2026-12-12, engine 113) and in an `if` BLOCK, exactly as in the arm: master served these there with no capture
  const inBlock = (body) => v6(`${body}\nfloat b = na\nif close > open\n    b := f(close)\nplot(b)\n`)
  it('⭐ (engine 133, ⚰️ refused) in an if block too: an own function of one built-in', () => {
    for (const body of ['f(x) => ta.barssince(x > open)', 'f(x) => ta.valuewhen(x > open, x, 0)', 'f(x) => ta.valuewhen(x > open, x, 1)']) {
      const text = body.slice(body.indexOf('=>') + 3).replace(/\bx\b/g, 'close')
      expect(offBars(perRun(text, UP, BARS), run(inBlock(body))[0]).slice(0, 3), body).toEqual([])
    }
  })
  it('⭐ (engine 133, ⚰️ refused) in an if block too: an own function that branches inside and keeps history', () => {
    for (const body of ['f(x) =>\n    float r = x\n    if x > open\n        r := ta.sma(x, 3)\n    r', 'f(x) =>\n    var float n = 0.0\n    if x > open\n        n += 1\n    n']) {
      let n = 0
      const want = body.includes('ta.sma') ? perRun('ta.sma(close, 3)', UP, BARS) : UP.map((u) => { if (u) n += 1; return u ? n : NaN })
      expect(offBars(want, run(inBlock(body))[0]).slice(0, 3), body).toEqual([])
    }
  })
  it('CONTROL: in an if block, a branch with no history, and the captured shapes, are still served', () => {
    for (const body of ['f(x) =>\n    float r = x\n    if x > open\n        r := x * 2\n    r', 'f(x) => ta.sma(x, 4)', 'f(x) => x[1]']) {
      expect(guardOf(inBlock(body)), body).toBeNull()
    }
  })
  it('CONTROL: a pure function in an arm is served', () => {
    expect(refusalOf(v6('h(x) =>\n    x * 2\nplot(close > open ? h(close) : 0.0)\n'))).toBeNull()
  })
})

describe('M1 — `(expr)[k]` in a block', () => {
  it('⭐ (engine 135, ⚰️ refused) in a block the last run\'s value, a skipped bar carrying it; in an arm at the root the bar before\'s', () => {
    let held = NaN
    const want = BARS.map((b, i) => { const v = held; if (UP[i]) held = b.c + b.o; return UP[i] ? v : NaN })
    answers(v6('float y = na\nif close > open\n    y := (close + open)[1]\nplot(y)\n'), want)
    answers(v6('plot(close > open ? (close + open)[1] : 0.0)\n'), BARS.map((_, i) => (!UP[i] ? 0 : i ? BARS[i - 1].c + BARS[i - 1].o : NaN)))
  })
  it('CONTROL: at the root it is served, and a chart series\' `[1]` in a block is the chart\'s', () => {
    expect(refusalOf(v6('plot((close + open)[1])\n'))).toBeNull()
    expect(refusalOf(v6('float y = na\nif close > open\n    y := close[1]\nplot(y)\n'))).toBeNull()
  })
})

describe('M2 — a dynamic offset in a pure subtree meets the buffer stop', () => {
  const LONG = mkBars(5100)
  it('past a DECLARED buffer: the REAL history, as TradingView answers it (WS-C Q1 M2 / Q-MBB-1, captured 2026-11-18)', () => {
    const src = '//@version=6\nindicator("t", max_bars_back = 20)\nplot(close[bar_index % 30])\n'
    const [y] = run(src, LONG)
    expect(y[29]).toBe(LONG[0].c)                         // 29 bars back, past the declared 20
    expect(y[5025]).toBe(LONG[5025 - (5025 % 30)].c)
  })
  it('past 5,000 on a longer chart: the run stops (it answered `na`)', () => {
    expect(() => run(v6('plot(close[bar_index])\n'), LONG)).toThrow(/history buffer of 5000 bars/)
  })
  it('CONTROL: within the buffer the column answer is unchanged', () => {
    const src = '//@version=6\nindicator("t", max_bars_back = 20)\nplot(close[bar_index % 10])\n'
    const [y] = run(src, LONG)
    LONG.forEach((b, i) => { const k = i % 10; expect(y[i]).toBe(i - k >= 0 ? LONG[i - k].c : NaN) })
    const [z] = run(v6('plot(close[bar_index % 3])\n'))
    BARS.forEach((b, i) => { const k = i % 3; expect(z[i]).toBe(i - k >= 0 ? BARS[i - k].c : NaN) })
  })
})

describe('M3 — v4 `iff` with history in an argument', () => {
  const v4 = (body) => `//@version=4\nstudy("t")\n${body}`
  // ⚰️ WAS: refused by name, "laziness of `iff` is not witnessed". It is now: `vw-cs2-v4-ternary-lazy`
  // C00 (`iff(up, sma(close, 5), close)` equals the every-bar `sma`, 666 / 666) — HIST-S1
  it('is EAGER: both arguments run on every bar, so the `sma` is the every-bar one', () => {
    const [iffOut] = run(v4('plot(iff(close > open, sma(close, 3), 0))\n'))
    const [sma3] = run(v4('plot(sma(close, 3))\n'))
    iffOut.forEach((x, i) => {
      const want = BARS[i].c > BARS[i].o ? sma3[i] : 0
      expect(Number.isNaN(x) ? Number.isNaN(want) : Math.abs(x - want) < 1e-9, `bar ${i}`).toBe(true)
    })
  })
  it('CONTROL: an `iff` over pure values, or on an input, is served', () => {
    expect(refusalOf(v4('plot(iff(close > open, close, open))\n'))).toBeNull()
    expect(refusalOf(v4('m = input(true)\nplot(iff(m, sma(close, 3), 0))\n'))).toBeNull()
  })
})

describe('L3 — named arguments to a served call in a block', () => {
  it('`ta.sma(source = close, length = 3)` equals the positional call', () => {
    const pos = run(v6('float y = na\nif close > open\n    y := ta.sma(close, 3)\nplot(y)\n'))[0]
    const nam = run(v6('float y = na\nif close > open\n    y := ta.sma(source = close, length = 3)\nplot(y)\n'))[0]
    const mix = run(v6('float y = na\nif close > open\n    y := ta.ema(close, length = 3)\nplot(y)\n'))[0]
    const emaPos = run(v6('float y = na\nif close > open\n    y := ta.ema(close, 3)\nplot(y)\n'))[0]
    expect(nam).toEqual(pos)
    expect(mix).toEqual(emaPos)
  })
  it('an unknown name is still refused', () => {
    const r = refusalOf(v6('float y = na\nif close > open\n    y := ta.sma(src = close, length = 3)\nplot(y)\n'))
    expect(r).not.toBeNull()
  })
})

describe('H1b — the held-body scan is an ALLOWLIST: any non-pointwise call or stateful name counts', () => {
  const held = (expr, v = 6) => {
    const head = v === 6 ? '//@version=6\nindicator("t")\n' : '//@version=4\nstudy("t")\n'
    const fl = v === 6 ? 'float base = na' : 'base = float(na)'
    return `${head}f(mode) =>\n    ${fl}\n    if mode == "ATR"\n        base := ${expr}\n    else\n        base := high - low\n    nz(base)\n`
      + 'y = close > open ? f("ATR") : 0.0\nplot(y)\n'
  }
  const v6Leaks = ['math.sum(close, 3)', 'ta.mom(close, 2)', 'ta.vwma(close, 3)', 'ta.valuewhen(close > open, close, 0)',
    'ta.barssince(close > open)', 'nz(ta.pivothigh(2, 2))', 'ta.linreg(close, 3, 0)', 'ta.crossover(close, open) ? 1.0 : 0.0',
    // a call the resolver has no answer for counts too (fail closed)
    'ta.percentrank(close, 3)', 'ta.correlation(close, open, 3)', 'ta.mfi(hlc3, 3)']
  const v4Leaks = ['change(close)', 'atr(3)', 'rsi(close, 3)', 'mom(close, 2)', 'roc(close, 2)', 'cci(close, 3)']
  it.each(v6Leaks)('v6 `%s` in a held branch, called from an arm: the arm\'s own runs\' (⚰️ refused until engine 133)', (expr) => {
    expect(offBars(inArm(`nz(${expr})`), run(held(expr))[0]).slice(0, 3)).toEqual([])
  })
  it.each(v4Leaks)('v4 `%s` in a held branch, called from an arm: the arm\'s own runs\' (⚰️ refused until engine 133)', (expr) => {
    expect(offBars(inArm(`nz(${expr})`), run(held(expr, 4))[0]).slice(0, 3)).toEqual([])
  })
  it('CONTROL: the v4 `tr` VARIABLE is the chart series (its `close[1]` is the chart one, as C06 / H06 witness), not call-site state', () => {
    const b = built(held('tr', 4))
    if (!b.ok) expect(b.refusal.guard).not.toBe(R4)
  })
  it('CONTROL: a held body whose calls are all pointwise (math.abs, math.max, nz) is still served in an arm', () => {
    // held for a reason that is not history (C47: a switch over a parameter)
    const sw = 'h(mode) =>\n    switch mode\n        "A" => math.abs(close - open) + nz(close)\n        => math.max(high, low)\n'
    const r = refusalOf(v6(`${sw}plot(close > open ? h("A") : 0.0)\n`))
    expect(r && r.guard).not.toBe(R4)
  })
})

describe('L3b — a parameter branch refusal names the real cause', () => {
  // ⭐⭐ A4 (feat/a4-param-branch-checked) — a per-bar argument for an UNDECLARED parameter now compiles a copy
  // whose branch is checked to run on every call (`a4ParamBranchChecked.test.js`), so the build refusal this pinned
  // is asked where it still stands: a parameter declared `simple` (Pine does not compile a per-bar value there).
  // ⚰️ both WERE refused; engine 135 holds the expression in the branch: a skipped call carries the last run's value
  const past = () => { let held = NaN; let before = NaN; return BARS.map((b, i) => { before = held; if (UP[i]) held = b.c - b.o; return UP[i] ? before : 0 }) }
  it('`(close - open)[1]` in a parameter branch is the branch\'s own past', () => {
    const src = v6('f(simple string mode) =>\n    float r = na\n    if mode == "A"\n        r := (close - open)[1]\n    else\n        r := 0.0\n    r\n'
      + 'plot(f(close > open ? "A" : "B"))\n')
    answers(src, past())
  })
  it('A4 — the undeclared parameter: the same', () => {
    const src = v6('f(mode) =>\n    float r = na\n    if mode == "A"\n        r := (close - open)[1]\n    else\n        r := 0.0\n    r\n'
      + 'plot(f(close > open ? "A" : "B"))\n')
    answers(src, past())
  })
})
