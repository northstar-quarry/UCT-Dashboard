import { describe, expect, it } from 'vitest'
import { PARTS, PARTS_GROUP } from './parts'
import { BOUND_PARTS } from './PartWidget'
import { GROUPS, TYPES, WIDGETS, cardFor, searchWidgets } from './widgetRegistry'
import catalogue from './catalogue.json'

describe('the Journal\'s own pieces as board widgets', () => {
  it('every piece has a component bound to it, and nothing is bound that is not listed', () => {
    expect(PARTS.map(p => p.part).sort()).toEqual([...BOUND_PARTS].sort())
  })
  it('sits in the one widget list beside the engine\'s widgets, under its own group, with no id used twice', () => {
    expect(GROUPS[0]).toBe(PARTS_GROUP)
    for (const p of PARTS) {
      expect(WIDGETS[p.id]).toBe(p)
      expect(TYPES[p.id]).toEqual({ minW: p.minW, minH: p.minH, w: p.w, h: p.h })
      expect(catalogue.widgets.some(w => w.id === p.id)).toBe(false)
      expect(searchWidgets(p.name).map(w => w.id)).toContain(p.id)
    }
  })
  it('asks the engine for nothing', () => {
    for (const p of PARTS) expect(cardFor({ id: 'w-1', type: p.id }, { range: 'ytd', scope: { sides: ['Long'] } })).toBeNull()
  })
})
