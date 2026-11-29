// The three-way merge a refused preference save is re-applied with (owner, 2026-11-29: "changes don't stick" with the
// desktop app and a browser open together).
import { describe, it, expect } from 'vitest'
import { merge3, jsonEqual } from './jsonMerge3'

// a board: two chart widgets, each with indicator instances (the shape charts_workspace_layout holds)
const board = () => ({
  cols: 12,
  widgets: [
    { id: 'w-chart-1', type: 'chart', opts: { symbol: 'STX', tf: 'D',
      settings: { indicators: [{ instanceId: 'fred:1', defId: 'u_fred', inputs: { SpxValue: 7200, offset: 90 } },
        { instanceId: 'ema:1', defId: 'ema', inputs: { length: 9 } }] } } },
    { id: 'w-watch-1', type: 'watchlist', opts: { list: 'nasdaq100' } },
  ],
})

describe('merge3', () => {
  it('⭐ the desktop switched symbol while this window changed a Fred setting: BOTH survive', () => {
    const base = board()
    const theirs = board(); theirs.widgets[0].opts.symbol = 'FLYW'
    const ours = board(); ours.widgets[0].opts.settings.indicators[0].inputs.offset = 80
    const m = merge3(base, ours, theirs)
    expect(m.widgets[0].opts.symbol).toBe('FLYW')
    expect(m.widgets[0].opts.settings.indicators[0].inputs.offset).toBe(80)
    expect(m.widgets[0].opts.settings.indicators[1]).toEqual(base.widgets[0].opts.settings.indicators[1])
  })

  it('an indicator added on one side and a setting changed on the other: the add and the change both land', () => {
    const base = board()
    const theirs = board(); theirs.widgets[0].opts.settings.indicators.push({ instanceId: 'sma:1', defId: 'sma', inputs: {} })
    const ours = board(); ours.widgets[0].opts.settings.indicators[0].inputs.SpxValue = 6000
    const ind = merge3(base, ours, theirs).widgets[0].opts.settings.indicators
    expect(ind.map((i) => i.instanceId)).toEqual(['fred:1', 'ema:1', 'sma:1'])
    expect(ind[0].inputs.SpxValue).toBe(6000)
  })

  it('a widget removed on one side stays removed; one added on the other side is kept', () => {
    const base = board()
    const theirs = board(); theirs.widgets.pop()
    const ours = board(); ours.widgets.push({ id: 'w-themes-1', type: 'themes', opts: {} })
    expect(merge3(base, ours, theirs).widgets.map((w) => w.id)).toEqual(['w-chart-1', 'w-themes-1'])
  })

  it('a change outlives a delete: they removed the EMA, we changed it -> kept with our change', () => {
    const base = board()
    const theirs = board(); theirs.widgets[0].opts.settings.indicators.splice(1, 1)
    const ours = board(); ours.widgets[0].opts.settings.indicators[1].inputs.length = 21
    const ind = merge3(base, ours, theirs).widgets[0].opts.settings.indicators
    expect(ind.find((i) => i.instanceId === 'ema:1').inputs.length).toBe(21)
  })

  it('both changed the SAME value: ours (this window\'s newest action) wins', () => {
    const base = board()
    const theirs = board(); theirs.widgets[0].opts.settings.indicators[0].inputs.offset = 70
    const ours = board(); ours.widgets[0].opts.settings.indicators[0].inputs.offset = 85
    expect(merge3(base, ours, theirs).widgets[0].opts.settings.indicators[0].inputs.offset).toBe(85)
  })

  it('CONTROLs: nothing changed on our side -> theirs exactly; nothing on theirs -> ours exactly; scalars atomic', () => {
    const base = board(); const theirs = board(); theirs.cols = 10
    expect(merge3(base, board(), theirs)).toEqual(theirs)
    const ours = board(); ours.cols = 8
    expect(merge3(base, ours, board())).toEqual(ours)
    expect(merge3('D', 'W', 'M')).toBe('W')
    expect(merge3('D', 'D', 'M')).toBe('M')
    expect(merge3([1, 2], [1, 2, 3], [9])).toEqual([1, 2, 3])     // an id-less array is atomic: ours changed it
  })

  it('never mutates its inputs', () => {
    const base = board(); const ours = board(); ours.cols = 8; const theirs = board(); theirs.widgets.pop()
    const snap = JSON.stringify([base, ours, theirs])
    merge3(base, ours, theirs)
    expect(JSON.stringify([base, ours, theirs])).toBe(snap)
  })

  it('jsonEqual ignores key order', () => {
    expect(jsonEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true)
    expect(jsonEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false)
  })
})
