import { describe, expect, it } from 'vitest'
import { KINDS, SHELF, kindOfType, shelfGroup } from './families'
import { GROUPS, TYPES, WIDGET_LIST, searchWidgets, shelfOf, widgetDef } from './widgetRegistry'

const typesOf = rows => rows.flatMap(r => (typeof r === 'string' ? [r] : r.of.map(o => o.type)))

describe('the list a widget is picked from', () => {
  it('has every widget in exactly one row, under the part of the list its own entry names', () => {
    const all = Object.entries(SHELF).flatMap(([group, rows]) => typesOf(rows).map(type => [type, group]))
    expect(new Set(all.map(([t]) => t)).size).toBe(all.length)
    expect(all.filter(([t]) => !Object.hasOwn(TYPES, t))).toEqual([])
    const wrong = WIDGET_LIST.filter(w => Object.hasOwn(SHELF, w.group) && shelfGroup(w.id) !== w.group)
    expect(wrong.map(w => `${w.id}: ${w.group}, but in ${shelfGroup(w.id)}`)).toEqual([])
  })
  it('is short: no part of it is longer than a screen, and every kind is a choice of at least two', () => {
    for (const g of GROUPS) expect(shelfOf(g).length, g).toBeLessThanOrEqual(12)
    for (const k of KINDS) {
      expect(k.of.length, k.id).toBeGreaterThanOrEqual(2)
      expect(new Set(k.of.map(o => o.label)).size, k.id).toBe(k.of.length)
      expect(k.name[0], k.id).toBe(k.name[0].toUpperCase())
      expect(k.blurb.endsWith('.'), k.id).toBe(true)
    }
    expect(new Set(KINDS.map(k => k.id)).size).toBe(KINDS.length)
  })
  it('shows every widget there is somewhere, the pieces of the Journal and of the market too', () => {
    const shown = new Set(GROUPS.flatMap(g => shelfOf(g).flatMap(r => (r.of ? r.of.map(o => o.type) : [r.id]))))
    expect(WIDGET_LIST.map(w => w.id).filter(id => !shown.has(id))).toEqual([])
    for (const g of GROUPS) for (const r of shelfOf(g)) if (!r.of) expect(widgetDef(r.id), r.id).toBe(r)
  })
  it('is found by the name of its kind too', () => {
    expect(searchWidgets('by setup').map(w => w.id)).toEqual(expect.arrayContaining(['setup-net', 'setup-win-rate', 'sqn-setup']))
    // the ones that go by the name first, whatever part of the list they are in; one that only mentions it after them
    const found = searchWidgets('by setup')
    expect(found[0].id).toBe('setup-net')
    expect(found.map(w => w.id).indexOf('coach-chat')).toBeGreaterThan(found.map(w => w.id).indexOf('sqn-setup'))
    // "time of day" is how a member asks for the hours, whatever the widgets are called
    expect(searchWidgets('time of day').map(w => w.id)).toEqual(expect.arrayContaining(['hour-net', 'hour-win-rate', 'hour-expectancy', 'hour-trades']))
    expect(kindOfType('hour-net').name).toBe('By hour opened')
    expect(kindOfType('setup-net').name).toBe('By setup')
    expect(kindOfType('trade-log')).toBeNull()
    expect(kindOfType('nothing')).toBeNull()
  })
})
