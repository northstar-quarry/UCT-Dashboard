// app/src/components/chart/widgetChoices.test.jsx
//
// ⭐ ONE WIDGET, ONE SET OF CHOICES (./widgetChoices.js), over two small panes. The widget's flips with it:
// ChartWidget.doubleBuffer.test.jsx W25; the real chart's switches: StockChart.widgetChoices.test.jsx.
//   U1 set on one layer, on the other after a quiet moment, both ways round; until it is drawn there, that layer is named
//   U2 nothing of the other layer renders in the click, nor in front of a press that follows; several sets are ONE render
//   U3 a layer that mounts later starts on what the member picked, not on its own start
//   U4 the stored default sets it when it MOVES, not because a second layer mounts (trap 1)
//   U4b a hidden layer never speaks for the widget: a stored default that reaches it late is put back
//   U5 what is in hand never crosses: the layer a swap hides drops it, the other never hears of it (trap 2)
//   U6 something the member is typing in keeps the widget on its layer, until it closes; two of them, until both do
//   U7 a chart with no second layer: `useState`, its own start read at every mount; two widgets share nothing
//   U8 a copy that is gone, or that mounted while a value was on its way
import React, { useState } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HIDDEN_QUIET_MS, __resetKeptCatchUpForTests, noteBoardInput } from './boardVisibility'
import { LayerChoicesContext, createWidgetChoices, useLayerHand, useLayerOpen, useStoredMoved, useWidgetChoice } from './widgetChoices'

const P = {}          // per pane name: what it shows and its setters
const renders = {}
const starts = []
function Pane({ id, stored = null, start = 'start' }) {
  renders[id] = (renders[id] || 0) + 1
  const [pick, setPick] = useWidgetChoice('pick', () => { starts.push(id); return start })
  const [other, setOther] = useWidgetChoice('other', 0)
  const [colour, setColour] = useWidgetChoice('colour', stored)
  useStoredMoved(stored, setColour)
  const [hand, setHand] = useState(null)
  useLayerHand(!!hand, () => setHand(null))
  const [open, setOpen] = useState(false)
  useLayerOpen(open)
  P[id] = { pick, setPick, other, setOther, colour, setColour, hand, setHand, setOpen }
  return null
}
const Two = React.memo(function Two({ store, a = {}, b = {}, second = true }) {
  return (
    <>
      <LayerChoicesContext.Provider value={store.layers[0]}><Pane id="A" {...a} /></LayerChoicesContext.Provider>
      {second && <LayerChoicesContext.Provider value={store.layers[1]}><Pane id="B" {...b} /></LayerChoicesContext.Provider>}
    </>
  )
})
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const quiet = () => wait(HIDDEN_QUIET_MS + 50)

beforeEach(() => {
  vi.useFakeTimers(); __resetKeptCatchUpForTests()
  for (const o of [P, renders]) for (const k of Object.keys(o)) delete o[k]
  starts.length = 0
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('one widget, one set of choices', () => {
  it('U1 a value set on one layer is on the other after a quiet moment, both ways round', async () => {
    const store = createWidgetChoices()
    render(<Two store={store} />)
    expect([store.behind(0), store.behind(1)]).toEqual([null, null])
    act(() => { P.A.setPick('one') })
    expect([P.A.pick, P.B.pick]).toEqual(['one', 'start'])
    expect([store.behind(0), store.behind(1)], 'the layer without it is named').toEqual([null, 'pick'])
    await quiet()
    expect([P.A.pick, P.B.pick, store.behind(1)]).toEqual(['one', 'one', null])
    store.shown(1)
    act(() => { P.B.setPick((now) => `${now} two`) })
    expect(store.behind(0)).toBe('pick')
    await quiet()
    expect([P.A.pick, P.B.pick, store.behind(0)]).toEqual(['one two', 'one two', null])
  })

  it('U2 the other layer renders neither in the click nor in front of the press after it; many sets are one render', async () => {
    const store = createWidgetChoices()
    render(<Two store={store} />)
    const before = renders.B
    act(() => { noteBoardInput(Date.now()); P.A.setPick('x'); P.A.setPick('y'); P.A.setOther((n) => n + 1); P.A.setOther((n) => n + 1) })
    expect(renders.B, 'in the click').toBe(before)
    await wait(HIDDEN_QUIET_MS - 40)
    act(() => { noteBoardInput(Date.now()) })     // the next press
    await wait(HIDDEN_QUIET_MS - 40)
    expect(renders.B, 'in front of a press').toBe(before)
    expect(store.behind(1)).not.toBe(null)
    await quiet()
    expect([P.B.pick, P.B.other, store.behind(1)]).toEqual(['y', 2, null])
    expect(renders.B - before, 'one render for all of them').toBe(1)
  })

  it('U3 a layer that mounts later starts on what was picked, and its own start is not asked', async () => {
    const store = createWidgetChoices()
    const h = render(<Two store={store} second={false} />)
    act(() => { P.A.setPick('picked') })
    await quiet()
    starts.length = 0
    h.rerender(<Two store={store} second b={{ start: 'its own' }} />)
    expect([P.B.pick, store.behind(1), starts]).toEqual(['picked', null, []])
    expect(P.A.pick, 'and the picked value is not undone by it').toBe('picked')
  })

  it('U4 the stored default: a layer that mounts does not put it back; a MOVE of it sets both', async () => {
    const store = createWidgetChoices()
    const h = render(<Two store={store} a={{ stored: 'gold' }} second={false} />)
    act(() => { P.A.setColour('red') })
    await quiet()
    h.rerender(<Two store={store} a={{ stored: 'gold' }} b={{ stored: 'gold' }} />)
    await quiet()
    expect([P.A.colour, P.B.colour], 'the picked colour stays').toEqual(['red', 'red'])
    h.rerender(<Two store={store} a={{ stored: 'blue' }} b={{ stored: 'blue' }} />)
    await quiet()
    expect([P.A.colour, P.B.colour, store.behind(0), store.behind(1)]).toEqual(['blue', 'blue', null, null])
  })

  it('U4b a hidden layer that hears of a stored default late does not undo what the member chose since', async () => {
    const store = createWidgetChoices()
    const h = render(<Two store={store} a={{ stored: 'off' }} b={{ stored: 'off' }} />)
    act(() => { P.A.setColour('on') }); h.rerender(<Two store={store} a={{ stored: 'on' }} b={{ stored: 'off' }} />)
    act(() => { P.A.setColour('off') })                       // on, then off again, before the hidden one heard of either
    h.rerender(<Two store={store} a={{ stored: 'off' }} b={{ stored: 'on' }} />)
    expect([P.A.colour, store.behind(1)], 'the chart shown keeps the choice; the other is not shown with the old one').toEqual(['off', 'colour'])
    await quiet()
    expect([P.A.colour, P.B.colour, store.behind(1)]).toEqual(['off', 'off', null])
    // ...and with no other value on its way to it: left as it is, that layer could never be shown again
    h.rerender(<Two store={store} a={{ stored: 'off' }} b={{ stored: 'late' }} />)
    expect([P.A.colour, P.B.colour, store.behind(1)]).toEqual(['off', 'late', 'colour'])
    await quiet()
    expect([P.A.colour, P.B.colour, store.behind(1)]).toEqual(['off', 'off', null])
  })

  it('U5 what is in hand never crosses; the layer a swap hides puts it down, and is not swapped to before it has', async () => {
    const store = createWidgetChoices()
    render(<Two store={store} />)
    act(() => { P.A.setHand('trendline') })
    await quiet()
    expect([P.B.hand, store.behind(1)], 'it does not stop the swap').toEqual([null, null])
    store.shown(1)
    act(() => { P.B.setHand('rect') })            // the member takes a tool on the layer now shown
    expect(store.behind(0), 'still in hand on the hidden one').toBe('in-hand')
    await quiet()
    expect([P.A.hand, P.B.hand, store.behind(0)]).toEqual([null, 'rect', null])
    // CONTROL: with no swap nothing is put down
    await quiet()
    expect(P.B.hand).toBe('rect')
  })

  it('U6 what the member is typing in keeps the widget on its layer, until it closes', async () => {
    const store = createWidgetChoices()
    render(<Two store={store} />)
    act(() => { P.A.setOpen(true) })
    expect([store.behind(0), store.behind(1)]).toEqual([null, 'open-panel'])
    act(() => { P.A.setOpen(false) })
    expect(store.behind(1)).toBe(null)
  })

  it('U7 with one pane it is `useState`; another widget shares nothing; the last copy gone, the start is read again', async () => {
    render(<><Pane id="A" /><Pane id="B" /></>)
    act(() => { P.A.setPick('mine'); P.A.setHand('x'); P.A.setOpen(true) })
    await quiet()
    expect([P.A.pick, P.B.pick, P.A.hand]).toEqual(['mine', 'start', 'x'])
    cleanup()
    const [s1, s2] = [createWidgetChoices(), createWidgetChoices()]
    const h = render(<><Two store={s1} second={false} /></>)
    act(() => { P.A.setPick('one') })
    h.rerender(<><Two key="n" store={s2} second={false} /></>)
    expect(P.A.pick).toBe('start')
    h.rerender(<><Two key="m" store={s1} second={false} a={{ start: 'read again' }} /></>)
    expect(P.A.pick, 'as a chart with one pane: a card that comes back reads its stored value').toBe('read again')
  })

  it('U8 a copy that is gone is not waited for; one that mounts beside a value on its way has it', async () => {
    const store = createWidgetChoices()
    const h = render(<Two store={store} />)
    act(() => { P.A.setPick('late') })
    h.rerender(<Two store={store} second={false} />)
    expect(store.behind(1)).toBe(null)
    await quiet()
    act(() => { P.A.setPick('later') })
    h.rerender(<Two store={store} />)
    expect([P.B.pick, store.behind(1)]).toEqual(['later', null])
    await quiet()
    expect([P.A.pick, P.B.pick]).toEqual(['later', 'later'])
  })
})
