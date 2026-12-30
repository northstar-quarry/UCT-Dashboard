// ⭐⭐ (2026-12-29) THE FORMS PEOPLE WRITE FIRST (`prelude.js` __sited, __back, __was). Someone coming from Pine writes
// bar.close[1], bar.hl2, ta.stoch(close, high, low, 14) and a cross of a series with an average. Each was nothing at all or a
// wrong number, silently. Every expectation is the same program written the long way.
import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { PRELUDE } from './jsLane/prelude.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
let Q
beforeAll(async () => { Q = await loadSandbox() })
const run = (body, head = 'compute(bar)') => [...runScript(Q, `indicator({ pane: 'own', outputs: { v: {} }, ${head} { ${body} } })`, { bars: BARS }).columns.v]
const same = (written, long, head) => {
  const want = run(long)
  expect(new Set(want).size, long).toBeGreaterThan(1)
  expect(run(written, head), written).toEqual(want)
}
const sited = (src) => {
  const vm = Q.newContext()
  try {
    vm.unwrapResult(vm.evalCode(PRELUDE)).dispose()
    const h = vm.unwrapResult(vm.evalCode(`__sited(${JSON.stringify(src)})`)); const out = vm.dump(h); h.dispose(); return out
  } finally { vm.dispose() }
}

describe('x[1] is the value a bar ago', () => {
  it.each(['open', 'high', 'low', 'close', 'volume', 'hl2', 'hlc3', 'ohlc4'])('bar.%s[2]', (f) => { same(`return { v: bar.${f}[2] }`, `return { v: bar.past('${f}', 2) }`) })

  it('whatever the program calls the bar, and with a count worked out on the bar', () => {
    for (const head of ['compute(b)', 'compute: function (b)', 'compute: (b) =>', 'compute: b =>']) same('return { v: b.close[1] }', "return { v: bar.past('close', 1) }", head)
    same('return { v: bar.close[bar.index % 3] }', "return { v: bar.past('close', bar.index % 3) }")
  })

  it("a helper's answer, a variable, and a field taken off the bar", () => {
    same("return { v: bar.ta.ema('close', 9)[1] }", "bar.set('e', bar.ta.ema('close', 9)); return { v: bar.past('e', 1) }")
    same('const fast = bar.ta.ema(bar.close, 3), slow = bar.ta.ema(bar.close, 9); return { v: fast[1] !== null && slow[1] !== null && fast > slow && fast[1] <= slow[1] ? 1 : 0 }',
      "bar.set('f', bar.ta.ema('close', 3)); bar.set('s', bar.ta.ema('close', 9)); return { v: bar.ta.crossover('f', 's') ? 1 : 0 }")
    same('const spread = bar.high - bar.low; return { v: spread[1] }', "bar.set('x', bar.high - bar.low); return { v: bar.past('x', 1) }")
    same('const { close, high: top } = bar; return { v: close[1] }', "return { v: bar.past('close', 1) }")
  })

  it('⛔ CONTROL: a list, an object, a text and a helper\'s object are indexed as JavaScript does', () => {
    expect(run(`const a = [3, 4, 5]; a[1] = 9; const o = { close: [7, 8] }; const s = 'xyz'; let q = made(); function made() { return [1, 2] }
      q[0] = 6; q[1]++; const k = [0]; k[0] += 2; k[0]++
      return { v: a[1] + o.close[1] + q[0] + k[0] + (s[1] === 'y' ? 1 : 0) }`)).toEqual(BARS.map(() => 27))
    same("const m = bar.ta.macd('close', 3, 6, 3); return { v: m['hist'] }", "return { v: bar.ta.macd('close', 3, 6, 3).hist }")
    const untouched = "indicator({ compute(bar) { const a = [1, 2]; a[1] = 3; return { v: a[bar.index] } } })"
    expect(sited(untouched)).toBe(untouched)
  })

  it('⛔ CONTROL: a series with a gap is a series, before and after it, and a helper handed a list still answers a number', () => {
    same("const gap = bar.index % 7 === 3 ? null : bar.close; return { v: gap[1] }", "return { v: bar.index % 7 === 4 ? null : bar.past('close', 1) }")
    same("function most(xs) { return Math.max(...xs) } const m = most([bar.open, bar.close]); return { v: m[1] }",
      "const a = bar.past('open', 1), b = bar.past('close', 1); return { v: a === null ? null : Math.max(a, b) }")
  })

  it('⛔ a list that is null on some bars still stops the program there, never answers nothing', () => {
    const cut = [...BARS].map((b) => b.c).sort((p, q) => p - q)[5]
    expect(() => run(`const k = bar.close <= ${cut} ? null : [2]; return { v: bar.close * k[0] }`)).toThrow(/null/)
    expect(() => run('const k = bar.close > 0 ? null : [2]; return { v: bar.close * k[0] }')).toThrow(/null/)   // the list never comes
    const picked = (first) => `function pick(b) { return ${first} ? null : [2] } const k = pick(bar); return { v: bar.close * k[0] }`
    expect(() => run(picked('bar.index < 5'))).toThrow(/k\[0\] was read on a bar where k was null/)
    expect(() => run(picked('bar.index > 5'))).toThrow(/null/)
    same("function pick(b) { return b.index < 5 ? null : b.close } const k = pick(bar); return { v: k[1] }", "return { v: bar.index < 6 ? null : bar.past('close', 1) }")
  })

  it('⛔ a count ahead is refused by name, as bar.past refuses it', () => {
    expect(() => run('return { v: bar.close[-1] }')).toThrow(/bar\.close\[-1\] counts 1 bars AHEAD/)
  })
})

describe('a series against a value', () => {
  it("crossover('close', an average) is the cross of the two series, and has no trouble while the average has no value", () => {
    for (const [n, m] of [["'close'", "bar.ta.sma('close', 9)"]]) {
      same(`return { v: bar.ta.crossover(${n}, ${m}) ? 1 : 0 }`, "bar.set('s', bar.ta.sma('close', 9)); return { v: bar.ta.crossover('close', 's') ? 1 : 0 }")
      same(`return { v: bar.ta.crossunder(${m}, ${n}) ? 1 : 0 }`, "bar.set('s', bar.ta.sma('close', 9)); return { v: bar.ta.crossunder('s', 'close') ? 1 : 0 }")
    }
  })

  it('⛔ CONTROL: a level is a level, on the first ask too: typed, a constant of the program, a setting', () => {
    const at = run("return { v: bar.close }"), i = at.length - 1, mid = (at[i] + at[i - 1]) / 2
    for (const level of [`${mid}`, 'L', 'bar.input.lv']) {
      const src = `indicator({ pane: 'own', inputs: { lv: { type: 'float', default: ${mid} } }, outputs: { v: {} }, compute(bar) { const L = ${mid}
        return { v: bar.isLast ? (bar.ta.cross('close', ${level}) ? 1 : 0) : 0 } } })`
      expect([...runScript(Q, src, { bars: BARS }).columns.v].at(-1), level).toBe(1)
    }
  })
})

describe("Pine's fuller forms", () => {
  it('stoch(source, high, low, len), cci(source, len), mfi(source, len)', () => {
    same('return { v: bar.ta.stoch(bar.close, bar.high, bar.low, 9) }', 'return { v: bar.ta.stoch(9) }')
    same('return { v: bar.ta.cci(bar.hlc3, 9) }', 'return { v: bar.ta.cci(9) }')
    same('return { v: bar.ta.mfi(bar.hlc3, 9) }', 'return { v: bar.ta.mfi(9) }')
    expect(run('return { v: bar.ta.cci(bar.close, 9) }')).not.toEqual(run('return { v: bar.ta.cci(9) }'))
    expect(run('return { v: bar.ta.mfi(bar.close, 9) }')).not.toEqual(run('return { v: bar.ta.mfi(9) }'))
  })
  it('a length worked out on the bar is still a length', () => {
    same('const z = bar.ta.sma(bar.close, 3); return { v: bar.ta.stoch(5 + bar.index % 3) }', "const l = bar.ta.lowest('low', 5 + bar.index % 3), h = bar.ta.highest('high', 5 + bar.index % 3); return { v: l === null || h === l ? null : 100 * (bar.close - l) / (h - l) }")
  })
  it.each(['atr', 'wpr', 'stoch'])('⛔ bar.ta.%s handed a price first says it takes the length alone', (k) => {
    expect(() => run(`return { v: bar.ta.${k}(bar.close + 0.25, 14) }`)).toThrow(new RegExp(`bar\\.ta\\.${k}\\(len\\) takes the length alone`))
  })
})

it('bar.hl2, bar.hlc3 and bar.ohlc4 are the averages the helpers know by name', () => {
  for (const f of ['hl2', 'hlc3', 'ohlc4']) same(`return { v: bar.${f} }`, `return { v: bar.past('${f}', 0) }`)
  same('return { v: bar.ta.sma(bar.hlc3, 5) }', "return { v: bar.ta.sma('hlc3', 5) }")
})

it('a count back that is not whole is rounded down, as a length is', () => { same("return { v: bar.past('close', 1.5) }", "return { v: bar.past('close', 1) }") })

describe('a helper the program picks by name', () => {
  it('bar.ta[name](a value, len) keeps its own history, as the plain call does', () => {
    same("const kind = 'ema'; return { v: bar.ta[kind](bar.close, 9) }", "return { v: bar.ta.ema('close', 9) }")
    same("return { v: bar.ta[bar.index < 0 ? 'sma' : 'rma'](bar.high * 2, 5) }", "bar.set('x', bar.high * 2); return { v: bar.ta.rma('x', 5) }")
    same("const k = 'sma'; return { v: bar.ta[k]('close', 5) }", "return { v: bar.ta.sma('close', 5) }")
  })
  it('two of them in one bar never share', () => {
    same("const k = 'sma'; const a = bar.ta[k](bar.high * 1, 4), b = bar.ta[k](bar.low * 1, 4); return { v: a === null ? null : a - b }",
      "const a = bar.ta.sma('high', 4), b = bar.ta.sma('low', 4); return { v: a === null ? null : a - b }")
  })
})
