import { describe, expect, it } from 'vitest'
import { MARKET_GROUP, PARTS, PARTS_GROUP } from './parts'
import { BOUND_PARTS } from './PartWidget'
import { GROUPS, TYPES, WIDGETS, WIDGET_LIST, cardFor, searchWidgets, widgetIcon } from './widgetRegistry'
import { UICON_NAMES } from '../../../components/ui/UIcon'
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

describe('the market widgets and the title-bar glyphs', () => {
  it('the market widgets come right after the Journal\'s own pieces, and only they are marked as market', () => {
    expect(GROUPS[1]).toBe(MARKET_GROUP)
    const market = PARTS.filter(p => p.group === MARKET_GROUP)
    expect(market.map(p => p.id).sort()).toEqual(['chart', 'market-breadth', 'market-context', 'market-indexes', 'regime'])
    expect(PARTS.filter(p => p.market).map(p => p.id).sort()).toEqual(market.map(p => p.id).sort())
  })
  it('every widget in the list has a glyph the icon set draws', () => {
    const names = new Set(UICON_NAMES)
    const missing = [...WIDGET_LIST, WIDGETS.saved].filter(w => !names.has(widgetIcon(w))).map(w => `${w.id}: ${widgetIcon(w)}`)
    expect(missing).toEqual([])
  })
  it('a widget\'s glyph follows what it draws: a line is the equity glyph, a table the rows glyph', () => {
    expect(widgetIcon(WIDGETS['equity-curve'])).toBe('equity')
    expect(widgetIcon(WIDGETS['symbol-table'])).toBe('rows')
    expect(widgetIcon(WIDGETS['trade-log'])).toBe('rows')
    expect(widgetIcon(WIDGETS['market-breadth'])).toBe('breadth')
    expect(widgetIcon(null)).toBe('board')
  })
})
