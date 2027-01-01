// A price placed on the chart belongs to its ticker (tickerPrices.js). Through the real writer and the real Undo record.
import { describe, it, expect } from 'vitest'
import { priceKeysOf, pricesOn, pricesShared, refitPrices, storedPrices, TICKERS_KEPT } from './tickerPrices'
import { clearInstanceInputs, findInstance, refitInstances, setInstanceInput } from './engine/instanceControls'
import { applyUndo, recordOf } from './engine/indicatorHistory'
import { describeIndicatorChange } from './indicatorHistoryStore'
import { captureIndicatorTemplate } from './builder/indicatorTemplates'

const ID = 'u_a1b2c3d4e5f6'
const price = (key, label = key) => ({ key, label, type: 'float', step: 0.01, pick: 'price' })
const def = (inputs, kind = 'script') => ({ schemaVersion: 1, id: ID, version: 1, meta: { name: 'Plan' }, compute: { kind }, inputs, plots: [{ key: 'gap' }] })
const PLAN = def([price('entry'), price('stop'), { key: 'risk', label: 'Risk', type: 'float', default: 1 }])
const reg = (d) => ({ getDefinition: (id) => (id === ID ? d : null) })
const REG = reg(PLAN)
const bare = (extra = {}) => ({ chartType: 'candles', indicatorInstances: [{ instanceId: 'p', defId: ID, inputs: { risk: 2 }, hidden: false, ...extra }] })
const inputsOf = (cs) => findInstance(cs, 'p').inputs
const set = (cs, sym, key, value) => storedPrices(setInstanceInput(pricesOn(cs, sym), 'p', key, value, REG), sym)

describe('placed prices, by ticker', () => {
  it('TP1 one set on SPY is SPY’s: NVDA has none, then its own, and each comes back', () => {
    let cs = set(bare(), 'SPY', 'entry', 714.16)
    expect(findInstance(cs, 'p')).toEqual({ instanceId: 'p', defId: ID, inputs: { risk: 2 }, hidden: false, prices: { SPY: { entry: 714.16 } } })
    expect(inputsOf(pricesOn(cs, 'spy '))).toEqual({ risk: 2, entry: 714.16 })
    expect(inputsOf(pricesOn(cs, 'NVDA'))).toEqual({ risk: 2 })
    cs = set(cs, 'NVDA', 'entry', 180)
    cs = set(cs, 'SPY', 'stop', 700)
    expect(findInstance(cs, 'p').prices).toEqual({ NVDA: { entry: 180 }, SPY: { entry: 714.16, stop: 700 } })
    expect(inputsOf(cs)).toEqual({ risk: 2 })
  })

  it('TP2 another setting is one value on every ticker, and leaves the prices alone', () => {
    const cs = set(set(bare(), 'SPY', 'entry', 714.16), 'NVDA', 'risk', 5)
    expect(findInstance(cs, 'p')).toMatchObject({ inputs: { risk: 5 }, prices: { SPY: { entry: 714.16 } } })
    expect(inputsOf(pricesOn(cs, 'SPY'))).toEqual({ risk: 5, entry: 714.16 })
  })

  it('TP3 nothing to do is the same object; a save of what was read is the stored one again', () => {
    const plain = bare()
    expect(pricesOn(plain, 'SPY')).toBe(plain)
    expect(storedPrices(plain, 'SPY')).toBe(plain)
    const cs = set(bare(), 'SPY', 'entry', 714.16)
    const view = pricesOn(cs, 'SPY')
    expect(pricesOn(cs, 'SPY')).toBe(view)
    expect(pricesOn(cs, null)).toBe(cs)
    expect(storedPrices({ ...view, chartType: 'line' }, 'SPY').indicatorInstances).toBe(cs.indicatorInstances)
    expect(setInstanceInput(view, 'p', 'entry', 'high', REG)).toBe(view)
  })

  it('TP4 a window opened on SPY writes SPY’s price, whatever the chart shows when it saves', () => {
    const cs = set(bare(), 'SPY', 'entry', 714.16)
    const held = setInstanceInput(pricesOn(cs, 'SPY'), 'p', 'entry', 715, REG)
    expect(findInstance(storedPrices(held, 'NVDA'), 'p').prices).toEqual({ SPY: { entry: 715 } })
    expect(inputsOf(pricesOn(held, 'NVDA'))).toEqual({ risk: 2 })
  })

  it('TP5 cleared on one ticker, kept on the other; the last one leaves nothing behind', () => {
    let cs = set(set(bare(), 'SPY', 'entry', 714.16), 'NVDA', 'entry', 180)
    const clear = (c, sym) => storedPrices(clearInstanceInputs(pricesOn(c, sym), 'p', ['entry']), sym)
    cs = clear(cs, 'SPY')
    expect(findInstance(cs, 'p').prices).toEqual({ NVDA: { entry: 180 } })
    expect(clear(cs, 'SPY')).toEqual(cs)
    expect(findInstance(clear(cs, 'NVDA'), 'p')).toEqual(bare().indicatorInstances[0])
  })

  it('TP6 set where there is no ticker: on every ticker without its own, until one is set', () => {
    let cs = storedPrices(setInstanceInput(bare(), 'p', 'entry', 50, REG))
    expect(findInstance(cs, 'p')).toEqual({ instanceId: 'p', defId: ID, inputs: { risk: 2, entry: 50 }, hidden: false })
    expect(inputsOf(pricesOn(cs, 'NVDA')).entry).toBe(50)
    cs = set(cs, 'SPY', 'entry', 714.16)
    expect(findInstance(cs, 'p')).toMatchObject({ inputs: { risk: 2 }, prices: { SPY: { entry: 714.16 } } })
  })

  it('TP7 Undo puts back the ticker it was changed on, from a chart that shows another', () => {
    const before = set(set(bare(), 'SPY', 'entry', 714.16), 'NVDA', 'entry', 180)
    const next = setInstanceInput(pricesOn(before, 'SPY'), 'p', 'entry', 720, REG)
    expect(describeIndicatorChange(pricesOn(before, 'SPY'), next)).toMatchObject({ kind: 'edit' })
    expect(describeIndicatorChange(before, storedPrices(next, 'SPY'))).toMatchObject({ kind: 'edit' })
    const record = recordOf(pricesOn(before, 'SPY'), next, 'SPY')
    const undone = applyUndo(pricesOn(storedPrices(next, 'SPY'), 'NVDA'), record)
    expect(undone.ok).toBe(true)
    expect(findInstance(undone.cs, 'p').prices).toEqual(findInstance(before, 'p').prices)
    // the first price on a copy that had none: recorded as it is saved
    const first = setInstanceInput(bare(), 'p', 'entry', 9, REG)
    expect(applyUndo(pricesOn(storedPrices(first, 'SPY'), 'SPY'), recordOf(bare(), first, 'SPY')).ok).toBe(true)
  })

  it('TP8 an edit of the program: a renamed price keeps its value on every ticker, a removed one is let go', () => {
    const cs = set(set(set(bare(), 'SPY', 'entry', 714.16), 'SPY', 'stop', 700), 'NVDA', 'entry', 180)
    const next = def([price('buy', 'entry'), PLAN.inputs[2]])
    const fit = storedPrices(refitInstances(pricesOn(cs, 'SPY'), ID, reg(next), PLAN).settings, 'SPY')
    expect(findInstance(fit, 'p')).toMatchObject({ inputs: { risk: 2 }, prices: { SPY: { buy: 714.16 }, NVDA: { buy: 180 } } })
    expect(findInstance(fit, 'p')).not.toHaveProperty('pricesFor')
    const kept = pricesOn(cs, 'SPY')
    expect(refitInstances(kept, ID, REG, PLAN).settings).toBe(kept)
    expect(refitPrices(kept.indicatorInstances[0], PLAN)).toBe(kept.indicatorInstances[0])
  })

  it('TP9 a pasted Pine script’s pick and a formula’s number are not placed prices', () => {
    expect(priceKeysOf(PLAN)).toEqual(['entry', 'stop'])
    const pine = def([price('entry')], 'runtime')
    expect(priceKeysOf(pine)).toEqual([])
    const cs = storedPrices(setInstanceInput({ indicatorInstances: [{ instanceId: 'p', defId: ID, inputs: {}, hidden: false }] }, 'p', 'entry', 5, reg(pine)), 'SPY')
    expect(findInstance(cs, 'p')).toEqual({ instanceId: 'p', defId: ID, inputs: { entry: 5 }, hidden: false })
  })

  it('TP11 what leaves with a link is this ticker’s plan alone; a template carries none', () => {
    const cs = set(set(bare(), 'SPY', 'entry', 714.16), 'NVDA', 'entry', 180)
    const out = (sym) => JSON.stringify(pricesShared(pricesOn(cs, 'SPY').indicatorInstances, sym))
    expect(out('SPY')).toContain('714.16')
    expect(out('SPY')).not.toMatch(/NVDA|180|pricesFor/)
    expect(out(null)).not.toMatch(/714|180|prices/)
    // (a fixed id and save time: at 1798714806279 the time itself holds "714", so every run between 10:46 and 11:03 UTC on 2026-12-31 was red)
    const t = captureIndicatorTemplate(pricesOn(cs, 'SPY'), REG, { name: 'Mine', id: 'itfixed01', now: 1 })
    expect(t.ok).toBe(true)
    expect(JSON.stringify(t.template)).not.toMatch(/714|180|prices/)
    expect(JSON.stringify(t.template)).toContain('"risk":2')
  })

  it('TP12 a plan placed before prices had tickers goes, whole, to the ticker one of them is moved on', () => {
    const cs = set(bare({ inputs: { risk: 2, entry: 10, stop: 9 } }), 'SPY', 'entry', 11)
    expect(findInstance(cs, 'p')).toMatchObject({ inputs: { risk: 2 }, prices: { SPY: { entry: 11, stop: 9 } } })
    expect(inputsOf(pricesOn(cs, 'NVDA'))).toEqual({ risk: 2 })
  })

  it('TP10 the most recently changed tickers are kept', () => {
    const many = Object.fromEntries(Array.from({ length: TICKERS_KEPT }, (_, n) => [`T${n}`, { entry: n + 1 }]))
    const prices = findInstance(set(bare({ prices: many }), 'NEW', 'entry', 7), 'p').prices
    expect(Object.keys(prices)).toHaveLength(TICKERS_KEPT)
    expect([prices.T0, prices.T1, prices.NEW]).toEqual([undefined, { entry: 2 }, { entry: 7 }])
  })
})
