// H14: credited trader templates are read off the two shipped catalogues and the firm's taxonomy; every credit is a
// field one of them carries (the ask id and theme, the setup's family, the grounding screen), never invented.
import { describe, it, expect } from 'vitest'
import HOUSE from './houseIndicators.json'
import CATALOG from '../engine/ast/starterScans.json'
import { SETUP_GROUPS } from '../../../constants/setupGroups'
import { houseCredit, starterCredit, familyOf, templatesOf } from './traderTemplates'

const bySlug = (slug) => HOUSE.indicators.find((h) => h.slug === slug)

describe('H14 credits', () => {
  it('a house indicator built from a starter ask is credited to that ask by id and theme', () => {
    const h = bySlug('distribution_day_count')
    const ask = HOUSE.starters.asks.find((a) => a.id === h.starter)
    expect(houseCredit(h, HOUSE.starters)).toBe(`UCT house set, built from starter ask ${ask.id} (${ask.theme})`)
    // the theme the house tab already attached is read the same way
    expect(houseCredit({ ...h, theme: ask.theme })).toBe(houseCredit(h, HOUSE.starters))
  })

  it('one with no ask is credited to the house set and nothing more', () => {
    expect(houseCredit(bySlug('flat_base'), HOUSE.starters)).toBe('UCT house set')
    expect(houseCredit({ starter: 'L99' }, HOUSE.starters)).toBe('UCT house set')
  })

  it('a firm starter is credited to its setup, its family in the taxonomy, and its grounding screen', () => {
    const setup = 'Classic Flag/Pullback'
    const spec = CATALOG.starters[setup]
    const family = SETUP_GROUPS.find((g) => g.setups.includes(setup)).label
    expect(familyOf(setup, SETUP_GROUPS)).toBe(family)
    expect(starterCredit(setup, spec, SETUP_GROUPS))
      .toBe(`The firm's ${family} setup "${setup}", grounded in the ${spec.grounding[0].screen} screen`)
    expect(starterCredit('Not A Setup', {}, SETUP_GROUPS)).toBe('The firm\'s setup "Not A Setup"')
  })
})

describe('H14 templatesOf', () => {
  it('every house definition and every shipped starter of a taxonomy setup, house first, each credited', () => {
    const all = templatesOf({ house: HOUSE, catalog: CATALOG, groups: SETUP_GROUPS })
    const houseN = HOUSE.indicators.filter((h) => h.definition).length
    const setupsN = Object.keys(CATALOG.starters).filter((k) => SETUP_GROUPS.some((g) => g.setups.includes(k))).length
    expect(all).toHaveLength(houseN + setupsN)
    expect(all.slice(0, houseN).every((t) => t.kind === 'house' && t.def)).toBe(true)
    expect(all.slice(houseN).every((t) => t.kind === 'setup' && t.tree)).toBe(true)
    expect(all.every((t) => typeof t.credit === 'string' && t.credit.length > 0)).toBe(true)
  })
})
