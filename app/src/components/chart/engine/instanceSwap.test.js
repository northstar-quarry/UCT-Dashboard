import { describe, expect, it } from 'vitest'
import { isOnChart, swapInstances } from './instanceSwap'
import { addInstance, setInstanceHidden, setInstancePanePosition, setInstanceDisplayTarget } from './instanceControls'
import * as registry from './nativeRegistry'
import { resolvePaneOrder, setPaneOrder, storedPaneOrder } from './paneOrder'
import { setPaneSizes, storedPaneSizes } from './paneSizes'
import { paneOwnKeys } from './displayTarget'
import { mergeChartSettings } from '../chartDefaults'

const live = (cs) => cs.indicatorInstances.filter((i) => i && i.defId && !i.deleted)
const idOf = (cs, defId) => live(cs).find((i) => i.defId === defId)?.instanceId
// three panes; the middle one is replaced
const base = ['rsi', 'macd', 'mfi'].reduce((cs, d) => addInstance(cs, d, registry), { ...mergeChartSettings({}), indicatorInstances: [] })
const panes = (cs) => resolvePaneOrder(cs, [...paneOwnKeys(live(cs), cs)], { volumePane: true })

describe('swapInstances', () => {
  it('takes the same pane slot, with no arrangement stored', () => {
    const before = panes(base); const old = idOf(base, 'macd')
    const out = swapInstances(base, 'macd', 'cci', registry)
    expect(live(out).map((i) => i.defId).sort()).toEqual(['cci', 'mfi', 'rsi'])
    expect(panes(out)).toEqual(before.map((k) => (k === old ? idOf(out, 'cci') : k)))
  })
  it("takes the slot and the height of the member's own arrangement", () => {
    const old = idOf(base, 'macd')
    const arranged = setPaneSizes(setPaneOrder(base, [old, 'price', 'volume', idOf(base, 'mfi'), idOf(base, 'rsi')]), { [old]: 0.3 })
    const out = swapInstances(arranged, 'macd', 'cci', registry)
    expect(storedPaneOrder(out)[0]).toBe(idOf(out, 'cci'))
    expect(panes(out)).toHaveLength(5)
    expect(storedPaneSizes(out)).toEqual({ [idOf(out, 'cci')]: 0.3 })
  })
  it('keeps hidden, above the candles, and where the member moved it', () => {
    const old = idOf(base, 'macd')
    const cs = setInstanceHidden(setInstancePanePosition(base, old, 'above', registry), old, true, registry)
    const got = live(swapInstances(cs, 'macd', 'cci', registry)).find((i) => i.defId === 'cci')
    expect(got.hidden).toBe(true)
    expect(got.placement.position).toBe('above')
    const onPrice = setInstanceDisplayTarget(base, old, 'price', registry)
    expect(live(swapInstances(onPrice, 'macd', 'cci', registry)).find((i) => i.defId === 'cci').placement.target).toBe('price')
  })
  it('every copy on the chart is replaced', () => {
    const out = swapInstances(addInstance(base, 'macd', registry), 'macd', 'cci', registry)
    expect(live(out).map((i) => i.defId).sort()).toEqual(['cci', 'cci', 'mfi', 'rsi'])
  })
  it('CONTROL: nothing to replace, or nothing to put there, changes nothing', () => {
    expect(isOnChart(base, 'cci')).toBe(false)
    expect(swapInstances(base, 'cci', 'macd', registry)).toBe(base)
    expect(swapInstances(base, 'macd', 'no_such_definition', registry)).toBe(base)
    expect(swapInstances(base, 'macd', 'macd', registry)).toBe(base)
  })
})
