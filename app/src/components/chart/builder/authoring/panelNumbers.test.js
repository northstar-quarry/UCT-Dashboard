// ⭐⭐ (2026-12-12, fix lane U) A number changed in the chart's panel draws exactly what changing it in Create Indicator draws.
import { describe, it, expect } from 'vitest'
import { applyTurn, openAuthoringState, applyPatch } from './index'
import { stableJson } from './model'
import { settingsOf, settingPatch } from './derivedSettings'
import { panelNumbers } from './panelNumbers'
import { specializeNumbers, withNumbers, withLevelNumbers, nameAtNumbers } from '../../engine/numberSettings'
import { parseFormula } from '../../engine/ast/parse'

const G = { tf: 'D', symbol: 'AAPL' }
const P = (s) => { const r = parseFormula(s); if (!r.ok) throw new Error(`${s}: ${r.error}`); return r.ast }
const build = (outputs, ...ops) => {
  const r = applyPatch(null, { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops: [{ op: 'create', name: 'x', placement: 'pane',
    outputs: Object.entries(outputs).map(([key, f]) => ({ key, tree: P(f) })) }, ...ops] }, { gateCtx: G })
  expect(r.status, JSON.stringify(r.errors)).toBe('applied')
  return { ...r.definition, id: 'u_0000000000aa', version: 1 }
}
const at = (def, numbers) => specializeNumbers(def, withNumbers({ instanceId: 'a', inputs: {}, numbers }).inputs)
const treesOf = (d) => stableJson(d.compute.trees || d.compute.ast)
const moved = (n) => (n.whole || Number.isInteger(n.value) ? n.value + 3 : n.value * 1.5)
/** Every number of `def`: [name, same as Create Indicator?]. A band's shared number is several of its settings, set in turn. */
function compare(def) {
  return panelNumbers(def).filter((n) => !n.id.startsWith('n:')).map((n) => {
    const v = moved(n)
    let state = openAuthoringState(def, { defId: def.id, version: 1 })
    for (const s of settingsOf(def).filter((x) => x.slots.every((id) => n.slots.includes(id)))) {
      const patch = settingPatch(state, settingsOf(state.working).find((x) => x.id === s.id), v)
      const turn = patch && applyTurn(state, patch, { gateCtx: G })
      if (!turn || turn.result.status !== 'applied') return [n.name, 'refused there']
      state = turn.state
    }
    const numbers = n.write(v)
    return [n.name, numbers !== null && treesOf(at(def, numbers)) === treesOf(state.working) && n.read(numbers) === v]
  })
}

describe('the numbers of a formula, on one chart', () => {
  it('⭐ MACD: 12, 26 and 9 are named, and each writes the tree Create Indicator writes', () => {
    const d = build({ m: 'macd(close, 12, 26)', s: 'ema(macd(close, 12, 26), 9)', h: 'macd(close, 12, 26) - ema(macd(close, 12, 26), 9)' })
    expect(panelNumbers(d).map((n) => [n.name, n.value])).toEqual([['MACD fast length', 12], ['MACD slow length', 26], ['EMA length of MACD', 9]])
    expect(compare(d).map((x) => x[1])).toEqual([true, true, true])
  })

  it('⭐ one lookback is one setting: the highest, the lowest, the sum and "N bars ago" of one window move together; an average does not', () => {
    const d = build({ p: '(close - lowest(low, 252)) / (highest(high, 252) - lowest(low, 252)) * 100', e: 'ema(close, 252)', b: 'close / close[252]', t: 'close[1] + close[2]' })
    expect(panelNumbers(d).map((n) => [n.name, n.value]).filter(([, v]) => v === 252)).toEqual([['Lookback', 252], ['EMA length', 252]])
    const look = panelNumbers(d).find((n) => n.name === 'Lookback')
    const trees = treesOf(at(d, look.write(60)))
    expect(trees.match(/"value":60/g) || []).toHaveLength(4)
    expect(trees).toContain('"value":252')                          // the average keeps its own
    expect(compare(d).every((x) => x[1] === true)).toBe(true)
  })
  it('⭐ one level is one setting: tested above, crossed either way, and drawn', () => {
    const d = build({ r: 'rsi(close, 14)', a: 'rsi(close, 14) > 70', x: 'crossOver(rsi(close, 14), 70)', y: 'crossUnder(rsi(close, 14), 30)' }, { op: 'set_levels', values: [70, 50, 30] })
    expect(panelNumbers(d).map((n) => [n.name, n.value])).toEqual([['RSI length', 14], ['RSI 14 level', 70], ['RSI 14 crosses below', 30], ['Guide level 1', 70], ['Guide level 2', 50], ['Guide level 3', 30]])
    const numbers = panelNumbers(d)[1].write(80)
    expect(withLevelNumbers(d.plots.find((p) => p.style === 'hlines'), numbers).levels).toEqual([80, 50, 30])
    expect(panelNumbers(d)[1].read(numbers)).toBe(80)
    expect(panelNumbers(d)[1].write(70)).toEqual({})
    expect(panelNumbers(d)[3].read(numbers)).toBe(80)                                                    // the line's own box shows where it went
    expect(withLevelNumbers(d.plots.find((p) => p.style === 'hlines'), panelNumbers(d)[3].write(75)).levels).toEqual([75, 50, 30])
    expect(treesOf(at(d, panelNumbers(d)[3].write(75)))).toBe(treesOf(d))                                // and moves the line alone
    expect(panelNumbers(build({ r: 'rsi(close, 14)', x: 'crossOver(rsi(close, 14), 50)', y: 'crossUnder(rsi(close, 14), 50)' })).map((n) => n.name)).toEqual(['RSI length', 'RSI 14 crosses'])
  })
  it('⭐ a slope has one length: the regression read twice, and the same number multiplied in', () => {
    const d = build({ s: '9 * (linreg(close, 9) - linreg(close, 9, 1))', l: 'linreg(close, 9)' })
    expect(panelNumbers(d).map((n) => [n.name, n.value, n.min])).toEqual([['Slope over (bars)', 9, 2], ['Least Squares Moving Average: Length', 9, 2]])
    expect(compare(d).map((x) => x[1])).toEqual([true, true])
    expect(panelNumbers(d)[0].write(1)).toBeNull()
    expect(panelNumbers(d)[0].refusal(1)).toMatch(/at least 2/)
    // ten times a nine-bar slope keeps its own multiple
    expect(panelNumbers(build({ s: '10 * (linreg(close, 9) - linreg(close, 9, 1))' })).map((n) => n.value)).toEqual([10, 9])
  })

  it('a line that is one function lends its name; one series read now and a bar ago has one length', () => {
    const d = build({ m: 'macd(close, 12, 26)', s: 'ema(macd(close, 12, 26), 9)' }, { op: 'rename_output', output: 's', label: 'Signal' })
    expect(panelNumbers(d).map((n) => n.name)).toEqual(['MACD fast length', 'MACD slow length', 'Signal length'])
    const cut = build({ r: 'rsi(close, 14)' }, { op: 'rename_definition', name: 'RSI with Alerts' })
    expect([cut.plots[0].label, panelNumbers(cut)[0].name]).toEqual(['RSI with', 'RSI length'])
    const k = build({ v: 'linreg(rsi(close, 14), 9, 0) + linreg(rsi(close, 14), 9, 1)' })
    expect(panelNumbers(k).filter((n) => n.value === 9).map((n) => n.name)).toEqual(['Linear regression length of RSI'])
    expect(compare(k).every((x) => x[1] === true)).toBe(true)
  })

  it('⭐ a function stored as its arithmetic moves as one number', () => {
    const d = build({ v: 'linreg(close, 50, 0)' })
    const [n] = panelNumbers(d)
    expect(n.value).toBe(50)
    expect(Object.keys(n.write(20)).length).toBeGreaterThan(1)
    expect(compare(d).every((x) => x[1] === true)).toBe(true)
  })

  it('an alert level, a guide level, a multiple and a negative threshold', () => {
    const d = build({ r: 'rsi(close, 14)', a: 'crossOver(rsi(close, 14), 50)', b: 'close - sma(close, 5) <= -3', c: 'volume > 1.5 * sma(volume, 50)' }, { op: 'set_levels', values: [70, 0, 30] })
    expect(panelNumbers(d).map((n) => [n.name, n.value])).toEqual([
      ['RSI length', 14], ['RSI 14 crosses above', 50], ['SMA length', 5], ['Close minus SMA 5 at or below', -3], ['Multiple of SMA 50 (Volume)', 1.5], ['Volume SMA length', 50],
      ['Guide level 1', 70], ['Guide level 2', 30]])
    expect(compare(d).filter((x) => x[1] !== true)).toEqual([])
    const neg = panelNumbers(d).find((n) => n.value === -3)
    expect(neg.read(neg.write(-4))).toBe(-4)
    expect(neg.write(4)).toBeNull()
    const lv = panelNumbers(d).find((n) => n.name === 'Guide level 1')
    const guide = d.plots.find((p) => p.style === 'hlines')
    expect(withLevelNumbers(guide, lv.write(75)).levels).toEqual([75, 0, 30])
  })

  it('the lines of one band share their length and multiple; how a formula is written is not offered', () => {
    const d = build({ u: 'bbUpper(close, 20, 2)', l: 'bbLower(close, 20, 2)', z: 'sma(close, 5) > 0 ? 1 : 0', w: 'valuewhen(close > open, close, 300) * 1000' })
    expect(panelNumbers(d).map((n) => [n.name, n.value])).toEqual([['Bollinger length', 20], ['Bollinger multiple', 2], ['SMA length', 5]])
    expect(compare(d).map((x) => x[1])).toEqual([true, true, true])
  })

  it('⛔ an indicator edited since keeps its own numbers: a change never half applies', () => {
    const d = build({ r: 'rsi(close, 14)', a: 'rsi(close, 14) > 70' })
    const n = panelNumbers(d)[0]
    const edited = build({ r: 'rsi(close, 14)', a: 'rsi(close, 21) > 70' })
    expect(at(edited, n.write(9))).toBe(edited)
    expect(at(d, n.write(9))).not.toBe(d)
    expect(at(d, {})).toBe(d)
    expect(at(d, { 'n:r#1=14': 'x', nonsense: 3 })).toBe(d)
  })

  it('the stored document is never written, and putting a number back removes the change', () => {
    const d = build({ r: 'rsi(close, 14)' })
    const before = stableJson(d)
    at(d, panelNumbers(d)[0].write(30))
    expect(stableJson(d)).toBe(before)
    expect(panelNumbers(d)[0].write(14)).toEqual({})
    expect(panelNumbers(d)[0].write(0)).toBeNull()
  })

  it('a name says the number drawn; one it cannot tell apart is left', () => {
    expect(nameAtNumbers('RSI 14', { 'n:r#1=14': 21 })).toBe('RSI 21')
    expect(nameAtNumbers('EMA 9 · EMA 9 (MACD)', { 'n:a#1=9': 5, 'n:b#1=9': 7 })).toBe('EMA 9 · EMA 9 (MACD)')
    expect(nameAtNumbers('RSI 14', {})).toBe('RSI 14')
    expect(nameAtNumbers('ATR 1.14', { 'n:r#1=14': 21 })).toBe('ATR 1.14')
  })
})

describe('a setting is named in plain words, without the numbers of its other rows', () => {
  it('a lookback over a study, and a multiple of an earlier close', () => {
    const d = build({ a: 'atr(high, low, close, 14) <= lowest(atr(high, low, close, 14), 50) && close > close[1] * 1.05' })
    const names = panelNumbers(d).map((n) => [n.name, n.value])
    expect(names).toContainEqual(['Lookback for lowest ATR', 50])
    expect(names.find(([, v]) => v === 1.05)[0]).toMatch(/^Multiple of /)
    expect(JSON.stringify(names)).not.toMatch(/High, Low|ATR 14/)
  })
  it('a lookback over price itself is the function\'s own', () => {
    expect(panelNumbers(build({ h: 'close > highest(high, 20)[1]' })).map((n) => n.name)).toContain('Highest lookback')
  })
})

// ⭐ (2026-12-21, set N N086 x6: "the entry buffer is named 'Entry number'") the fallback name said nothing about the number.
describe('a number added to a reading, or taken from it, is named for the reading it moves', () => {
  const names = (d) => panelNumbers(d).map((n) => [n.name, n.value])
  const label = (output, text) => ({ op: 'rename_output', output, label: text })
  it('⭐ THE CASE: yesterday\'s high plus a cent, read by two lines, is one number named for the high', () => {
    const d = build({ entry: 'high[1] + 0.01', stop: 'low[1]', rps: '(high[1] + 0.01) - low[1]' }, label('entry', 'Entry'), label('stop', 'Stop'), label('rps', 'Risk / share'))
    expect(names(d)).toEqual([['Added to previous High', 0.01]])
    expect(compare(d)).toEqual([['Added to previous High', true]])
  })
  it('added to a study, and taken from a price: the study is said without its own number', () => {
    expect(names(build({ a: 'rsi(close, 14) + 5' }))).toEqual([['RSI length', 14], ['Added to RSI', 5]])
    expect(names(build({ a: 'close - 0.5' }))).toEqual([['Subtracted from Close', 0.5]])
    expect(names(build({ a: '(close + 3) * volume' }))).toEqual([['Added to Close', 3]])
  })
  it('two lines that add to the same reading are told apart by their line', () => {
    const d = build({ a: 'high[1] + 0.01', b: 'high[1] + 0.05' }, label('a', 'Entry'), label('b', 'Target'))
    expect(names(d)).toEqual([['Added to previous High (Entry)', 0.01], ['Added to previous High (Target)', 0.05]])
  })
  it('⛔ CONTROLS: what the rule does not reach keeps the name it had', () => {
    // a reading taken FROM the number is not "subtracted from" anything
    expect(names(build({ a: '25 - close' }, label('a', 'Flip')))).toEqual([['Flip number', 25]])
    // a reading that can only be said with another row's number: no name that would go stale
    const band = names(build({ a: 'sma(close, 50) * 1.02 + 0.5' }))
    expect(band.find(([, v]) => v === 0.5)[0]).toMatch(/ number$/)
    expect(JSON.stringify(band)).not.toMatch(/Added to/)
    // a multiple and a divisor keep their own words
    expect(names(build({ a: 'close * 1.5' }))[0][0]).toMatch(/^Multiple of /)
    expect(names(build({ a: 'volume / 7' }))[0][0]).toMatch(/ divided by$/)
    // a level a reading is tested against is still a level
    expect(names(build({ a: 'rsi(close, 14) > 70' })).find(([, v]) => v === 70)[0]).not.toMatch(/Added|Subtracted/)
  })
})

describe('a reading too long to say, in a line with no name of its own', () => {
  const RANGE = '(close - lowest(low, 252)) / (highest(high, 252) - lowest(low, 252)) * 100'
  it('⚰️ the average of it still shows its length, and its lookback: one number that cannot be worded never hides the rest', () => {
    const d = build({ p: `ema(${RANGE}, 5)` })
    const bare = { ...d, plots: d.plots.map(({ label: _l, ...p }) => p) }
    expect(panelNumbers(bare).map((n) => [n.name, n.value])).toEqual([['Lookback', 252], ['EMA length', 5]])
    expect(compare(bare).map((x) => x[1])).toEqual([true, true])
  })
})
