// A row the pointer rests on is named as the next click (utils/hoverNext.js): only for a pointer that MOVED, after the
// dwell, once, never the selected row, never a row the pointer only crossed; given back on leave, quiet and cancel.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createHoverNext } from './hoverNext'

describe('createHoverNext', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const make = (sel = 'AAA') => { const publish = vi.fn(); const state = { sel }; return { publish, state, h: createHoverNext({ publish, center: () => state.sel, delay: 150 }) } }

  it('names the row after the dwell, once, with the selection as the centre', () => {
    const { publish, h } = make()
    h.move('BBB', 10, 10)
    vi.advanceTimersByTime(149)
    expect(publish).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(publish.mock.calls).toEqual([['AAA', 'BBB']])
    h.move('BBB', 11, 10); h.move('BBB', 12, 11)             // still moving on the row it rests on: not named again
    vi.advanceTimersByTime(1000)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('moving on within one row does not restart the dwell', () => {
    const { publish, h } = make()
    h.move('BBB', 10, 10); vi.advanceTimersByTime(100)
    h.move('BBB', 14, 10); vi.advanceTimersByTime(50)
    expect(publish.mock.calls).toEqual([['AAA', 'BBB']])
  })

  it('a pointer crossing rows names only the row it rests on', () => {
    const { publish, h } = make()
    h.move('BBB', 10, 10); vi.advanceTimersByTime(100)
    h.move('CCC', 10, 30); vi.advanceTimersByTime(100)
    h.move('DDD', 10, 50); vi.advanceTimersByTime(150)
    expect(publish.mock.calls).toEqual([['AAA', 'DDD']])
  })

  it('⛔ a row that moved under a PARKED pointer names nothing: the same coordinates are no pointer move', () => {
    const { publish, h } = make()
    h.move('BBB', 10, 10); vi.advanceTimersByTime(150)
    expect(publish.mock.calls).toEqual([['AAA', 'BBB']])
    h.move('CCC', 10, 10); vi.advanceTimersByTime(1000)      // the list re-sorted / scrolled: CCC is under the pointer now
    h.move('DDD', 10, 10); vi.advanceTimersByTime(1000)
    expect(publish).toHaveBeenCalledTimes(1)
    const b = make()
    b.h.move('BBB', NaN, 10); b.h.move('BBB', undefined, undefined); vi.advanceTimersByTime(1000)
    expect(b.publish).not.toHaveBeenCalled()
    b.h.move('CCC', 5, 5); vi.advanceTimersByTime(150)       // CONTROL: a real move names
    expect(b.publish.mock.calls).toEqual([['AAA', 'CCC']])
  })

  it('the name is given back: after the pointer left the rows (not when it went to another row)', () => {
    const { publish, h } = make()
    h.move('BBB', 10, 10); vi.advanceTimersByTime(150)
    h.leave(); vi.advanceTimersByTime(100)
    h.move('CCC', 10, 30); vi.advanceTimersByTime(1000)      // row to row: BBB is replaced, never withdrawn in between
    expect(publish.mock.calls).toEqual([['AAA', 'BBB'], ['AAA', 'CCC']])
    h.leave(); vi.advanceTimersByTime(399)
    expect(publish).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1)
    expect(publish.mock.calls.at(-1)).toEqual(['AAA', null])
    h.leave(); vi.advanceTimersByTime(1000)                  // nothing named: nothing to withdraw
    expect(publish).toHaveBeenCalledTimes(3)
  })

  it('an arrow key quiets it: the pending dwell is dropped, a given name withdrawn, nothing named while quiet', () => {
    const { publish, h } = make()
    h.move('BBB', 10, 10); vi.advanceTimersByTime(100)
    h.quiet(1500); vi.advanceTimersByTime(200)
    expect(publish).not.toHaveBeenCalled()
    h.move('CCC', 10, 30); vi.advanceTimersByTime(500)
    expect(publish).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    h.move('DDD', 10, 50); vi.advanceTimersByTime(150)       // the quiet over: the pointer names rows again
    expect(publish.mock.calls).toEqual([['AAA', 'DDD']])
    h.quiet(1500)
    expect(publish.mock.calls.at(-1)).toEqual(['AAA', null])
  })

  it('never the selected row (read when the dwell ends), never without a selection', () => {
    const a = make()
    a.h.move('aaa', 1, 1); vi.advanceTimersByTime(200)
    expect(a.publish).not.toHaveBeenCalled()
    a.h.move('BBB', 2, 2); a.state.sel = 'BBB'; vi.advanceTimersByTime(200)   // the click landed before the dwell ended
    expect(a.publish).not.toHaveBeenCalled()
    const b = make(null)
    b.h.move('BBB', 1, 1); vi.advanceTimersByTime(200)
    expect(b.publish).not.toHaveBeenCalled()
  })

  it('cancel (the list unmounts): a pending dwell is dropped and a given name WITHDRAWN (review of #3704, F4)', () => {
    const c = make()
    c.h.move('BBB', 1, 1); c.h.cancel(); vi.advanceTimersByTime(200)
    expect(c.publish).not.toHaveBeenCalled()
    c.h.move('CCC', 2, 2); vi.advanceTimersByTime(150)
    expect(c.publish.mock.calls).toEqual([['AAA', 'CCC']])
    c.h.cancel()
    expect(c.publish.mock.calls.at(-1)).toEqual(['AAA', null])
    c.h.cancel()
    expect(c.publish).toHaveBeenCalledTimes(2)
  })
})

// (lead ruling, 2026-12-02) FOUR-LAYER WIDGETS ONLY, AND ONLY FROM A POINTER MOVE: the one call site names a row under
// `layerCount() === 4`, from the row's pointermove with its coordinates, through the SOFT name (publishHoverNext), never
// the typed path (publishTypedNext moves a layer urgently). Comments are stripped first; the control proves the scan sees
// a real call in the same file.
describe('the watchlist names a hovered row softly, on four-layer widgets, from pointer moves only', () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '../pages/Watchlists.jsx'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  it('CONTROL: the scan sees the page use the helper', () => {
    expect(src.match(/hoverNext\.leave\(\)/g)).toHaveLength(1)
  })
  it('every hoverNext.move call is behind the four-layer check; no other way in', () => {
    const calls = src.match(/^.*hoverNext\.move\(.*$/gm) || []
    expect(calls).toHaveLength(1)
    expect(calls[0].trim()).toBe('if (x !== undefined) { if (layerCount() === 4) hoverNext.move(sym, x, y); return }')
    expect(src).not.toMatch(/hoverNext\.over\(/)
    expect(src.match(/onPointerMove=\{\(e\) => \(isGroup \? undefined : onIntent\(sym, e\.clientX, e\.clientY\)\)\}/g)).toHaveLength(1)
    expect(src.match(/onPointerEnter=\{\(\) => \(isGroup \? undefined : onIntent\(sym\)\)\}/g)).toHaveLength(1)   // no coordinates: a warm only
  })
  it('the name is the soft one, never the typed path', () => {
    expect(src).toMatch(/createHoverNext\(\{ publish: publishHoverNext,/)
    expect(src).not.toMatch(/publishTypedNext/)
  })
})
