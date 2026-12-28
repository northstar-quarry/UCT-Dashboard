// useKeyedState: per-key state that resets in the render that changes the key (never through an effect and a second
// render), and whose writes behave as useState's do. useQuietState: useState whose setter does not call React for the
// value already written. Both: a write that changes nothing never renders the host, even when the host has another
// update pending (where React itself cannot drop it without rendering).
import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import { startTransition, Suspense, use, useEffect, useLayoutEffect, useState } from 'react'
import { render, renderHook, act } from '@testing-library/react'
import { useClearUnkeyed, useKeyedState, useQuietState } from './useKeyedState'
import { __setPressSwitchForTests } from './pressSwitches'
import STOCKCHART_SRC from '../StockChart.jsx?raw'
import OVERLAY_SRC from './ChartDrawingOverlay.jsx?raw'
import SECONDARY_SRC from './engine/useSecondarySources.js?raw'
import FUNDAMENTAL_SRC from './engine/useFundamentalSources.js?raw'
import MARKETCAP_SRC from './engine/useMarketCapAuthority.js?raw'
import SESSIONEXT_SRC from '../../hooks/useSessionExtBars.js?raw'

beforeEach(() => { __setPressSwitchForTests('quietResets', true) })
afterEach(() => { __setPressSwitchForTests('quietResets', null) })

function mount(initialKey = 'AAA|D') {
  const seen = []
  const view = renderHook(({ k }) => {
    const [v, set] = useKeyedState(k, null)
    seen.push([k, v])
    return { v, set }
  }, { initialProps: { k: initialKey } })
  return { view, seen }
}

describe('useKeyedState', () => {
  it('reads the initial value, takes a write, and keeps the setter for life', () => {
    const { view } = mount()
    const set0 = view.result.current.set
    expect(view.result.current.v).toBe(null)
    act(() => { view.result.current.set('line') })
    expect(view.result.current.v).toBe('line')
    act(() => { view.result.current.set((cur) => (cur === 'line' ? null : 'line')) })
    expect(view.result.current.v).toBe(null)
    expect(view.result.current.set).toBe(set0)
  })

  it('a new key reads the initial value in the SAME render that changed it: one render, never the old value', () => {
    const { view, seen } = mount()
    act(() => { view.result.current.set('ray') })
    seen.length = 0
    act(() => { view.rerender({ k: 'BBB|D' }) })
    expect(seen).toEqual([['BBB|D', null]])
  })

  it('a value does not come back when the key returns, with no write in between (the armed tool: AAA -> BBB -> AAA)', () => {
    const { view, seen } = mount()
    act(() => { view.result.current.set('ray') })
    act(() => { view.rerender({ k: 'BBB|D' }) })
    seen.length = 0
    act(() => { view.rerender({ k: 'AAA|D' }) })
    expect(seen).toEqual([['AAA|D', null]])
    act(() => { view.result.current.set('box') })
    expect(view.result.current.v).toBe('box')
    act(() => { view.rerender({ k: 'AAA|D' }) })          // the same key again: the value stays
    expect(view.result.current.v).toBe('box')
  })

  it('a value does not come back with its key', () => {
    const { view } = mount()
    act(() => { view.result.current.set('ray') })
    act(() => { view.rerender({ k: 'BBB|D' }) })
    act(() => { view.result.current.set('box') })
    expect(view.result.current.v).toBe('box')
    act(() => { view.rerender({ k: 'AAA|D' }) })
    expect(view.result.current.v).toBe(null)
  })

  it('a write of the value already read renders nothing, under the first key and under a later one', () => {
    const { view, seen } = mount()
    act(() => { view.result.current.set('ray') })
    act(() => { view.rerender({ k: 'BBB|D' }) })
    seen.length = 0
    act(() => { view.result.current.set(null) })                  // the box still holds AAA's 'ray': BBB reads null already
    act(() => { view.result.current.set(() => null) })
    expect(seen).toEqual([])
    expect(view.result.current.v).toBe(null)
  })

  it('two writes in one batch apply in order', () => {
    const { view } = mount()
    act(() => { view.result.current.set('a'); view.result.current.set((cur) => cur + 'b') })
    expect(view.result.current.v).toBe('ab')
  })
})

// (review of #6669, finding 3) A RENDER REACT THROWS AWAY LEAVES NOTHING BEHIND. A switch rendered in a transition can suspend or be
// overtaken: that render read another key and never committed, and the chart on screen is still the first one.
describe('a render of another key that never commits', () => {
  function scene() {
    let release
    const gate = new Promise((ok) => { release = ok })
    const seen = []
    const h = {}
    function Hold({ on }) { if (on) use(gate); return null }
    function Host() {
      const [key, setKey] = useState('AAA')
      const [, setOther] = useState(0)
      const [v, set] = useKeyedState(key, null)
      seen.push([key, v])
      useLayoutEffect(() => { h.shown = [key, v] })
      Object.assign(h, { setKey, setOther, set })
      return <Hold on={key === 'BBB'} />
    }
    const view = render(<Suspense fallback={<i />}><Host /></Suspense>)
    return { h, seen, view, release: () => act(async () => { release(); await gate }) }
  }

  it('(red first) the value of the key still shown is kept, and writes land on it; once the other key commits it reads its own', async () => {
    const { h, seen, view, release } = scene()
    await act(async () => { h.set('ray') })
    expect(h.shown).toEqual(['AAA', 'ray'])
    seen.length = 0
    await act(async () => { startTransition(() => h.setKey('BBB')) })
    expect(seen, 'SCENE: BBB was rendered').toContainEqual(['BBB', null])
    expect(h.shown, 'SCENE: and never committed').toEqual(['AAA', 'ray'])
    // anything else renders the chart still shown
    await act(async () => { h.setOther((n) => n + 1) })
    expect(h.shown, "a render that was thrown away cleared the shown chart's state").toEqual(['AAA', 'ray'])
    await act(async () => { h.set((cur) => cur + '2') })
    expect(h.shown, 'a write while the other key waits').toEqual(['AAA', 'ray2'])
    await release()
    expect(h.shown, 'the switch lands: a key of its own, nothing of the old one').toEqual(['BBB', null])
    await act(async () => { h.set('box') })
    expect(h.shown).toEqual(['BBB', 'box'])
    await act(async () => { h.setKey('AAA') })
    expect(h.shown, 'nor does it come back with its key').toEqual(['AAA', null])
    view.unmount()
  })

  it('the clear a child makes in the very commit of a new key writes nothing (the drawing overlay lets go of the selection there)', () => {
    let renders = 0
    const log = []
    function Child({ k, clear }) { useLayoutEffect(() => { clear(null) }, [k, clear]); return null }
    function Host({ k }) {
      renders += 1
      const [v, set] = useKeyedState(k, null)
      log.push([k, v])
      return <><button onClick={() => set('ray')} /><Child k={k} clear={set} /></>
    }
    const view = render(<Host k="AAA" />)
    act(() => { view.container.querySelector('button').click() })
    expect(log.at(-1)).toEqual(['AAA', 'ray'])
    renders = 0
    view.rerender(<Host k="BBB" />)
    expect(log.at(-1)).toEqual(['BBB', null])
    expect(renders, 'one render for the switch').toBe(1)
    view.unmount()
  })
})

describe('a write that changes nothing calls React not at all', () => {
  // Right after one of its own updates, a component's next state write cannot be dropped early by React (the fiber's
  // alternate still carries that update's lane): React renders the component and finds nothing changed. In the chart
  // that render is the whole body. Counted here: the host's renders after such an update.
  function host(useIt) {
    let renders = 0
    const view = renderHook(() => {
      renders++
      const [other, setOther] = useState(0)
      const [v, set] = useIt()
      return { other, setOther, v, set }
    })
    return { view, count: () => renders }
  }
  const afterOwnUpdate = (view) => act(() => { view.result.current.setOther((x) => x + 1) })

  it('control: plain useState renders the host for an equal write made right after another update', () => {
    const { view, count } = host(() => useState(null))
    afterOwnUpdate(view)
    const n0 = count()
    act(() => { view.result.current.set((prev) => (prev === null ? prev : null)) })
    expect(count() - n0).toBe(1)
    expect(view.result.current.v).toBe(null)
  })

  it('useQuietState: the equal write is never handed to React, and a real write still lands', () => {
    const { view, count } = host(() => useQuietState(null))
    afterOwnUpdate(view)
    const n0 = count()
    act(() => { view.result.current.set((prev) => (prev === null ? prev : null)) })
    act(() => { view.result.current.set(null) })
    expect(count()).toBe(n0)
    act(() => { view.result.current.set('x') })
    expect(view.result.current.v).toBe('x')
    act(() => { view.result.current.set('y'); view.result.current.set((p) => p + 'z') })
    expect(view.result.current.v).toBe('yz')         // writes of one batch compose in order
    act(() => { view.result.current.set(null) })
    expect(view.result.current.v).toBe(null)
  })

  it('useQuietState compares with the value WRITTEN, not the value rendered: a write back is not dropped', () => {
    const { view } = host(() => useQuietState('a'))
    act(() => {
      view.result.current.set('b')     // written, not rendered yet
      view.result.current.set('a')     // equal to what is on screen, NOT to what was written: it must land
    })
    expect(view.result.current.v).toBe('a')
    act(() => { view.result.current.set('b') })
    expect(view.result.current.v).toBe('b')
  })

  it('useQuietState takes a lazy initial value once', () => {
    let made = 0
    const view = renderHook(() => useQuietState(() => { made++; return { n: 1 } }))
    const first = view.result.current[0]
    view.rerender()
    expect(made).toBe(1)
    expect(view.result.current[0]).toBe(first)
    act(() => { view.result.current[1](first) })     // the object already held: nothing to do
    expect(view.result.current[0]).toBe(first)
  })

  it('useKeyedState: clearing what is already clear renders nothing right after another update', () => {
    let renders = 0
    const view = renderHook(({ k }) => {
      renders++
      const [other, setOther] = useState(0)
      const [v, set] = useKeyedState(k, null)
      return { other, setOther, v, set }
    }, { initialProps: { k: 'AAA|D' } })
    act(() => { view.result.current.set('ray') })
    act(() => { view.rerender({ k: 'BBB|D' }) })
    afterOwnUpdate(view)
    const n0 = renders
    act(() => { view.result.current.set(null) })
    act(() => { view.result.current.set((prev) => (prev === null ? prev : null)) })
    expect(renders).toBe(n0)
    expect(view.result.current.v).toBe(null)
  })
})

// The chart's own wiring, read from the code (comments stripped). A switch made SEVENTEEN writes of the value already
// held per chart in its passive phase (the render-cause probe, 2026-12-22). Each one alone is invisible to a render
// count: React drops it early unless something else is pending on the chart. So each is held by name here; the mounted
// rail (StockChart.switchStateRenders "a switch onto rows the store holds") holds what they add up to.
describe('the chart body clears per-symbol state without writing it (the code)', () => {
  const code = (raw) => raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'`])\/\/.*$/gm, '$1')
  const chart = code(STOCKCHART_SRC)

  it('state a switch must clear is keyed to the symbol (and timeframe); its clearing effect runs with the switch off alone', () => {
    for (const name of ['earningsPopup', 'ipoPopup', 'activeTool', 'selectedId', 'rsPick', 'pinePick']) {
      const set = 'set' + name[0].toUpperCase() + name.slice(1)
      expect(chart, name).toMatch(new RegExp(`const \\[${name}, ${set}\\] = useKeyedState\\(symTfKey, null\\)`))
    }
    for (const name of ['deskCallLevels', 'archiveRefLines']) {
      const set = 'set' + name[0].toUpperCase() + name.slice(1)
      expect(chart, name).toMatch(new RegExp(`const \\[${name}, ${set}\\] = useKeyedState\\(sym, null\\)`))
    }
    expect(chart).toMatch(/const symTfKey = `\$\{sym\}\\u0000\$\{resolvedTf\}`/)
    // the effects they replace, each at its own place, with the switch off alone: a write after every switch's commit
    const clears = [...chart.matchAll(/useClearUnkeyed\(\(\) => \{([^}]*)\}, \[(sym(?:, resolvedTf)?)\]\)/g)]
      .map((m) => [m[1].match(/set\w+\(null\)/g).join(' '), m[2]])
    expect(clears).toEqual([
      ['setDeskCallLevels(null)', 'sym'], ['setArchiveRefLines(null)', 'sym'], ['setRsPick(null)', 'sym, resolvedTf'], ['setPinePick(null)', 'sym, resolvedTf'],
      ['setEarningsPopup(null)', 'sym, resolvedTf'], ['setIpoPopup(null)', 'sym, resolvedTf'], ['setActiveTool(null) setSelectedId(null)', 'sym, resolvedTf'],
    ])
    expect(chart).not.toMatch(/useEffect\(\(\) => \{\s*set(EarningsPopup|IpoPopup|ActiveTool|SelectedId|RsPick|PinePick|DeskCallLevels|ArchiveRefLines)\(null\)[\s\S]{0,60}?\}, \[sym(, resolvedTf)?\]\)/)
  })

  it('the conditional clears go through a setter that does not call React for the value written', () => {
    expect(chart).toMatch(/const \[dpSettingsBars, setDpSettingsBars\] = useQuietState\(null\)/)
    expect(chart).toMatch(/const \[warmingGaveUp, setWarmingGaveUp\] = useQuietState\(false\)/)
    expect(chart).toMatch(/const \[comparisonFramed, setComparisonFramed\] = useQuietState\(NO_FRAMED_COMPARISONS\)/)
    expect(chart).toMatch(/const \[paneLegendKeys, setPaneLegendKeys\] = useQuietState\(NO_PANE_KEYS\)/)
    expect(code(SECONDARY_SRC).match(/const \[state, setState\] = useQuietState\(EMPTY\)/g)).toHaveLength(2)
    expect(code(FUNDAMENTAL_SRC)).toMatch(/const \[state, setState\] = useQuietState\(EMPTY\)/)
    expect(code(MARKETCAP_SRC)).toMatch(/const \[map, setMap\] = useQuietState\(null\)/)
    expect(code(SESSIONEXT_SRC)).toMatch(/const \[state, setState\] = useQuietState\(\{ sym: null, agg: null, ready: false \}\)/)
  })
})

// (2026-12-28, press design B item 4; review of #6669, finding 2) THE SWITCH OFF IS THE CHART WITHOUT THIS FILE: `useState` itself, and the
// clearing effect at the place it always had, so what it runs before and after is what it was
describe('SWITCH uct.press.quietResets off', () => {
  it('keyed state is plain state, cleared by its effect after the key changes, in the order the effects are written', () => {
    const log = []
    const seen = []
    const host = () => renderHook(({ k }) => {
      const [v, set] = useKeyedState(k, null)
      seen.push([k, v])
      useEffect(() => { log.push(`above ${k}`) }, [k])
      useClearUnkeyed(() => { log.push(`clear ${k}`); set(null) }, [k])
      useEffect(() => { log.push(`below ${k}`) }, [k])
      return { v, set }
    }, { initialProps: { k: 'AAA' } })
    __setPressSwitchForTests('quietResets', false)
    const view = host()
    act(() => { view.result.current.set('ray') })
    seen.length = 0; log.length = 0
    act(() => { view.rerender({ k: 'BBB' }) })
    expect(seen, 'the old value for one render, then the clear').toEqual([['BBB', 'ray'], ['BBB', null]])
    expect(log).toEqual(['above BBB', 'clear BBB', 'below BBB'])
    view.unmount()
    // CONTROL, the switch on: no effect at all, and no render that reads the old value
    __setPressSwitchForTests('quietResets', true)
    const on = host()
    act(() => { on.result.current.set('ray') })
    seen.length = 0; log.length = 0
    act(() => { on.rerender({ k: 'BBB' }) })
    expect(seen).toEqual([['BBB', null]])
    expect(log).toEqual(['above BBB', 'below BBB'])
    on.unmount()
  })
  it('an equal write goes to React again', () => {
    __setPressSwitchForTests('quietResets', false)
    let renders = 0
    const q = renderHook(() => { renders++; const [other, setOther] = useState(0); const [v, set] = useQuietState(null); return { other, setOther, v, set } })
    act(() => { q.result.current.setOther((x) => x + 1) })
    const n0 = renders
    act(() => { q.result.current.set((p) => p) })
    expect(renders - n0).toBe(1)
  })
  it('the drawing overlay drops what is empty as it did: a new empty list, and the note box written whatever it holds', () => {
    const src = OVERLAY_SRC.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(src).toMatch(/const noPoints = \(\) => \(pressOn\('quietResets'\) \? NO_POINTS : \[\]\)/)
    expect(src.match(/NO_POINTS/g), 'the frozen list is read through the switch alone').toHaveLength(2)
    expect(src).toMatch(/if \(adjustingId !== null \|\| !pressOn\('quietResets'\)\) setAdjustingId\(null\)/)
  })
})
