// app/src/components/chart/builder/editor/jsErrorHint.test.js
import { describe, expect, it } from 'vitest'
import { unknownCallHint, nextStepHint, NO_OUTPUTS_HINT } from './jsErrorHint'
import { checkJs } from '../authoring/jsScriptAnswer'
import { readError } from '../authoring/handEdit'
import crossContext from '../authoring/crossContext.json'
import '../../engine/jsLane/install.js'

const MAX_OTHER = crossContext.maxOtherSymbols

const src = (line) => ['indicator({', '  compute(bar) {', `    ${line}`, '  } })'].join('\n')
const err = (line = 3, message = 'TypeError: not a function, line 3') => ({ message, line })

describe('a call the lane does not have', () => {
  it('is named, with the nearest helper the lane does have', () => {
    expect(unknownCallHint(err(), src("const a = bar.ta.smaa('close', 20)"))).toBe('bar.ta.smaa is not something a program can call. Did you mean bar.ta.sma?')
    expect(unknownCallHint(err(), src("const a = bar.pasts('close', 1)"))).toBe('bar.pasts is not something a program can call. Did you mean bar.past?')
  })
  it('with nothing near it, the member is pointed at the list', () => {
    expect(unknownCallHint(err(), src('const a = bar.ta.qqqqqqqq(3)'))).toBe('bar.ta.qqqqqqqq is not something a program can call. Type bar.ta. to see what it can.')
  })
  it('the first unknown call on the line is the one named; a known call before it is passed over', () => {
    expect(unknownCallHint(err(), src("const a = bar.ta.sma('close', 5) + bar.ta.emaa('close', 5)"))).toContain('bar.ta.emaa')
  })
  it('a value of bar called as a function is named too', () => {
    expect(unknownCallHint(err(), src('const a = bar.close(1)'))).toContain('bar.close is not something a program can call')
  })
  it('⛔ no hint for another error, a line with only known calls, no line, or a line past the end', () => {
    expect(unknownCallHint(err(3, 'ReferenceError: x is not defined, line 3'), src('const a = bar.ta.smaa(1)'))).toBe('')
    expect(unknownCallHint(err(), src("const a = bar.ta.sma('close', 5); other()"))).toBe('')
    expect(unknownCallHint({ message: 'TypeError: not a function', line: null }, src('bar.ta.smaa(1)'))).toBe('')
    expect(unknownCallHint(err(99), src('bar.ta.smaa(1)'))).toBe('')
    expect(unknownCallHint(null, '')).toBe('')
  })
})

// ⭐ (2026-12-29) THE NEXT STEP FOR A REFUSAL THAT HAS ONE, read off the REAL sandbox's own sentences (`checkJs`, the
// check the Code tab runs): a reworded sentence turns these red instead of silently losing the hint.
describe('the next step for a refusal that has one', () => {
  const BARS = Array.from({ length: 40 }, (_, i) => ({ t: new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10), o: 10, h: 11, l: 9, c: 10 + i / 10, v: 100 }))
  const program = (head, body) => `indicator({\n  name: 'P', pane: 'own',${head}\n  compute(bar) {\n    ${body}\n  },\n})`
  const said = async (source) => {
    const r = await checkJs(source, { bars: BARS, symbol: 'AAPL' })
    expect(r.ok, JSON.stringify(r)).toBe(false)
    const read = readError(r.error)
    return { read, hint: nextStepHint(read, source) }
  }

  it('⭐ a program that only draws is told the output it still needs: outputs left out, and outputs left empty', async () => {
    const draws = "bar.table('t', 'top_right', [['Close', String(bar.close)]]); return {}"
    expect((await said(program('', draws))).hint).toBe(NO_OUTPUTS_HINT)
    expect((await said(program('\n  outputs: {},', draws))).hint).toBe(NO_OUTPUTS_HINT)
    expect(NO_OUTPUTS_HINT).toContain("outputs: { v: { type: 'value' } }")
  })
  it('and that fix is one the sandbox takes: the same program with it runs', async () => {
    const fixed = program("\n  outputs: { v: { type: 'value' } },", "bar.table('t', 'top_right', [['Close', String(bar.close)]]); return { v: bar.close }")
    expect((await checkJs(fixed, { bars: BARS, symbol: 'AAPL' })).ok).toBe(true)
  })
  it('another symbol that is not declared: the whole list where there is none, the name where there is one', async () => {
    const outs = "\n  outputs: { v: { type: 'line' } },"
    expect((await said(program(outs, "return { v: bar.symbol('QQQ', 'close') }"))).hint)
      .toBe("Add symbols: ['QQQ'] to indicator({ ... }), beside its name and outputs.")
    expect((await said(program(`${outs}\n  symbols: ['SPY'],`, "return { v: bar.symbol('QQQ', 'close') }"))).hint)
      .toBe("Add 'QQQ' to the program's symbols list.")
  })
  it('a timeframe and a UCT data read that are not declared', async () => {
    const outs = "\n  outputs: { v: { type: 'line' } },"
    expect((await said(program(outs, "return { v: bar.tf('W', 'close') }"))).hint)
      .toBe("Add timeframes: ['W'] to indicator({ ... }), beside its name and outputs.")
    expect((await said(program(outs, "return { v: bar.data('CBOE:VVIX') }"))).hint)
      .toBe("Add data: ['CBOE:VVIX'] to indicator({ ... }), beside its name and outputs.")
  })
  it('⛔ a refused read loses its internal code and keeps its sentence', async () => {
    // one more than an indicator may read (`crossContext.json`), as plain tickers
    const many = Array.from({ length: MAX_OTHER + 1 }, (_, i) => `'A${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}'`).join(', ')
    const { read, hint } = await said(program(`\n  outputs: { v: { type: 'line' } },\n  symbols: [${many}],`, "return { v: bar.symbol('AAA', 'close') }"))
    expect(read.message.startsWith(`This indicator reads ${MAX_OTHER + 1} other symbols`)).toBe(true)
    expect(read.message).not.toMatch(/^[a-z-]+:[a-z-]+:/)
    expect(hint).toBe('')
  })
  it('⛔ CONTROLS: any other error has no next step; an error word with a colon is not taken for a code', async () => {
    const { read, hint } = await said(program("\n  outputs: { v: { type: 'line' } },", 'const x = null; return { v: x.close }'))
    expect(read.message).toMatch(/^TypeError: /)
    expect(hint).toBe('')
    expect(nextStepHint(null, '')).toBe('')
    expect(nextStepHint({ message: '', line: null }, '')).toBe('')
    expect(readError('ReferenceError: y is not defined, line 4')).toEqual({ message: 'ReferenceError: y is not defined, line 4', line: 4 })
  })
})

