// app/src/pages/charts/widgets/usePressedTf.test.jsx
//
// The pressed timeframe (usePressedTf.js): shown at once, written to the layout after the frame, and never a second
// stored copy: the layout's `opts.tf` wins the moment it says anything but what the press was made from.
//   P1 the press shows at once; the layout write waits for the frame, then is made once, with the latest options
//   P2 the write landed: the layout's value is shown, nothing more is written
//   P3 the layout changes to ANOTHER timeframe (an undo, a version, apply-to-all) before or after the write: it wins
//   P4 an options write from before the press lands over it (the layout is back at the base): written again
//   P5 pressed back to the stored timeframe before the frame: no write at all
//   P6 two presses inside one frame: one write, of the last
//   P7 the page is hidden or closed: written at once
//   P8 the chart unmounts inside the frame: the write is dropped (never a late write by widget id)
//   P9 a host that takes no option writes: the press changes nothing (as before)
//   P10 an extra chart tab: its own `tf` is written, the main tab's untouched; a tab switch does not show the other's press
//   P12 presses on two tabs inside one frame are ONE layout write holding both
//   P11 the layout returning to the press's base AFTER the press landed does not resurrect the press
import { describe, it, expect } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { usePressedTf, storedTfOf } from './usePressedTf'

function rig(initial = { tf: 'D' }, { emit = true, tfKey = 'main' } = {}) {
  const queue = []
  const defer = (fn) => { const e = { fn, live: true }; queue.push(e); return () => { const was = e.live; e.live = false; return was } }
  const frame = () => act(() => { for (const e of queue.splice(0)) if (e.live) { e.live = false; e.fn() } })
  const writes = []
  let props = null
  const onOptsChange = emit ? (o) => { writes.push(o) } : undefined
  const tabsOf = (o) => (Array.isArray(o?.chartTabs) ? o.chartTabs : [])
  props = { opts: initial, extraTabs: tabsOf(initial), tfKey, onOptsChange, defer }
  const h = renderHook((p) => usePressedTf(p), { initialProps: props })
  /** the host re-renders the chart with these options (a landed write, an undo, another write) */
  const layout = (opts, more = {}) => { props = { ...props, opts, extraTabs: tabsOf(opts), ...more }; h.rerender(props) }
  const press = (tf) => { let r; act(() => { r = h.result.current.setTf(tf) }); return r }
  return { h, frame, writes, layout, press, queue, tf: () => h.result.current.tf }
}

describe('usePressedTf', () => {
  it('P1 shows at once, writes after the frame, once, with the latest options', () => {
    const r = rig({ tf: 'D', settings: { a: 1 } })
    expect(r.press('W')).toBe(true)
    expect(r.tf()).toBe('W')
    expect(r.writes, 'the layout was written inside the press').toEqual([])
    r.layout({ tf: 'D', settings: { a: 2 } })   // an unrelated option changed meanwhile
    expect(r.tf()).toBe('W')
    r.frame()
    expect(r.writes).toEqual([{ tf: 'W', settings: { a: 2 } }])
    r.frame()
    expect(r.writes.length).toBe(1)
  })

  it('P2 the write landed: the layout is shown and nothing more is written', () => {
    const r = rig()
    r.press('W'); r.frame()
    r.layout(r.writes[0])
    expect(r.tf()).toBe('W')
    r.frame()
    expect(r.writes.length).toBe(1)
  })

  it('P3 the layout moves to another timeframe: it wins, before the write and after it', () => {
    const a = rig()
    a.press('W')
    a.layout({ tf: 'M' })
    expect(a.tf(), 'a press outlived the layout it was made on').toBe('M')
    const b = rig()
    b.press('W'); b.frame()
    b.layout({ tf: '60' })
    expect(b.tf()).toBe('60')
    b.frame()
    expect(b.writes.length).toBe(1)
  })

  it('P4 an older options write lands over the press: the press is written again', () => {
    const r = rig()
    r.press('W'); r.frame()
    expect(r.writes.length).toBe(1)
    r.layout({ tf: 'D', dock: 'x' })           // a write that spread the options from before the press
    expect(r.tf()).toBe('W')
    r.frame()
    expect(r.writes[1], 'shown but never stored').toEqual({ tf: 'W', dock: 'x' })
  })

  it('P5 pressed back before the frame: no write', () => {
    const r = rig()
    r.press('W'); r.press('D')
    expect(r.tf()).toBe('D')
    r.frame()
    expect(r.writes).toEqual([])
  })

  it('P6 two presses in one frame: one write, of the last', () => {
    const r = rig()
    r.press('W'); r.press('M')
    expect(r.tf()).toBe('M')
    r.frame()
    expect(r.writes).toEqual([{ tf: 'M' }])
  })

  it('P7 a page that is hidden or closed writes at once', () => {
    const r = rig()
    r.press('W')
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(r.writes).toEqual([{ tf: 'W' }])
    r.frame()
    expect(r.writes.length).toBe(1)
  })

  it('P8 an unmount inside the frame drops the write', () => {
    const r = rig()
    r.press('W')
    r.h.unmount()
    for (const e of r.queue.splice(0)) if (e.live) e.fn()
    expect(r.writes, 'a late write by widget id after the chart was gone').toEqual([])
  })

  it('P9 a host that takes no option writes: nothing changes', () => {
    const r = rig({ tf: 'D' }, { emit: false })
    expect(r.press('W')).toBe(false)
    expect(r.tf()).toBe('D')
  })

  it('P10 an extra tab writes its own tf; a tab switch never shows another tab\'s press', () => {
    const opts = { tf: '60', chartTabs: [{ id: 't1', tf: '60', color: 'B' }], activeChartTab: 1 }
    const r = rig(opts, { tfKey: 't1' })
    expect(r.tf()).toBe('60')
    r.press('5')
    expect(r.tf()).toBe('5')
    r.layout(opts, { tfKey: 'main' })           // the member goes back to the main tab inside the frame
    expect(r.tf(), 'the main tab showed the other tab\'s press').toBe('60')
    r.frame()
    expect(r.writes.length).toBe(1)
    expect(r.writes[0].tf).toBe('60')
    expect(storedTfOf(r.writes[0], r.writes[0].chartTabs, 't1')).toBe('5')
  })

  it('P12 a press on one tab and one on another inside one frame: ONE write that holds both', () => {
    const opts = { tf: 'D', chartTabs: [{ id: 't1', tf: '60', color: 'B' }], activeChartTab: 1 }
    const r = rig(opts, { tfKey: 't1' })
    r.press('5')
    r.layout(opts, { tfKey: 'main' })
    r.press('W')
    expect(r.tf()).toBe('W')
    r.frame()
    expect(r.writes.length, 'two writes: the second spread the options from before the first').toBe(1)
    expect(r.writes[0].tf).toBe('W')
    expect(storedTfOf(r.writes[0], r.writes[0].chartTabs, 't1')).toBe('5')
  })

  it('P13 ...and in the other order (the main tab first, then an extra tab)', () => {
    const opts = { tf: 'D', chartTabs: [{ id: 't1', tf: '60', color: 'B' }], activeChartTab: 0 }
    const r = rig(opts, { tfKey: 'main' })
    r.press('W')
    r.layout(opts, { tfKey: 't1' })
    r.press('5')
    r.frame()
    expect(r.writes.length).toBe(1)
    expect(r.writes[0].tf, 'the tab\'s write lost the main tab\'s press').toBe('W')
    expect(storedTfOf(r.writes[0], r.writes[0].chartTabs, 't1')).toBe('5')
  })

  it('P11 the layout coming back to the press\'s base later does not bring the press back', () => {
    const r = rig()
    r.press('W'); r.frame()
    r.layout({ tf: 'W' })
    r.layout({ tf: 'D' })                        // "apply D to every chart", an undo
    expect(r.tf(), 'a landed press came back from the dead').toBe('D')
    r.frame()
    expect(r.writes.length).toBe(1)
  })
})
