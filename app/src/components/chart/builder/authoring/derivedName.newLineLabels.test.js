// ⭐⭐ (2026-12-11, dev set A, fix lane U) THE ASSISTANT'S LABEL FOR A NEW LINE, ON EVERY TURN.
// Graded on dev set A: a line added in a follow-up read as its formula ("High above previous Highest 30 (High)" for
// "Pivot trade-through", "Value when 500 (Close crosses above SMA 200)" for "Last 200 reclaim price"), a last-bar
// marker read "Islast", and two lines both read "Daily". The engine now asks `keepNewLabel` of every line a patch ADDS.
// Each rule has its control: a readable, distinct derived label still follows the maths ("EMA 20" -> "EMA 50").
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { applyDerivedNaming, namingSnapshot } from './derivedName'
import { keepNewLabel, wordsLabel, humanLabel, humanName, derivedIsReadable } from './readableName'

const P = (s) => { const r = parseFormula(s); if (!r.ok) throw new Error(`${s}: ${r.error}`); return r.ast }
const row = (key, src, label, extra = {}) => ({ key, label, ast: P(src), style: 'line', ...extra })
const NONE = { renamedDefinition: false, renamedOutputs: new Set() }

/** `model` after a follow-up that ADDS `added` (rows), the naming rule applied as runOps applies it. */
function addLines(model, ...added) {
  const before = namingSnapshot(model)
  model.rows.push(...added)
  applyDerivedNaming(model, before, NONE)
  return model
}
const labelOf = (model, key) => model.rows.find((r) => r.key === key).label

describe('a line added in a follow-up keeps the assistant label over an unreadable derived one', () => {
  it('⭐ alerts-001: a hidden intraday-cross output keeps "Pivot trade-through"', () => {
    const model = { name: 'Pivot breakout on volume', scanKey: 'pivot',
      rows: [row('pivot', 'highest(high, 30)[1]', '30-bar pivot'), row('sig', 'close > highest(high, 30)[1]', 'Pivot breakout')] }
    addLines(model, row('intra', 'high > highest(high, 30)[1]', 'Pivot trade-through', { hidden: true }))
    expect(labelOf(model, 'intra')).toBe('Pivot trade-through')
  })

  it('⭐ event_memory-006: "Last 200 reclaim price" over "Value when 500 (Close crosses above SMA 200)"', () => {
    const model = { name: '50-Day MA Reclaim Level', scanKey: 'ma', rows: [row('ma', 'sma(close, 50)', '')] }
    addLines(model, row('px', 'valuewhen(crossover(close, sma(close, 200)), close, 0)', 'Last 200 reclaim price'))
    expect(labelOf(model, 'px')).toBe('Last 200 reclaim price')
  })

  it('⭐ long_conversation-004: a last-bar marker keeps "Newest bar", never "Islast"', () => {
    const model = { name: 'SMA 200', scanKey: 'sma', rows: [row('sma', 'sma(close, 200)', '')] }
    addLines(model, row('newest', 'islast', 'Newest bar', { hidden: true }))
    expect(labelOf(model, 'newest')).toBe('Newest bar')
  })

  it('⭐ multi_timeframe-003: a new line whose derived label another line already reads keeps its own', () => {
    const model = { name: 'Trend alignment', scanKey: 'd',
      rows: [row('d', 'close > ema(close, 21)', 'Daily', { hidden: true }), row('w', 'close > ema(close, 34)', 'Weekly', { hidden: true })] }
    // the row's derived label is forced equal to an existing line's label: "SMA 50" beside a line already called "SMA 50"
    model.rows[1].label = 'SMA 50'
    addLines(model, row('d50', 'sma(close, 50)', 'Daily 50 SMA'))
    expect(labelOf(model, 'd50')).toBe('Daily 50 SMA')
  })

  it('⭐ alerts-002: a plain sentence of the request beats a longer sentence of the formula', () => {
    const model = { name: '50-Day SMA Break', scanKey: 'ma', rows: [row('ma', 'sma(close, 50)', '')] }
    addLines(model, row('sig', 'crossunder(close, sma(close, 50)) && volume > sma(volume, 50)', 'Close crosses below 50 SMA on volume'))
    expect(labelOf(model, 'sig')).toBe('Close crosses below 50 SMA on volume')
  })

  it('CONTROL: a readable, distinct derived label still wins ("EMA 50" over the assistant\'s "Slow line")', () => {
    const model = { name: 'EMA 20', scanKey: 'a', rows: [row('a', 'ema(close, 20)', '')] }
    addLines(model, row('b', 'ema(close, 50)', 'Slow line'))
    expect(labelOf(model, 'b')).toBe('EMA 50')
  })

  it('CONTROL: a formula-shaped assistant label is not kept', () => {
    const model = { name: 'EMA 20', scanKey: 'a', rows: [row('a', 'ema(close, 20)', '')] }
    addLines(model, row('b', 'high > highest(high, 30)[1]', 'high > highest(high,30)'))
    expect(labelOf(model, 'b')).toBe('High above previous Highest 30 (High)')
  })

  it('CONTROL: a line that is not new keeps following the auto rule (its derived label after a maths edit)', () => {
    const model = { name: 'EMA 20', scanKey: 'a', rows: [row('a', 'ema(close, 20)', ''), row('b', 'ema(close, 50)', 'EMA 50')] }
    const before = namingSnapshot(model)
    model.rows[1].ast = P('ema(close, 100)')
    applyDerivedNaming(model, before, NONE)
    expect(labelOf(model, 'b')).toBe('EMA 100')
  })
})

describe('the pieces (pure)', () => {
  it('a bracketed qualifier is part of a name or label; a call is not', () => {
    expect(humanLabel('RS line (vs SPY)')).toBe('RS line (vs SPY)')
    expect(humanLabel('Extension (ATRs)')).toBe('Extension (ATRs)')
    expect(humanName('Day-of-Week Stats (2 Years)')).toBe('Day-of-Week Stats (2 Years)')
    expect(humanLabel('sum(close, 5)')).toBeNull()
    expect(humanLabel('EMA (close, 5)')).toBeNull()
    expect(humanName('Trend (close > ema)')).toBeNull()
  })

  it('an engine identifier read as a word is not a readable derived name', () => {
    expect(derivedIsReadable('Islast')).toBe(false)
    expect(derivedIsReadable('Dayofweek above 2')).toBe(false)
    expect(derivedIsReadable('Close')).toBe(true)
    expect(derivedIsReadable('Island reversal')).toBe(true)
  })

  it('wordsLabel refuses formula syntax and long text', () => {
    expect(wordsLabel('Close crosses below 50 SMA on volume')).toBe('Close crosses below 50 SMA on volume')
    expect(wordsLabel('close > sma(close, 50)')).toBeNull()
    expect(wordsLabel('MACD minus signal line')).toBeNull()      // arithmetic said in words is still a formula
    expect(wordsLabel('Ratio (close)')).toBeNull()
    expect(wordsLabel('a'.repeat(49))).toBeNull()
    expect(wordsLabel('one two three four five six seven eight nine')).toBeNull()
  })

  it('keepNewLabel: readable+distinct derived wins; not distinct keeps a words label; shorter sentence only', () => {
    expect(keepNewLabel('Slow line', 'EMA 50')).toBe(false)
    expect(keepNewLabel('Slow line', 'EMA 50', { distinct: false })).toBe(true)
    expect(keepNewLabel('Close crosses below the 50 SMA', 'Close crosses below SMA 50 and Volume above SMA 50 (Volume)')).toBe(true)
    // a plain sentence LONGER than an unreadable derived one is not kept
    expect(keepNewLabel('Close crosses below the fifty day simple average', 'Close crosses below SMA 50 (Volume)')).toBe(false)
  })
})
