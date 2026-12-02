// app/src/pages/charts/widgets/usePressedTf.test.jsx
//
// The pressed timeframe (usePressedTf.js): shown at once on its own chart, the layout write handed to the BOARD's queue
// (tfPressQueue.js), and never a second stored copy: the layout's `opts.tf` wins the moment it says anything but what
// the press was made from.
//   P1 the press shows at once and is handed to the board's queue (chart id, key, base, timeframe); nothing is written here
//   P2 the write landed: the layout's value is shown and the press is forgotten
//   P3 (review of #3669, F2) the layout changes to ANOTHER timeframe before the write: it wins, at once
//   P4 an options write from before the press lands (the layout is still at the base): the board is told again
//   P5 pressed back to the stored timeframe: the stored one shows, the queue is told (its entry becomes a no-op)
//   P6 two presses before the write: the base stays the STORED timeframe, the last one shows
//   P7 no queue on this host (null), or one that refuses (a hidden slot): the options are written at once, as before
//   P8 a host that takes no option writes, a missing key, the same timeframe: the press changes nothing
//   P9 an extra chart tab: its own key and base go to the queue; without a queue its own `tf` is patched
//   P10 a tab switch never shows the other tab's press
//   P11 the layout returning to the base AFTER the press landed does not resurrect the press
import { describe, it, expect, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { usePressedTf } from './usePressedTf'
import { applyTfPresses, createTfPressQueue } from '../tfPressQueue'

function rig(initial = { tf: 'D' }, { emit = true, tfKey = 'main', queue = true, chartId = 'c1' } = {}) {
  const writes = []
  const pressChartTf = queue === true ? vi.fn(() => true) : queue === 'refuses' ? vi.fn(() => false) : null
  const onOptsChange = emit ? (o) => { writes.push(o) } : undefined
  let props = { opts: initial, tfKey, chartId, onOptsChange, pressChartTf }
  const h = renderHook((p) => usePressedTf(p), { initialProps: props })
  return {
    writes,
    pressChartTf,
    tf: () => h.result.current.tf,
    press: (to) => { let r; act(() => { r = h.result.current.setTf(to) }); return r },
    layout: (opts, more = {}) => { props = { ...props, ...more, opts }; h.rerender(props) },
  }
}

describe('usePressedTf', () => {
  it('P1 the press shows at once and goes to the board\'s queue', () => {
    const r = rig()
    expect(r.press('W')).toBe(true)
    expect(r.tf()).toBe('W')
    expect(r.pressChartTf).toHaveBeenCalledTimes(1)
    expect(r.pressChartTf).toHaveBeenCalledWith('c1', 'main', 'D', 'W')
    expect(r.writes, 'the chart wrote its own options').toEqual([])
  })

  it('P2 the write landed: the layout is shown and the press forgotten', () => {
    const r = rig()
    r.press('W')
    r.layout({ tf: 'W' })
    expect(r.tf()).toBe('W')
    expect(r.pressChartTf).toHaveBeenCalledTimes(1)
  })

  it('P3 the layout moves to another timeframe before the write: it wins', () => {
    const r = rig()
    r.press('W')
    r.layout({ tf: 'M' })
    expect(r.tf(), 'a press was shown over a newer stored timeframe').toBe('M')
    expect(r.pressChartTf, 'the dropped press was handed to the board again').toHaveBeenCalledTimes(1)
  })

  it('P4 an options write from before the press lands: the board is told again', () => {
    const r = rig({ tf: 'D' })
    r.press('W')
    r.layout({ tf: 'D', dock: 'x' })
    expect(r.tf()).toBe('W')
    expect(r.pressChartTf).toHaveBeenCalledTimes(2)
    expect(r.pressChartTf).toHaveBeenLastCalledWith('c1', 'main', 'D', 'W')
  })

  it('P5 pressed back to the stored timeframe', () => {
    const r = rig()
    r.press('W')
    expect(r.press('D')).toBe(true)
    expect(r.tf()).toBe('D')
    expect(r.pressChartTf).toHaveBeenLastCalledWith('c1', 'main', 'W', 'D')
    r.layout({ tf: 'D', dock: 'x' })
    expect(r.pressChartTf, 'a forgotten press was handed over again').toHaveBeenCalledTimes(2)
  })

  it('P6 two presses before the write: the second is handed over from the timeframe shown', () => {
    const r = rig()
    r.press('W')
    r.press('M')
    expect(r.tf()).toBe('M')
    // (the board's queue keeps the FIRST press's base while that press still waits: tfPressQueue Q2)
    expect(r.pressChartTf).toHaveBeenLastCalledWith('c1', 'main', 'W', 'M')
  })

  // (review of #3669, N3) the hook on the REAL queue, with a layout that the board has written and not yet rendered
  function board(initial = { tf: 'D' }) {
    let layout = { widgets: [{ id: 'c1', type: 'chart', opts: initial }] }
    let frame = null
    const q = createTfPressQueue({
      defer: (fn) => { frame = fn; return () => { frame = null } },
      write: (presses) => { const next = applyTfPresses(layout, presses); const ch = next !== layout; layout = next; return ch },
    })
    const from = []
    let props = { opts: initial, tfKey: 'main', chartId: 'c1', onOptsChange: () => {}, pressChartTf: (...a) => { from.push(a[2]); return q.press(...a) } }
    const h = renderHook((p) => usePressedTf(p), { initialProps: props })
    const seen = []
    return {
      tf: () => h.result.current.tf,
      press: (to) => { act(() => { h.result.current.setTf(to) }); seen.push(h.result.current.tf) },
      frame: () => { const f = frame; frame = null; f?.() },          // the board writes; the chart has NOT re-rendered
      stored: () => layout.widgets[0].opts.tf,
      render: () => { props = { ...props, opts: layout.widgets[0].opts }; h.rerender(props); seen.push(h.result.current.tf) },
      renderWith: (opts) => { props = { ...props, opts }; h.rerender(props); seen.push(h.result.current.tf) },
      seen,
      pressedFrom: () => from.slice(),
    }
  }

  it('P12 (N3) a second press between the board\'s write and its render is not dropped, and never shows the first again', () => {
    const b = board()
    b.press('W')
    b.frame()
    expect(b.stored(), 'SCENE: the first press is in the layout').toBe('W')
    b.press('M')                       // the chart still renders the layout at D
    expect(b.tf()).toBe('M')
    b.renderWith({ tf: 'W' })          // the first write renders
    expect(b.tf(), 'the chart fell back to the first press while the second was on its way').toBe('M')
    b.frame()
    expect(b.stored(), 'the second press was dropped').toBe('M')
    b.render()
    expect(b.tf()).toBe('M')
    expect(b.seen, 'the chart showed something other than the presses, in order').toEqual(['W', 'M', 'M', 'M'])
    b.renderWith({ tf: '5' })          // and it holds nothing after: another writer's timeframe is the answer
    expect(b.tf()).toBe('5')
  })

  it('P13 (N3) pressed back to the stored timeframe while the first write is on its way', () => {
    const b = board()
    b.press('W')
    b.frame()
    b.press('D')
    expect(b.tf()).toBe('D')
    b.renderWith({ tf: 'W' })
    expect(b.tf(), 'the chart showed the first press again').toBe('D')
    b.frame()
    expect(b.stored()).toBe('D')
    b.render()
    expect(b.tf()).toBe('D')
  })

  it('P14 (N3 control) another writer\'s timeframe between the two presses wins over both', () => {
    const b = board()
    b.press('W')
    b.frame()
    b.press('M')
    b.renderWith({ tf: '5' })
    expect(b.tf()).toBe('5')
  })

  it('P7 no queue, or one that refuses: the options are written at once', () => {
    for (const queue of [false, 'refuses']) {
      const r = rig({ tf: 'D', dock: 'x' }, { queue })
      expect(r.press('W')).toBe(true)
      expect(r.writes, `queue=${queue}`).toEqual([{ tf: 'W', dock: 'x' }])
      expect(r.tf(), 'a press with no queue was shown before its layout').toBe('D')
      r.layout({ tf: 'W', dock: 'x' })
      expect(r.tf()).toBe('W')
    }
    const noId = rig({ tf: 'D' }, { chartId: null })
    noId.press('W')
    expect(noId.pressChartTf, 'a chart with no id was queued').not.toHaveBeenCalled()
    expect(noId.writes).toEqual([{ tf: 'W' }])
  })

  it('P8 nothing to do: no writer, no key, the same timeframe', () => {
    const none = rig({ tf: 'D' }, { emit: false })
    expect(none.press('W')).toBe(false)
    expect(none.tf()).toBe('D')
    expect(none.pressChartTf).not.toHaveBeenCalled()
    const noKey = rig({ tf: 'D' }, { tfKey: null })
    expect(noKey.press('W')).toBe(false)
    const same = rig()
    expect(same.press('D')).toBe(false)
    expect(same.pressChartTf).not.toHaveBeenCalled()
  })

  it('P9 an extra chart tab', () => {
    const opts = { tf: 'D', chartTabs: [{ id: 't1', tf: '5' }] }
    const r = rig(opts, { tfKey: 't1' })
    expect(r.tf()).toBe('5')
    r.press('15')
    expect(r.pressChartTf).toHaveBeenCalledWith('c1', 't1', '5', '15')
    expect(r.tf()).toBe('15')
    const plain = rig(opts, { tfKey: 't1', queue: false })
    plain.press('15')
    expect(plain.writes).toEqual([{ tf: 'D', chartTabs: [{ id: 't1', tf: '15' }] }])
  })

  it('P10 a tab switch never shows the other tab\'s press', () => {
    // both tabs are stored on the SAME timeframe: only the key tells the main tab's press from the extra tab's
    const opts = { tf: 'D', chartTabs: [{ id: 't1', tf: 'D' }] }
    const r = rig(opts)
    r.press('W')
    r.layout(opts, { tfKey: 't1' })
    expect(r.tf(), 'the main tab\'s press showed on the extra tab').toBe('D')
    r.layout(opts, { tfKey: 'main' })
    expect(r.tf()).toBe('W')
  })

  it('P11 the layout returning to the base after the press landed does not resurrect it', () => {
    const r = rig()
    r.press('W')
    r.layout({ tf: 'W' })
    r.layout({ tf: 'D' })   // an undo
    expect(r.tf(), 'an undone press came back').toBe('D')
    expect(r.pressChartTf).toHaveBeenCalledTimes(1)
  })
  // (third review, R2) the two walks that left a stale `via` behind
  it('P15 (R2) W then back to D inside one frame, then ANOTHER writer moves the chart to W: its W stands', () => {
    const b = board()
    b.press('W')
    b.press('D')                       // both still in the queue: one write, D -> D, nothing to do
    b.frame()
    expect(b.stored(), 'SCENE').toBe('D')
    b.renderWith({ tf: 'W' })          // period sort / an agent's commit / another tab
    expect(b.tf(), 'the chart showed its own old press over another writer\'s timeframe').toBe('W')
    b.frame()
    expect(b.stored(), 'SCENE: the test layout is the hook\'s queue only').toBe('D')
    b.press('M')
    b.frame()
    expect(b.pressedFrom(), 'the chart re-pressed against the other writer\'s move').toEqual(['D', 'W', 'W'])
  })

  it('P16 (R2) W then M inside one frame, another writer\'s W lands before the write: the chart shows the layout', () => {
    const b = board()
    b.press('W')
    b.press('M')
    b.renderWith({ tf: 'W' })
    expect(b.tf(), 'the chart kept showing a press the board will drop').toBe('W')
  })
})
