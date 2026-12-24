// Where a Results widget keeps its screen, and what a link may and may not do to it.
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { createWidgetHome, keptIn } from '../widgetHome'
import { backFromBuilder, clearArrivalFromAddress, handToBuilder, readArrival } from '../arrival'
import { stateOfSpec } from '../../shell/useScreenSpec'
import { encodeSpec } from '../../shell/specUrl'
import { rememberNamed } from '../../focus/screenHome'

const SPEC = { filters: [{ key: 'price', op: 'gte', min: 10 }, { key: 'universe', op: 'in', values: ['uct'] }], sort: { key: 'rs_rank', dir: 'desc' }, view: 'overview' }
const SCREEN = { id: 'leaders', name: 'Leaders', kind: 'starter', spec: SPEC }
const home = over => createWidgetHome({ opts: null, keep: () => {}, ask: async () => ({}), ...over })
const specOf = h => renderHook(() => h.useSpec({})).result.current

beforeEach(() => { sessionStorage.clear(); window.history.replaceState(null, '', '/screener') })

describe('a widget', () => {
  it('with nothing kept is bare, and lands on the pinned screen it was given', () => {
    const h = home({ opts: { nth: 2, rows: 'line' } })
    expect([h.isBare(), h.nth, h.screen({})]).toEqual([true, 2, null])
    expect(specOf(h).filters).toEqual({})
    expect(home({ opts: { nth: -1 } }).nth).toBe(0)
  })
  it('opens on what it kept, under its name, and never in the address bar', () => {
    const h = home({ opts: { spec: SPEC, screen: SCREEN } })
    expect([h.isBare(), h.screen({})?.name]).toEqual([false, 'Leaders'])
    const { result } = renderHook(() => h.useSpec({}))
    expect(result.current.baseSpec).toEqual(SPEC)
    act(() => { result.current.setFilter('price', { op: 'gte', min: 20 }) })
    expect(result.current.filters.price.min).toBe(20)
    expect(window.location.search).toBe('')
    expect(SPEC.filters[0].min).toBe(10) // what was kept is copied, never edited in place
  })
  it('a link shows its own screen, and what the widget kept is still there to go back to', () => {
    const opts = { spec: SPEC, screen: SCREEN }
    const other = { filters: [{ key: 'price', op: 'lte', max: 5 }] }
    const visiting = home({ opts, visit: { spec: other, screen: null } })
    expect(specOf(visiting).filters).toEqual({ price: { op: 'lte', max: 5 } })
    expect([visiting.isBare(), visiting.screen({})]).toEqual([false, null])
    expect(keptIn(opts)).toEqual(opts)
  })
  it('a link from the address bar goes by the name that screen has in this tab', () => {
    rememberNamed(SCREEN)
    const h = home({ visit: { state: stateOfSpec(SPEC) } })
    expect(h.screen(SPEC)?.name).toBe('Leaders')
    expect(h.screen({ filters: [] })).toBe(null)
  })
  it('ignores a kept screen that is not one', () => {
    for (const bad of [null, {}, { spec: 'x' }, { spec: [] }]) expect(keptIn(bad)).toBe(null)
    expect(keptIn({ spec: SPEC, screen: 'x' })).toEqual({ spec: SPEC, screen: null })
  })
})

describe('the address', () => {
  const state = stateOfSpec(SPEC)
  it('reads a screen or a shared one, and is cleared of both and nothing else', () => {
    expect(readArrival('?tab=1')).toBe(null)
    expect(readArrival(`?s=${encodeSpec(state)}`).state.filters.price).toEqual({ op: 'gte', min: 10 })
    expect(typeof readArrival('?screen=abc').wait).toBe('function')
    window.history.replaceState(null, '', '/screener?tab=1&s=x&screen=y')
    clearArrivalFromAddress()
    expect(window.location.search).toBe('?tab=1')
  })
  it('hands the scan builder the open screen, and an unchanged one coming back is not a visit', () => {
    const sent = handToBuilder(state)
    expect(readArrival().state.filters).toEqual(state.filters)
    expect(backFromBuilder(sent)).toBe(null)
    expect(window.location.search).toBe('')
  })
  it('a different screen coming back opens as a visit', () => {
    const sent = handToBuilder(state)
    handToBuilder({ ...state, filters: { price: { op: 'gte', min: 50 } } })
    expect(backFromBuilder(sent).state.filters).toEqual({ price: { op: 'gte', min: 50 } })
  })
  it('a builder left with nothing chosen brings nothing back', () => {
    expect(handToBuilder(null)).toBe('')
    expect(backFromBuilder('')).toBe(null)
    const sent = handToBuilder(state)
    handToBuilder(undefined)
    expect(backFromBuilder(sent)).toBe(null)
  })
})
