import { describe, it, expect } from 'vitest'
import { mergeChartSettings } from '../chartDefaults'
import { studiesCollapsedOf, withStudiesCollapsed } from './studiesCollapsed'

const roundTrip = (cs) => mergeChartSettings(JSON.stringify(cs))

describe('the indicator rows fold, per chart', () => {
  it('shows the rows unless a chart stored true', () => {
    for (const cs of [null, {}, { header: {} }, { header: { studiesCollapsed: 'yes' } }]) expect(studiesCollapsedOf(cs)).toBe(false)
    expect(studiesCollapsedOf({ header: { studiesCollapsed: true } })).toBe(true)
  })
  it('a fold survives the save and the read', () => {
    expect(studiesCollapsedOf(roundTrip(withStudiesCollapsed(mergeChartSettings('{}'), true)))).toBe(true)
  })
  it('opening again leaves no key behind, and every other header setting alone', () => {
    const start = mergeChartSettings(JSON.stringify({ header: { legendMode: 'always' } }))
    const back = withStudiesCollapsed(withStudiesCollapsed(start, true), false)
    expect(back).toEqual(start)
    expect('studiesCollapsed' in back.header).toBe(false)
  })
  it('writes nothing when nothing changes', () => {
    const cs = mergeChartSettings('{}')
    expect(withStudiesCollapsed(cs, false)).toBe(cs)
  })
})
