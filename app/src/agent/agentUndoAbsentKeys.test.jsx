// C3 (charts NL sweep 2026-12-05): an Undo puts a chart's STORED options back byte for byte. A key the chart never stored
// (its timeframe or its settings blob: the chart inherits the default) is DROPPED by the Undo — never written back as the
// default it read ("tf": "D"), as null, or as an empty blob. A key that WAS stored is restored exactly, as before.
import { vi, it, expect, describe, afterEach } from 'vitest'
import { cleanup, waitFor } from '@testing-library/react'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'
import { replay } from './qa/capabilityRegression/testing/run'
import { exactState, faithful, receiptsNow } from './qa/capabilityRegression/testing/harness'
import { pinClock } from './qa/capabilityRegression/testing/clock'
import { chartKind } from './capabilities/chart'
import { mergeChartSettings } from '../components/chart/chartDefaults'

pinClock()
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

const WEEKLY = { ops: [{ action: 'chart.setTimeframe', target: '$charts[0]', args: { timeframe: 'W' } }] }
const DAILY = { ops: [{ action: 'chart.setTimeframe', target: '$charts[0]', args: { timeframe: 'D' } }] }
const EMA9_RED = { ops: [{ action: 'indicatorStyle.set', target: '$indicatorEdits[0]', args: { instance: 'ovl:0', property: 'color', value: '#ef4444', output: null } }] }
const VOLUME_30 = { ops: [{ action: 'pane.resize', target: '$indicatorEdits[0]', args: { pane: 'volume', size: 30 } }] }
const c1 = (m) => m.board.state.widgets.find(w => w.id === 'c1')

/** The board before the step, then the step and "undo": the stored board after the Undo, against the one before. */
async function changeThenUndo({ board, before = [], say, model, expectBefore }) {
  const s0 = await replay({ board, steps: before }, `${say} · start`)
  const start = exactState(s0.board)
  if (expectBefore) expectBefore(c1(s0))
  cleanup(); document.body.innerHTML = ''
  const m = await replay({ board, steps: [...before, { say, model, expect: { receipt: true, refusal: false } }, { say: 'undo', expect: { refusal: false } }] }, say)
  return { m, start }
}

describe('C3: Undo drops a key the chart never stored', () => {
  it('a timeframe change on a chart with no stored timeframe: the Undo leaves no "tf" key (not "D")', async () => {
    const { m, start } = await changeThenUndo({ board: 'ONE_TSLA_DEFAULT', say: 'switch to weekly', model: WEEKLY, expectBefore: (w) => expect('tf' in w.opts).toBe(false) })
    expect('tf' in c1(m).opts, JSON.stringify(c1(m).opts)).toBe(false)
    expect(exactState(m.board)).toBe(start)
  }, 60000)

  it('an indicator colour on a chart with no stored settings: the Undo leaves no "settings" key (not null)', async () => {
    const { m, start } = await changeThenUndo({ board: 'ONE_TSLA_DEFAULT', say: 'turn the 9 ema red', model: EMA9_RED, expectBefore: (w) => expect('settings' in w.opts).toBe(false) })
    expect('settings' in c1(m).opts, JSON.stringify(c1(m).opts).slice(0, 200)).toBe(false)
    expect(exactState(m.board)).toBe(start)
  }, 60000)

  it('a pane resize on a chart with no stored settings: the Undo leaves no "settings" key (not {})', async () => {
    const { m, start } = await changeThenUndo({ board: 'ONE_TSLA_DEFAULT', say: 'make the volume pane 30% of the chart height', model: VOLUME_30, expectBefore: (w) => expect('settings' in w.opts).toBe(false) })
    expect('settings' in c1(m).opts, JSON.stringify(c1(m).opts).slice(0, 200)).toBe(false)
    expect(exactState(m.board)).toBe(start)
  }, 60000)
})

describe('C3: never drops what is still the member\'s', () => {
  it('two indicator changes, Undo the second: the first change\'s settings stay stored', async () => {
    const EMA20_BLUE = { ops: [{ action: 'indicatorStyle.set', target: '$indicatorEdits[0]', args: { instance: 'ovl:1', property: 'color', value: '#3b82f6', output: null } }] }
    const before = [{ say: 'turn the 9 ema red', model: EMA9_RED, expect: { receipt: true } }]
    const { m, start } = await changeThenUndo({ board: 'ONE_TSLA_DEFAULT', before, say: 'turn the 20 ema blue', model: EMA20_BLUE, expectBefore: (w) => expect(w.opts.settings).toBeTruthy() })
    expect(c1(m).opts.settings, 'the 9 ema red is still stored').toBeTruthy()
    expect(exactState(m.board)).toBe(start)
  }, 60000)
})

/** A mounted panel (no step yet); `edit` changes the stored board as the member's own hand would; then one Agent change. */
async function mountEditChange({ board, edit, say, model }) {
  const m = await replay({ board, steps: [] }, `${say} · mount`)
  if (edit) edit(c1(m))
  const n = receiptsNow().length
  m.p.st.envelopes.push(faithful(m.p, model))
  await m.say(say)
  await waitFor(() => expect(receiptsNow().length).toBeGreaterThan(n), { timeout: 6000 })
  return m
}
const undo = async (m) => { const n = receiptsNow().length; await m.say('undo'); await waitFor(() => expect(receiptsNow().length).toBeGreaterThan(n), { timeout: 6000 }) }

describe('C3: the indicator Undo drops the blob only when nothing of the member’s is left in it', () => {
  it('no settings stored at the change, the member edits another setting before the Undo: that edit stays stored', async () => {
    const m = await mountEditChange({ board: 'ONE_TSLA_DEFAULT', say: 'turn the 9 ema red', model: EMA9_RED })
    const w = c1(m)
    // the member's own edit (the Chart Settings dialog would write it the same way): the grid hidden
    w.opts = { ...w.opts, settings: { ...w.opts.settings, grid: { ...(w.opts.settings.grid || {}), visible: false } } }
    await undo(m)
    expect(c1(m).opts.settings?.grid?.visible, JSON.stringify(c1(m).opts).slice(0, 200)).toBe(false)
  }, 60000)

  it('a chart that STORES a null blob: the Undo puts the stored null back (never drops the key)', async () => {
    const m = await mountEditChange({ board: 'ONE_TSLA_DEFAULT', edit: (w) => { w.opts = { ...w.opts, settings: null } }, say: 'turn the 9 ema red', model: EMA9_RED })
    await undo(m)
    expect('settings' in c1(m).opts).toBe(true)
    expect(c1(m).opts.settings).toBe(null)
  }, 60000)
})

describe('C3: a key the chart DID store is restored exactly (unchanged behaviour)', () => {
  it('a stored weekly timeframe, changed to daily: the Undo stores "W" again', async () => {
    const { m, start } = await changeThenUndo({ board: 'ONE_TSLA_DEFAULT', before: [{ say: 'switch to weekly', model: WEEKLY, expect: { receipt: true } }], say: 'switch to daily', model: DAILY, expectBefore: (w) => expect(w.opts.tf).toBe('W') })
    expect(c1(m).opts.tf).toBe('W')
    expect(exactState(m.board)).toBe(start)
  }, 60000)

  it('stored settings (a bare chart) and no stored timeframe: weekly then Undo is byte-identical (settings kept, no "tf")', async () => {
    const { m, start } = await changeThenUndo({ board: 'ONE', say: 'switch to weekly', model: WEEKLY, expectBefore: (w) => expect('settings' in w.opts).toBe(true) })
    expect(exactState(m.board)).toBe(start)
  }, 60000)
})

describe('C3: the Undo patch (chartKind) asks to drop only what was absent and is being emptied', () => {
  const item = (before, patch) => ({ before, patch })
  it('absent tf → drop tf; present tf → no drop', () => {
    expect(chartKind.undoPatch(item({ tf: 'D', absent: ['tf'] }, { tf: 'W' }))).toEqual({ tf: 'D', drop: ['tf'] })
    expect(chartKind.undoPatch(item({ tf: 'W', absent: [] }, { tf: 'D' }))).toEqual({ tf: 'W' })
    // a host that does not say what is absent (a Multi Chart cell, an older host): exactly as before
    expect(chartKind.undoPatch(item({ tf: 'D' }, { tf: 'W' }))).toEqual({ tf: 'D' })
  })
  it('absent settings → settings null + drop; a stored null blob stays a stored null', () => {
    expect(chartKind.undoPatch(item({ stored: null, absent: ['settings'] }, { settings: { a: 1 } }))).toEqual({ settings: null, drop: ['settings'] })
    expect(chartKind.undoPatch(item({ stored: null, absent: [] }, { settings: { a: 1 } }))).toEqual({ settings: null })
  })
  it('field-scoped Undo over a newer edit: the newer keys are kept, never dropped', () => {
    // the change wrote the whole merged blob (as every settings change does) with one key changed
    const base = mergeChartSettings(null)
    const written = { ...base, textSize: base.textSize + 3 }
    const it0 = item({ stored: null, absent: ['settings'], tf: 'D' }, { settings: written })
    // the member changed another key since: the Undo puts back only textSize, over the blob as it is now, and drops nothing
    const kept = chartKind.undoPatchNow(it0, { stored: { ...written, grid: { ...base.grid, visible: !base.grid.visible } } })
    expect(kept.drop).toBeUndefined()
    expect(kept.settings.grid.visible).toBe(!base.grid.visible)
    expect('textSize' in kept.settings).toBe(false)
    // nothing newer: the blob it replaced (none) — dropped, never stored as null or {}
    expect(chartKind.undoPatchNow(it0, { stored: written })).toEqual({ settings: null, drop: ['settings'] })
  })
})
