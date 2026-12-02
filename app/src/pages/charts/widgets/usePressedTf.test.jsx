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
    expect(r.pressChartTf).toHaveBeenLastCalledWith('c1', 'main', 'D', 'D')
    r.layout({ tf: 'D', dock: 'x' })
    expect(r.pressChartTf, 'a forgotten press was handed over again').toHaveBeenCalledTimes(2)
  })

  it('P6 two presses before the write: the base stays the stored timeframe', () => {
    const r = rig()
    r.press('W')
    r.press('M')
    expect(r.tf()).toBe('M')
    expect(r.pressChartTf).toHaveBeenLastCalledWith('c1', 'main', 'D', 'M')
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
})
