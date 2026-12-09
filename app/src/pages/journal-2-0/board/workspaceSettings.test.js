import { describe, expect, it } from 'vitest'
import { GAPS, LOOK_KEYS, isCustom, lookOf, stored } from './workspaceSettings'
import * as model from './boardModel'

describe('the Journal settings window\'s choices', () => {
  it('reads the defaults from nothing, and from anything it does not know', () => {
    const def = { spacing: 'roomy', style: 'cards', palette: 'classic', openOn: 'last', drill: true }
    expect(lookOf(undefined)).toEqual(def)
    expect(lookOf({ spacing: 'huge', style: 7, palette: null, openOn: 'b-9', noDrill: 'yes' })).toEqual(def)
    expect(lookOf({ spacing: 'compact', style: 'outlined', palette: 'blue', openOn: 'first', noDrill: true }))
      .toEqual({ spacing: 'compact', style: 'outlined', palette: 'blue', openOn: 'first', drill: false })
  })
  it('stores nothing for a default, so restoring is the same as never having chosen', () => {
    expect(stored('spacing', 'compact')).toEqual(['spacing', 'compact'])
    expect(stored('spacing', 'roomy')).toEqual(['spacing', undefined])
    expect(stored('spacing', 'nonsense')).toEqual(['spacing', undefined])
    expect(stored('drill', false)).toEqual(['noDrill', true])
    expect(stored('drill', true)).toEqual(['noDrill', undefined])
    expect(isCustom({ range: 'ytd', side: 'Long' })).toBe(false)
    expect(isCustom({ palette: 'blue' })).toBe(true)
  })
  it('every choice survives the board model\'s own cleaning, and the filter bar\'s settings are left alone', () => {
    let state = model.setSetting(model.setSetting(model.emptyState ? model.emptyState() : { boards: [], settings: {} }, 'range', 'ytd'), 'side', 'Long')
    for (const [k, v] of [['spacing', 'compact'], ['style', 'outlined'], ['palette', 'blue'], ['openOn', 'first'], ['drill', false]]) {
      const [key, value] = stored(k, v)
      state = model.setSetting(state, key, value)
    }
    expect(lookOf(state.settings)).toEqual({ spacing: 'compact', style: 'outlined', palette: 'blue', openOn: 'first', drill: false })
    for (const k of LOOK_KEYS) state = model.setSetting(state, k, undefined)
    expect(state.settings).toEqual({ range: 'ytd', side: 'Long' })
    expect(GAPS.compact).toBeLessThan(GAPS.roomy)
  })
})
