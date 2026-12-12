// (2026-12-12, lane V) A new line starts out drawn for what it is; a stored or styled one is left alone.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { applyPatch } from './applyPatch'
import { changesOnlyOnHigherClose, signIsTheReading, OSCILLATOR_LINES } from './houseLines'
import { getDefinition } from '../../engine/nativeRegistry'
import { planBindings } from '../../engine/pool.js'
import { setInstanceGuideLines } from '../../engine/instanceControls'
import { outputTypeOf } from '../../engine/outputType'

const t = (src) => { const p = parseFormula(src); if (!p.ast && !p.tree) throw new Error(`${src}: ${JSON.stringify(p)}`); return p.ast || p.tree }
const build = (outputs, more = [], placement = 'pane', base = null) => {
  const ops = base ? more : [{ op: 'create', name: 'X', placement, outputs: outputs.map(([key, src, o]) => ({ key, label: key, tree: t(src), ...o })) }, ...more]
  const r = applyPatch(base, { contract: 'uct.authoring.patch/1', baseRevision: 0, ops }, {})
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  return r
}
const linesOf = (r) => (r.definition.plots.find((p) => p.style === 'hlines') || { levels: null }).levels
const styleOf = (r, key) => r.definition.plots.find((p) => p.key === key).style

describe('0 is drawn only where the sign is the reading', () => {
  it.each(['ema(close, 12) - ema(close, 26)', '(close / close[10] - 1) * 100', 'close / close[10] * 100 - 100', 'sma(close - close[5], 3)',
    'rsi(close, 14) - 50', 'rsi(close, 14) - sma(rsi(close, 14), 9)', '(close - sma(close, 50)) / atr(14)', 'change(close)',
    '(exp(cum(nz(ln(open / close[1]), 0))) - 1) * 100'])('%s', (src) => expect(signIsTheReading(t(src))).toBe(true))
  it.each(['close', 'close / sma(close, 50)', 'close - 2 * atr(14)', 'sma(close, 20) + 2 * stdev(close, 20)', 'rsi(close, 14)', '100 - rsi(close, 14)',
    'volume / sma(volume, 50)', 'high - 1', 'close - volume', 'abs(close - open)'])('not %s', (src) => expect(signIsTheReading(t(src))).toBe(false))
})

describe('a new pane', () => {
  it('of a momentum gets a line at 0, said in the reply', () => {
    const r = build([['m', '(close / close[10] - 1) * 100']])
    expect(linesOf(r)).toEqual([0])
    expect(JSON.stringify(r)).toMatch(/with a line at 0/)
  })
  it('of an RSI, or a stochastic and its average, gets the usual lines', () => {
    expect(linesOf(build([['r', 'rsi(close, 14)']]))).toEqual([70, 50, 30])
    expect(linesOf(build([['k', 'stoch(high, low, close, 14)'], ['d', 'sma(stoch(high, low, close, 14), 3)']]))).toEqual([80, 20])
  })
  it('keeps what the patch said, and adds none to mixed lines, to its own thresholds, to the price chart or under a histogram', () => {
    expect(linesOf(build([['r', 'rsi(close, 14)']], [{ op: 'set_levels', values: [60, 40] }]))).toEqual([60, 40])
    expect(linesOf(build([['r', 'rsi(close, 14)']], [{ op: 'set_levels', values: [] }]))).toBeNull()
    expect(linesOf(build([['r', 'rsi(close, 14)'], ['m', 'change(close)']]))).toBeNull()
    expect(linesOf(build([['r', 'rsi(close, 14)'], ['low', 'rsi(close, 14) < 25', { hidden: true }]]))).toBeNull()
    expect(linesOf(build([['m', 'change(close)']], [], 'price'))).toBeNull()
    expect(linesOf(build([['m', 'change(close)']], [{ op: 'set_style', output: 'm', style: 'histogram' }]))).toBeNull()
  })
  it('an indicator already made is not given any by an edit', () => {
    const made = build([['m', 'change(close)']], [{ op: 'set_levels', values: [] }]).definition
    expect(linesOf(build(null, [{ op: 'set_style', output: 'm', color: '#ff0000' }], 'pane', made))).toBeNull()
  })
})

describe('a value of a higher timeframe', () => {
  it('is steps where nothing else moves it', () => {
    expect(changesOnlyOnHigherClose(t("tf(sma(close, 10), 'W') * 1.02"))).toBe(true)
    expect(changesOnlyOnHigherClose(t("sma(tf(close, 'W'), 5)"))).toBe(false)
    expect(changesOnlyOnHigherClose(t("close - tf(close, 'W')"))).toBe(false)
    expect(changesOnlyOnHigherClose(t('50 * 2'))).toBe(false)
  })
  it('a new line starts as steps; one the patch styled, and one already made, stay as they are', () => {
    expect(styleOf(build([['w', "tf(sma(close, 10), 'W')"], ['d', 'sma(close, 10)']], [], 'price'), 'w')).toBe('stepline')
    expect(styleOf(build([['w', "tf(sma(close, 10), 'W')"], ['d', 'sma(close, 10)']], [], 'price'), 'd')).toBe('line')
    const asked = build([['w', "tf(sma(close, 10), 'W')"]], [{ op: 'set_style', output: 'w', style: 'line' }], 'price')
    expect(styleOf(asked, 'w')).toBe('line')
    const edited = build(null, [{ op: 'set_style', output: 'w', color: '#ff0000' }], 'price', asked.definition)
    expect(styleOf(edited, 'w')).toBe('line')
  })
})

describe("the usual lines are UCT's own", () => {
  it.each([['rsi', 'rsi'], ['stoch', 'stoch'], ['mfi', 'mfi'], ['cci', 'cci'], ['williamsR', 'williamsR']])('%s', (fn, id) => {
    const own = getDefinition(id).plots.filter((p) => p.style === 'hlines').flatMap((p) => p.levels).sort((a, b) => b - a)
    expect(OSCILLATOR_LINES[fn]).toEqual(own)
  })
})

describe('an added line is the member\'s to take away, and is no signal', () => {
  const def = { ...build([['r', 'rsi(close, 14)']]).definition, id: 'u_0000000000bb' }
  const inst = { instanceId: 'i', defId: def.id, inputs: {} }
  const guidesOf = (i) => planBindings([i], () => def, new Map()).bind.flatMap((b) => b.guides || [])
  it('"Guide lines" in its settings takes them off and puts them back', () => {
    expect(guidesOf(inst).flatMap((g) => g.levels)).toEqual([70, 50, 30])
    const cs = { indicatorInstances: [inst] }
    const off = setInstanceGuideLines(cs, 'i', false)
    expect(guidesOf(off.indicatorInstances[0])).toEqual([])
    expect(setInstanceGuideLines(off, 'i', true)).toEqual(cs)
  })
  it('no output, so nothing an alert, a scan or a source list can pick', () => {
    expect(def.compute.trees ? Object.keys(def.compute.trees) : []).not.toContain('levels')
    expect(outputTypeOf(def, 'levels').type).not.toBe('series')
    expect(outputTypeOf(def, 'levels').type).not.toBe('condition')
  })
  it('levels asked for later replace them', () => {
    expect(linesOf(build(null, [{ op: 'set_levels', values: [60] }], 'pane', build([['r', 'rsi(close, 14)']]).definition))).toEqual([60])
  })
})
