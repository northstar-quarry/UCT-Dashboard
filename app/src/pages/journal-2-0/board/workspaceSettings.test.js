import { describe, expect, it } from 'vitest'
import { LOOK_KEYS, isCustom, lookOf, stored } from './workspaceSettings'
import * as model from './boardModel'

describe('the Journal settings window\'s choices', () => {
  it('reads the defaults from nothing, and from anything it does not know', () => {
    const def = { lookFrom: 'charts', openOn: 'last', drill: true }
    expect(lookOf(undefined)).toEqual(def)
    expect(lookOf({ lookFrom: 'mine', openOn: 'b-9', noDrill: 'yes' })).toEqual(def)
    expect(lookOf({ lookFrom: 'own', openOn: 'first', noDrill: true })).toEqual({ lookFrom: 'own', openOn: 'first', drill: false })
    // the up and down colours are the whole app's choice now (journalLook.js reads an old one); Restore still clears it
    expect(lookOf({ palette: 'blue' })).toEqual(def)
    // the Journal's old two look settings are gone: a stored value is read as nothing
    expect(lookOf({ spacing: 'compact', style: 'outlined' })).toEqual(def)
  })
  it('stores nothing for a default, so restoring is the same as never having chosen', () => {
    expect(stored('lookFrom', 'own')).toEqual(['lookFrom', 'own'])
    expect(stored('lookFrom', 'charts')).toEqual(['lookFrom', undefined])
    expect(stored('lookFrom', 'nonsense')).toEqual(['lookFrom', undefined])
    expect(stored('drill', false)).toEqual(['noDrill', true])
    expect(stored('drill', true)).toEqual(['noDrill', undefined])
    expect(isCustom({ range: 'ytd', side: 'Long' })).toBe(false)
    expect(isCustom({ palette: 'blue' })).toBe(true)
    expect(isCustom({ lookFrom: 'own' })).toBe(true)
    expect(isCustom({ noDrill: true })).toBe(true)
    // a choice of another tab, and values nothing reads, are nothing to restore
    expect(isCustom({ openOn: 'first', lookFrom: 'mine', palette: 'green', noDrill: 'yes' })).toBe(false)
  })
  it('every choice survives the board model\'s own cleaning, and Restore leaves the other tab\'s and the filter bar\'s alone', () => {
    let state = model.setSetting(model.setSetting(model.emptyState ? model.emptyState() : { boards: [], settings: {} }, 'range', 'ytd'), 'side', 'Long')
    for (const [k, v] of [['lookFrom', 'own'], ['openOn', 'first'], ['drill', false]]) {
      const [key, value] = stored(k, v)
      state = model.setSetting(state, key, value)
    }
    expect(lookOf(state.settings)).toEqual({ lookFrom: 'own', openOn: 'first', drill: false })
    state = model.setSetting(state, 'palette', 'blue')
    for (const k of LOOK_KEYS) state = model.setSetting(state, k, undefined)
    expect(state.settings).toEqual({ range: 'ytd', side: 'Long', openOn: 'first' })
  })
})
