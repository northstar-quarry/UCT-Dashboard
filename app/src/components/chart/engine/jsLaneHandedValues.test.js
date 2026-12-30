// ⭐⭐⭐ (2026-12-29) A VALUE HANDED TO A HELPER IS THAT CALL'S OWN HISTORY (`prelude.js` __sited, __handed).
// `bar.ta.sma(bar.close, 20)` is what a person writes first. The helper read a series by name, took this bar's number for a
// constant, and answered the price itself, silently. Every expectation here is the same program written with names.
import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { PRELUDE } from './jsLane/prelude.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
const TABLE = JSON.parse(fs.readFileSync(path.join(ROOT, 'app/src/components/chart/engine/jsLane/helperTable.json'), 'utf8'))
let Q
beforeAll(async () => { Q = await loadSandbox() })

const run = (body, bars = BARS) => runScript(Q, `indicator({ pane: 'own', outputs: { v: {} }, compute(bar) { ${body} } })`, { bars }).columns.v
const one = (expr) => run(`let r = ${expr}; if (r && typeof r === 'object') { const o = Object.values(r).find((x) => typeof x === 'number'); r = o === undefined ? null : o }
  return { v: r === true ? 1 : r === false ? 0 : r }`)
const some = (col) => col.filter((v) => v !== null).length
/** The program's text as the engine evaluates it. */
const sited = (src) => {
  const vm = Q.newContext()
  try {
    vm.unwrapResult(vm.evalCode(PRELUDE)).dispose()
    const h = vm.unwrapResult(vm.evalCode(`__sited(${JSON.stringify(src)})`)); const out = vm.dump(h); h.dispose(); return out
  } finally { vm.dispose() }
}

// the arguments after the series, for each helper that reads one
const REST = { sma: '20', ema: '20', rma: '20', wma: '20', hma: '20', vwma: '20', sum: '20', highest: '20', lowest: '20', stdev: '20', median: '20',
  percentile: '20, 50', percentrank: '20', linreg: '20', change: '3', roc: '10', rsi: '14', macd: '', bb: '20', vwap: '', vwapBands: '', cum: '', alma: '20', mom: '10',
  dev: '20', variance: '20', cmo: '14', tsi: '', rising: '2', falling: '2', swma: '', cog: '10', range: '20', highestbars: '20', lowestbars: '20', kc: '', kcw: '', bbw: '', zscore: '20' }

describe('the helper reads the history of what it is handed', () => {
  it.each(Object.entries(REST))('bar.ta.%s: the bar\'s field, a value of its own, and the name answer the same', (name, rest) => {
    const args = (a) => `bar.ta.${name}(${a}${rest ? ', ' + rest : ''})`
    const named = one(args("'high'"))
    expect(some(named)).toBeGreaterThan(20)
    expect(one(args('bar.high'))).toEqual(named)
    const own = run(`bar.set('mine', bar.high * 2 - bar.low); let r = ${args("'mine'")}; if (r && typeof r === 'object') r = Object.values(r).find((x) => typeof x === 'number') ?? null
      return { v: r === true ? 1 : r === false ? 0 : r }`)
    expect(one(args('bar.high * 2 - bar.low'))).toEqual(own)
  })

  it('the helpers whose series comes later, and those that take an event', () => {
    const E = "bar.set('ev', bar.close > bar.open);"
    for (const [value, name] of [
      ["bar.ta.correlation(bar.close, bar.volume, 20)", "bar.ta.correlation('close', 'volume', 20)"],
      ['bar.ta.avwap(5, bar.high)', "bar.ta.avwap(5, 'high')"],
      ['bar.ta.pivothigh(3, 3, bar.high)', "bar.ta.pivothigh(3, 3, 'high')"],
      ['bar.ta.pivotlow(3, 3, bar.low)', "bar.ta.pivotlow(3, 3, 'low')"],
      ['bar.ta.sumSince(bar.close > bar.open, bar.volume)', "bar.ta.sumSince('ev', 'volume')"],
      ['bar.ta.highestSince(bar.close > bar.open, bar.high)', "bar.ta.highestSince('ev', 'high')"],
      ['bar.ta.lowestSince(bar.close > bar.open, bar.low)', "bar.ta.lowestSince('ev', 'low')"],
      ['bar.ta.barssince(bar.close > bar.open)', "bar.ta.barssince('ev')"],
      ['bar.ta.valuewhen(bar.close > bar.open, bar.high, 1)', "bar.ta.valuewhen('ev', 'high', 1)"],
      ['bar.past(bar.high, 1)', "bar.past('high', 1)"],
    ]) {
      const want = run(`${E} return { v: ${name} }`)
      expect(new Set(want).size, name).toBeGreaterThan(3)
      expect(run(`return { v: ${value} }`), value).toEqual(want)
    }
  })

  it('⛔ RAIL: every helper the table says reads a source or an event is one of them', () => {
    const vm = Q.newContext(); let slots
    try { vm.unwrapResult(vm.evalCode(PRELUDE)).dispose(); const h = vm.unwrapResult(vm.evalCode('JSON.stringify(__SERIES_ARGS)')); slots = JSON.parse(vm.dump(h)); h.dispose() } finally { vm.dispose() }
    for (const [sig] of TABLE.ta) {
      const name = sig.slice(0, sig.indexOf('('))
      const at = sig.slice(sig.indexOf('(') + 1, sig.lastIndexOf(')')).split(',').map((a) => a.trim().split(' ')[0])
        .map((a, i) => (['src', 'event', 'osc'].includes(a) || (name === 'correlation' && i < 2) ? i : -1)).filter((i) => i >= 0)
      if (at.length) expect(slots[name], sig).toEqual(at)
    }
    for (const x of ['cross', 'crossover', 'crossunder']) expect(slots[x]).toEqual([])
  })

  it('one helper inside another, and a helper of a helper that has no value yet', () => {
    expect(run(`return { v: bar.ta.ema(bar.ta.ema(bar.close, 9), 9) }`))
      .toEqual(run(`bar.set('e', bar.ta.ema('close', 9)); return { v: bar.ta.ema('e', 9) }`))
    expect(run(`return { v: bar.ta.sma(bar.ta.sma('close', 5), 20) }`))
      .toEqual(run(`bar.set('e', bar.ta.sma('close', 5)); return { v: bar.ta.sma('e', 20) }`))
  })

  it('⛔ CONTROL: a number typed there is that number on every bar, the first included, beside a value or not', () => {
    expect([...run('return { v: bar.ta.change(5.5, 3) }')]).toEqual(BARS.map(() => 0))
    expect(run('const x = bar.ta.sma(bar.close, 3); return { v: bar.ta.ema(5.5, 20) }')).toEqual(run('return { v: bar.ta.ema(5.5, 20) }'))
    expect(run('return { v: bar.ta.ema(5.5, 20) }').at(-1)).toBeCloseTo(5.5, 9)
  })

  it('a length that changes from bar to bar', () => {
    expect(run('return { v: bar.ta.sma(bar.close * 2, 5 + bar.index % 7) }'))
      .toEqual(run("bar.set('x', bar.close * 2); return { v: bar.ta.sma('x', 5 + bar.index % 7) }"))
  })
})

describe('which history is which', () => {
  it('⛔ the two sides of an if each keep their own (one runs a bar, so counting calls would mix them)', () => {
    const got = run('return { v: bar.index % 8 < 5 ? bar.ta.ema(bar.close * 1, 3) : bar.ta.ema(bar.volume * 1, 3) }')
    const want = run(`const up = bar.index % 8 < 5; if (up) bar.set('a', bar.close); else bar.set('b', bar.volume)
      return { v: up ? bar.ta.ema('a', 3) : bar.index < 5 ? null : bar.ta.ema('b', 3) }`)
    expect(some(want)).toBeGreaterThan(20)
    expect(got).toEqual(want)
  })

  it("the bar's own field is the chart's whole series wherever the call stands", () => {
    const v = run("let x = null; if (bar.isLast) { x = bar.ta.sma(bar.close, 20) } return { v: x }")
    expect(v.at(-1)).toBeCloseTo(BARS.slice(-20).reduce((s, b) => s + b.c, 0) / 20, 9)
  })

  it("⛔ another object's field of the same name is a value, never taken for the bar's", () => {
    const got = run('const o = { close: bar.index % 3 ? bar.close : bar.open }; return { v: bar.ta.sma(o.close, 5) }')
    expect(got).toEqual(run("bar.set('x', bar.index % 3 ? bar.close : bar.open); return { v: bar.ta.sma('x', 5) }"))
  })

  it('a loop and a function: the k-th run of a bar continues the k-th of the last', () => {
    expect(run('let s = 0; for (const p of [bar.high, bar.low, bar.volume]) { const a = bar.ta.sma(p, 4); if (a === null) s = null; else if (s !== null) s += a } return { v: s }'))
      .toEqual(run(`const a = bar.ta.sma('high', 4), b = bar.ta.sma('low', 4), c = bar.ta.sma('volume', 4); return { v: a === null ? null : 0 + a + b + c }`))
  })

  it('⛔ a number of runs that changes is refused by name, with its line, never guessed', () => {
    for (const body of ['let s = 0;\nfor (let k = 0; k < 1 + bar.index % 3; k++) s += bar.ta.sma(bar.close + k, 4)\nreturn { v: s }',
      'let s = 0;\nfor (let k = 0; k < (bar.isLast ? 1 : 2); k++) s += bar.ta.sma(bar.close + k, 4)\nreturn { v: s }',
      'let s = 0;\nfor (let k = 0; k < (bar.isLast ? 2 : 1); k++) s += bar.ta.sma(bar.close + k, 4)\nreturn { v: s }',
      'let s = 0;\nfor (let k = 0; k < (bar.index === 9 ? 2 : 1); k++) s += bar.ta.sma(bar.close + k, 4)\nreturn { v: s }']) {
      let err = null
      try { run(body) } catch (e) { err = e }
      expect(err?.code).toBe('script:helper-value')
      expect(err.message).toMatch(/bar\.ta\.sma \(line 2\).*bar\.set\('x', value\)/)
    }
  })

  it('⛔ a helper under another name has no place to go by: refused for a value, unchanged for a name', () => {
    const body = (a) => `const avg = bar.ta.sma; return { v: avg(${a}, 5) }`
    expect(() => run(body('bar.close'))).toThrow(/through another name.*bar\.ta\.sma/)
    expect(run(body("'close'"))).toEqual(run("return { v: bar.ta.sma('close', 5) }"))
    expect(run('const t = bar.ta; return { v: t.sma(bar.close, 5) }')).toEqual(run("return { v: bar.ta.sma('close', 5) }"))
  })

  it('a cross in one side of an if remembers its own last pair, with no id', () => {
    const F = "const f = bar.ta.sma('close', 5), s = bar.ta.sma('close', 20);"
    const got = run(`${F} if (bar.index % 2) bar.ta.crossover(bar.close, bar.open); return { v: bar.ta.crossover(f, s) ? 1 : 0 }`)
    expect(got).toEqual(run(`${F} return { v: bar.ta.crossover(f, s) ? 1 : 0 }`))
    expect(got.filter((v) => v === 1).length).toBeGreaterThan(0)
  })
})

describe('the program text', () => {
  it('⛔ CONTROL: a program whose helpers are handed names is evaluated exactly as written', () => {
    for (const s of ["indicator({ compute(bar) { return { a: bar.ta.sma('close', 20), b: bar.past(\"high\", 1), c: bar.ta.atr(14) } } })",
      "bar.ta.valuewhen('ev', 'high', 1); bar.ta.crossover(a, b); my.range(1, 2) // bar.ta.sma(bar.close, 5)", 'deepvue(function () { bar.ta.sma(bar.close, 5) })']) {
      expect(sited(s.replace('my.range(1, 2)', ''))).toBe(s.replace('my.range(1, 2)', ''))
    }
  })

  it('strings, comments, templates and regular expressions are left alone; a call inside a template is not', () => {
    const src = ["const a = 'x.sma(y, 1)', b = \"x.sma(y, 1)\" // x.sma(y, 1)", '/* x.sma(y, 1)', ' */ const r = /[/"]x\\.sma(y, 1)/.test(b), h = 4 / 2 / 1',
      'const t = `x.sma(y, 1) ${bar.ta.sma(bar.close, 5) + `${ { q: 1 }.q }`} x.sma(y, 1)`', 'bar.ta', '  .ema(q, 3); bar.ta?.rma(q, 3); z.sma2(1)'].join('\n')
    const out = sited(src)
    expect(out.split('\n').length).toBe(src.split('\n').length)
    expect(out.match(/__site\(/g).length).toBe(3)
    expect(out.replace(/(\?\.)?\[__site\("(\w+)"[^\]]*\)\]/g, (m, opt, name) => (opt ? '?.' : '.') + name).replace('.\n', '\n')).toBe(src.replace('  .ema', '  .ema'))
    expect(out).toContain('${bar.ta[__site("sma","4:0",bar,"close","#")](bar.close, 5)')
  })

  it("an object of the program's own with a method of the same name keeps it", () => {
    expect(run('const my = { sum: (a, b) => a + b }; return { v: bar.ta.sma(my.sum(bar.close, 1), 5) }'))
      .toEqual(run("bar.set('x', bar.close + 1); return { v: bar.ta.sma('x', 5) }"))
  })

  it('an error still names its own line', () => {
    expect(() => run('const a = bar.ta.sma(bar.close, 5)\nconst b = 1\nreturn { v: nope.x }')).toThrow(/nope.*line 3/)
  })
})
