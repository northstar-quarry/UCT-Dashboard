// A row the pointer rests on is named as the next click (utils/hoverNext.js): after the dwell, once, never the selected
// row, never a row the pointer only crossed, nothing after cancel.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createHoverNext } from './hoverNext'

describe('createHoverNext', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const make = (sel = 'AAA') => { const publish = vi.fn(); const state = { sel }; return { publish, state, h: createHoverNext({ publish, center: () => state.sel, delay: 150 }) } }

  it('names the row after the dwell, once, with the selection as the centre', () => {
    const { publish, h } = make()
    h.over('BBB')
    vi.advanceTimersByTime(149)
    expect(publish).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(publish.mock.calls).toEqual([['AAA', 'BBB']])
    vi.advanceTimersByTime(1000)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('a pointer crossing rows names only the row it rests on', () => {
    const { publish, h } = make()
    h.over('BBB'); vi.advanceTimersByTime(100)
    h.over('CCC'); vi.advanceTimersByTime(100)
    h.over('DDD'); vi.advanceTimersByTime(150)
    expect(publish.mock.calls).toEqual([['AAA', 'DDD']])
  })

  it('the name is given back: after the pointer left the rows (not when it went to another row)', () => {
    const { publish, h } = make()
    h.over('BBB'); vi.advanceTimersByTime(150)
    h.leave(); vi.advanceTimersByTime(100)
    h.over('CCC'); vi.advanceTimersByTime(1000)              // row to row: BBB is replaced, never withdrawn in between
    expect(publish.mock.calls).toEqual([['AAA', 'BBB'], ['AAA', 'CCC']])
    h.leave(); vi.advanceTimersByTime(399)
    expect(publish).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1)
    expect(publish.mock.calls.at(-1)).toEqual(['AAA', null])
    h.leave(); vi.advanceTimersByTime(1000)                  // nothing named: nothing to withdraw
    expect(publish).toHaveBeenCalledTimes(3)
  })

  it('an arrow key quiets it: the pending dwell is dropped, a given name withdrawn, rows scrolling under the pointer are not named', () => {
    const { publish, h } = make()
    h.over('BBB'); vi.advanceTimersByTime(100)
    h.quiet(1500); vi.advanceTimersByTime(200)
    expect(publish).not.toHaveBeenCalled()
    h.over('CCC'); vi.advanceTimersByTime(500)               // a row that scrolled under the resting pointer
    expect(publish).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    h.over('DDD'); vi.advanceTimersByTime(150)               // the quiet over: the pointer names rows again
    expect(publish.mock.calls).toEqual([['AAA', 'DDD']])
    h.quiet(1500)
    expect(publish.mock.calls.at(-1)).toEqual(['AAA', null])
  })

  it('never the selected row (read when the dwell ends), never without a selection, nothing after cancel', () => {
    const a = make()
    a.h.over('aaa'); vi.advanceTimersByTime(200)
    expect(a.publish).not.toHaveBeenCalled()
    a.h.over('BBB'); a.state.sel = 'BBB'; vi.advanceTimersByTime(200)   // the click landed before the dwell ended
    expect(a.publish).not.toHaveBeenCalled()
    const b = make(null)
    b.h.over('BBB'); vi.advanceTimersByTime(200)
    expect(b.publish).not.toHaveBeenCalled()
    const c = make()
    c.h.over('BBB'); c.h.cancel(); vi.advanceTimersByTime(200)
    expect(c.publish).not.toHaveBeenCalled()
  })
})

// (lead ruling, 2026-12-02) FOUR-LAYER WIDGETS ONLY: on a two-layer widget a named row takes the row ahead's only layer.
// The one call site names a row only under `layerCount() === 4`. Comments are stripped first; the control proves the scan
// sees a real call in the same file.
describe('the watchlist names a hovered row on four-layer widgets only', () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '../pages/Watchlists.jsx'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  it('CONTROL: the scan sees the page use the helper', () => {
    expect(src.match(/hoverNext\.leave\(\)/g)).toHaveLength(1)
  })
  it('every hoverNext.over call is behind the four-layer check', () => {
    const calls = src.match(/^.*hoverNext\.over\(.*$/gm) || []
    expect(calls).toHaveLength(1)
    expect(calls[0].trim()).toBe('if (layerCount() === 4) hoverNext.over(sym)')
  })
})
