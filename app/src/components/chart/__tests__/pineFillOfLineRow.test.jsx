// A member script's `fill()` between two lines it draws has its own row under "What it draws": an eye that hides the
// shading and keeps both lines, and the shading's colours. (A fill between two lines that are NOT drawn had one already.)
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { setIndicatorEnabled } from '../engine/instanceControls'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { fillColoursOf, fillThing } from '../engine/drawnColours'

const ID = 'u_fillrow00001'
const HEAD = ['//@version=5', 'indicator("Two lines")', 'len = input.int(14, "Length")',
  'a = ta.sma(close, len) / close', 'b = ta.ema(close, len) / close']
const SHADED = [...HEAD, 'pa = plot(a, "Fast", color.green)', 'pb = plot(b, "Slow", color.red)',
  'fill(pa, pb, color = a > b ? color.new(#089981, 80) : color.new(#F23645, 80))'].join('\n')
const PLAIN = [...HEAD, 'plot(a, "Fast", color.green)', 'plot(b, "Slow", color.red)'].join('\n')

beforeEach(() => { vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1') })
afterEach(() => { cleanup(); registry.clearUserDefinitions(); vi.unstubAllEnvs() })

let latest
function Host({ initial }) {
  const [cs, set] = useState(initial)
  return <ChartSettingsModal open settings={cs} onClose={() => {}} onChange={(next) => { latest = next; set(next) }} scrollTo={`ind:${cs.indicatorInstances.at(-1).instanceId}`} />
}
function open(source) {
  const door = memberPaneDefinition({ source, id: ID, name: 'Two lines' })
  expect(door.ok, door.reason).toBe(true)
  const { errors } = registry.installUserDefinitions([door.definition])
  expect(errors).toEqual([])
  latest = setIndicatorEnabled(mergeChartSettings(JSON.stringify({})), ID, true, registry)
  render(<Host initial={latest} />)
  return door.definition
}
const inst = () => latest.indicatorInstances.at(-1)
const names = () => [...document.body.querySelectorAll('[data-drawn] [class*="drawnName"]')].map((e) => e.textContent)
const label = (f) => f.querySelector('[class*="insFieldLabel"]').textContent

describe('a fill between two lines a member script draws', () => {
  it('⭐ is a row of its own, after the lines, with its colours and its own eye', () => {
    const def = open(SHADED)
    const host = def.plots.find((p) => p.fill)
    expect(names()).toEqual(['Fast', 'Slow', 'Fill between Fast and Slow'])
    const row = document.body.querySelector(`[data-drawn="${fillThing(host.key)}"]`)
    expect(row.querySelector('[data-sample]').dataset.sample).toBe('area')
    expect([...row.querySelectorAll('[data-field]')].map(label)).toEqual(['Fill when true', 'Fill otherwise'])
    // the line it is declared on no longer lists the shading's colours as its own
    const line = document.body.querySelector(`[data-drawn="${host.key}"]`)
    expect([...line.querySelectorAll('[data-field^="__drawn__:"]')]).toEqual([])
    // the eye switches the shading off on this chart and leaves both lines as they were
    fireEvent.click(within(row).getByRole('switch'))
    expect(inst().presentation.drawn).toEqual({ [fillThing(host.key)]: { hidden: true } })
    expect(inst().presentation.plots).toBeUndefined()
    fireEvent.click(within(document.body.querySelector(`[data-drawn="${fillThing(host.key)}"]`)).getByRole('switch'))
    expect((inst().presentation || {}).drawn).toBeUndefined()
  })
  it('a colour picked on the fill row is the shading\'s, kept where the chart reads it', () => {
    const def = open(SHADED)
    const host = def.plots.find((p) => p.fill)
    const row = document.body.querySelector(`[data-drawn="${fillThing(host.key)}"]`)
    fireEvent.click(row.querySelector('[data-field$="|#089981"] [data-color-swatch]'))
    const box = screen.getByLabelText('Hex color')
    fireEvent.change(box, { target: { value: '0000FF' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    fireEvent.blur(box)
    expect(inst().presentation.colors).toEqual({ [host.key]: { '#089981': '#0000FF' } })
  })
  it('control: the same two lines with no fill list two rows and nothing else', () => {
    open(PLAIN)
    expect(names()).toEqual(['Fast', 'Slow'])
    expect(document.body.querySelector('[data-drawn^="fill:"]')).toBeNull()
  })
})

describe('whose colour it is', () => {
  const G = '#089981'
  const R = '#F23645'
  it('the fill\'s alone: one the line wears too stays the line\'s', () => {
    const fill = { with: 'b', colorMode: 'column:x', colorUp: G, colorDown: R }
    expect(fillColoursOf({ key: 'a', color: '$c', fill }).map((c) => c.from)).toEqual([G, R])
    expect(fillColoursOf({ key: 'a', color: G, fill }).map((c) => c.from)).toEqual([R])
    expect(fillColoursOf({ key: 'a', color: G })).toEqual([])
    expect(fillColoursOf({ key: 'a', hidden: true, fill })).toEqual([])
  })
  it('a colour the script computes is the fill\'s only when the line computes none', () => {
    const fill = { with: 'b', colorMode: 'column:x', colorPacked: {} }
    expect(fillColoursOf({ key: 'a', color: '$c', fill }, [G]).map((c) => c.from)).toEqual([G])
    expect(fillColoursOf({ key: 'a', colorPacked: {}, fill }, [G])).toEqual([])
  })
})
