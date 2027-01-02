import { describe, expect, it } from 'vitest'
import { PRESETS, SCREEN_ROWS } from './presets'
import { TYPES, WIDGETS } from './widgetRegistry'
import { nameW } from '../components/notebook/widgets/builtViews/svg'
import { COLS, boardFromPreset, isDocked, overlaps, rowsOf, sanitize, settle } from './boardModel'

describe('the preset boards', () => {
  it('has starters, and every id is one of a kind', () => {
    expect(PRESETS.filter(p => p.starter).length).toBeGreaterThanOrEqual(1)
    expect(new Set(PRESETS.map(p => p.id)).size).toBe(PRESETS.length)
  })
  it.each(PRESETS.map(p => [p.id, p]))('%s uses only real widgets, laid inside the grid at or over their minimum', (_id, p) => {
    expect(p.name).toBeTruthy()
    expect(p.blurb.endsWith('.')).toBe(true)
    for (const w of p.widgets) {
      expect(WIDGETS[w.type], w.type).toBeTruthy()
      expect(w.x >= 0 && w.x + w.w <= COLS).toBe(true)
      expect(w.w).toBeGreaterThanOrEqual(TYPES[w.type].minW)
      expect(w.h).toBeGreaterThanOrEqual(TYPES[w.type].minH)
    }
  })
  it.each(PRESETS.map(p => [p.id, p]))('%s is drawn exactly as it was laid: nothing overlaps and nothing has to move', (_id, p) => {
    const slots = p.widgets.filter(w => w.tabOf === undefined)
    slots.forEach((a, i) => slots.forEach((b, j) => { if (i < j) expect(overlaps(a, b), `${a.type} over ${b.type}`).toBe(false) }))
    const board = boardFromPreset(p, 'b-x', TYPES)
    expect(board.widgets).toHaveLength(p.widgets.length)
    const laid = p.widgets.map((w, i) => ({ ...w, id: `w-x-${i + 1}` })).filter(w => w.tabOf === undefined)
    for (const w of settle(laid)) {
      const got = board.widgets.find(o => o.id === w.id)
      const src = laid.find(o => o.id === w.id)
      expect([got.x, got.y, got.w, got.h], src.type).toEqual([src.x, src.y, src.w, src.h])
    }
  })
  it.each(PRESETS.map(p => [p.id, p]))('%s is one screen, every column used from top to bottom', (_id, p) => {
    const board = boardFromPreset(p, 'b-x', TYPES)
    expect(rowsOf(board.widgets)).toBe(SCREEN_ROWS)
    const slots = board.widgets.filter(w => !isDocked(w))
    expect(slots.reduce((n, w) => n + w.w * w.h, 0)).toBe(COLS * SCREEN_ROWS)
  })
  // A tablet held upright (820 wide) is the narrowest screen that draws a third of a board as a third: a column is 67px there,
  // the card's "…" and edges take 62 and a letter about 6.6 (measured 2026-12-28, "Days by weekday" was cut off). A short name still takes
  // 44 (a finger), and the last 18 of the row fade out (2027-01-01: "Hold time" stood in the fade).
  it('gives tabs that share a slot names that fit side by side on a tablet', () => {
    const tight = PRESETS.flatMap(p => p.widgets.map((host, i) => {
      const names = [host, ...p.widgets.filter(w => w.tabOf === i)].map(w => w.title || WIDGETS[w.type].name)
      const need = names.reduce((n, name) => n + Math.max(44, name.length * 6.6 + 16), 18)
      return names.length > 1 && need > host.w * 67 - 62 ? `${p.id}: ${names.join(' | ')}` : null
    }).filter(Boolean))
    expect(tight).toEqual([])
  })
  // Insights counts the hour a trade was CLOSED in, a board the hour it was opened in, and both said "Hour": 10 AM green here and red there.
  it('an hour says which one it is: the hour the trades were opened in', () => {
    const byHour = Object.values(WIDGETS).filter(w => w.plan?.split?.by === 'entry_hour_et')
    expect(byHour.map(w => w.name)).toEqual(['Net by hour opened', 'Win rate by hour opened', 'Expectancy by hour opened', 'Trades by hour opened'])
    const given = PRESETS.flatMap(p => p.widgets).filter(w => byHour.some(d => d.id === w.type) && w.title)
    expect(given.map(w => w.title)).toEqual(['Hour opened'])
  })
  // The four figures along the top stand in twos on a phone: 178px each, of which the edges and the "…" take 74 (measured 2026-12-28,
  // where "Drawdown to expect" stood on two lines, 122px, and pushed its figure under the others'). nameW counts every letter at its
  // group's widest: 7% more than a title is.
  it('gives the small figures along the top names that stay on one line on a phone', () => {
    const tooWide = name => nameW(name, 12.5) * 0.93 > 178 - 74
    expect(PRESETS.flatMap(p => p.widgets.filter(w => w.w === 3 && w.h === 3).map(w => w.title || WIDGETS[w.type].name)).filter(tooWide)).toEqual([])
    const seen = ['Drawdown to expect', 'Best and worst trade', 'Win rate you need']
    expect(seen.filter(tooWide)).toEqual(seen)             // CONTROL: the three that were seen to break
  })
  it.each(PRESETS.map(p => [p.id, p]))('%s puts each of its tabs in the slot it names', (_id, p) => {
    const board = boardFromPreset(p, 'b-x', TYPES)
    p.widgets.forEach((w, i) => expect(board.widgets.find(o => o.id === `w-x-${i + 1}`).opts?.dock).toBe(w.tabOf === undefined ? undefined : `w-x-${w.tabOf + 1}`))
  })
  it('opens a new member on the starters', () => {
    const s = sanitize(null, { presets: PRESETS, types: TYPES })
    expect(s.boards.map(b => b.preset)).toEqual(PRESETS.filter(p => p.starter).map(p => p.id))
  })
})
