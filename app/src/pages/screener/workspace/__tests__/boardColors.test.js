// The colours of a board: worked out when it is drawn, never stored on its widgets.
import { describe, expect, test } from 'vitest'
import { WIDGET_REGISTRY } from '../../../../widgets/registry'
import { CHART_THEME_BY_ID } from '../../../../components/chart/chartThemes'
import { widgetOwnChrome } from '../../../charts/widgetChrome'
import { HAS_OWN_SETTINGS, isOwnLook } from '../../../charts/density/WidgetSettingsWindow'
import { settingsAreOwn } from '../../../charts/density/widgetDefaults'
import { boardColors, dress, rejoin, undress, withValues } from '../boardColors'
import { RESULTS, SCREENER_WIDGETS } from '../widgetTypes'

const CHART = { background: '#102030', bgMode: 'solid' }
const W = (type, opts, more) => ({ id: `w-${type}`, type, x: 0, y: 0, w: 6, h: 6, color: 'A', ...(opts ? { opts } : {}), ...more })
const id = Object.keys(CHART_THEME_BY_ID)[0]

test('a board with nothing chosen wears the chart, a theme only when matching is off, and else nothing', () => {
  expect(boardColors({}, CHART).bg).toBe('#102030')
  expect(boardColors({ theme: { id } }, CHART).bg).toBe('#102030')
  expect(boardColors({ match: false, theme: { id } }, CHART).id).toBe(id)
  expect(boardColors({ match: false }, CHART)).toBeNull()
  expect(boardColors({ match: false, theme: { id: 'gone' } }, CHART)).toBeNull()
})

test('every widget of the Screener is one the Charts frame, themes and settings window know', () => {
  const colors = boardColors({}, CHART)
  for (const type of Object.keys(SCREENER_WIDGETS)) {
    expect(WIDGET_REGISTRY[type], `${type} is a Charts widget's name`).toBeUndefined()
    const w = dress([W(type)], colors)[0]
    expect(w.opts.settings, type).toMatchObject({ bg: '#102030' })
    expect(w.opts.settings.upColor, type).toBe(colors.up)
    expect(widgetOwnChrome(w, 'default')?.canvas ?? JSON.stringify(widgetOwnChrome(w, 'default')), type).toContain('#102030')
    expect(HAS_OWN_SETTINGS.has(type) && settingsAreOwn(type), type).toBe(true)
    expect(isOwnLook(w, 'default', true), type).toBe(false)
  }
})

test('a theme for the whole board takes in a widget with colours of its own, and its tabs; the rest of its settings stay', () => {
  const own = { ownLook: true, rows: 'line', settings: { bg: '#334455', textColor: '#ff0000', fontSize: 13 } }
  const w = W(RESULTS, own, { wtabs: [{ id: 't', type: 'screenWhy', opts: { ownLook: true, settings: { bg: '#334455' } } }, { id: 'u', type: 'chart' }] })
  const back = rejoin(w)
  expect(back.opts).toEqual({ rows: 'line', settings: { fontSize: 13 } })
  expect(back.wtabs.map(t => t.opts)).toEqual([{}, undefined])
  expect(rejoin(back)).toBe(back)
})

describe('what a widget writes back', () => {
  const colors = boardColors({}, CHART)
  const drawn = w => dress([w], colors)[0]
  test('the borrowed colours come off, and what it wrote stays', () => {
    const w = W(RESULTS, { rows: 'line', settings: { fontSize: 13 } })
    const d = drawn(w)
    expect(d.opts.settings.bg).toBe('#102030')
    expect(undress(w, { ...d, opts: { ...d.opts, rows: 'cards' } }, colors).opts).toEqual({ rows: 'cards', settings: { fontSize: 13 } })
  })
  test('colours it had before the board had any are kept underneath', () => {
    const w = W(RESULTS, { settings: { bg: '#334455' } })
    expect(undress(w, drawn(w), colors)).toEqual(w)
  })
  test('a colour the member changes makes it a widget with its own look, whole', () => {
    const w = W(RESULTS)
    const d = drawn(w)
    const kept = undress(w, { ...d, opts: { ...d.opts, settings: { ...d.opts.settings, textColor: '#ff0000' } } }, colors)
    expect(kept.opts).toMatchObject({ ownLook: true, settings: { textColor: '#ff0000', bg: '#102030' } })
    expect(dress([kept], colors)[0]).toBe(kept)
  })
  test('a reset goes back to the board', () => {
    const w = W(RESULTS, { ownLook: true, rows: 'line', settings: { bg: '#334455' } })
    expect(undress(w, { ...w, opts: { rows: 'line', settings: null } }, colors).opts).toEqual({ rows: 'line' })
  })
  test('a tab is told apart from the widget it is in, and a new one is stored as it came', () => {
    const w = W(RESULTS, null, { wtabs: [{ id: 't1', type: 'news', opts: {} }] })
    const d = drawn(w)
    const next = { ...d, wtabs: [{ ...d.wtabs[0], opts: { ...d.wtabs[0].opts, settings: { ...d.wtabs[0].opts.settings, textColor: '#ff0000' } } }, { id: 't2', type: 'news', opts: { x: 1 } }] }
    const kept = undress(w, next, colors)
    expect(kept.opts).toEqual({})
    expect(kept.wtabs[0].opts.ownLook).toBe(true)
    expect(kept.wtabs[1]).toEqual({ id: 't2', type: 'news', opts: { x: 1 } })
  })
  test('with no board colours it is stored as written, and a chart always is', () => {
    const next = W(RESULTS, { settings: { bg: '#111111' } })
    expect(undress(W(RESULTS), next, null)).toBe(next)
    const chart = W('chart', { settings: { background: '#111111' } })
    expect(undress(W('chart'), chart, colors).opts).toBe(chart.opts)
  })
})

test('replacing a value keeps the live ones live', () => {
  let n = 1
  const live = { get groupSyms() { return n }, a: 1 }
  const out = withValues(live, { a: 2 })
  n = 5
  expect([out.groupSyms, out.a]).toEqual([5, 2])
})
