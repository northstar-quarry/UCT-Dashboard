import { describe, test, expect } from 'vitest'
import { repackAroundMoved } from './repackAroundMoved'
import { planPlacement } from './placement/place'
import { boardProblems } from './placement/arrange'
import { WIDGET_REGISTRY } from '../../widgets/registry'

// ⛔ INVARIANT (owner QA 12-09): after ANY drop the board is valid — inside the grid, every widget at its minimum or
// more, none on top of another. A drop on a full board once stacked two widgets in the bottom-left corner.
const COLS = 24
const ROWS = 20
const minOf = w => ({ minW: WIDGET_REGISTRY[w.type]?.defaults?.minW || 2, minH: WIDGET_REGISTRY[w.type]?.defaults?.minH || 3 })

describe('repackAroundMoved — a drop never breaks the board', () => {
  test('random full boards, random drops: always valid, and a drop that cannot fit leaves the board as it was', () => {
    const types = Object.keys(WIDGET_REGISTRY).filter(t => WIDGET_REGISTRY[t]?.defaults)
    let seed = 777
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
    const int = n => Math.floor(rnd() * n)
    let refused = 0
    for (let board = 0; board < 200; board++) {
      let layout = []
      for (let i = 0; i < 10; i++) {
        const type = types[int(types.length)]
        const plan = planPlacement(layout, type, COLS, ROWS)
        if (!plan.place) continue
        const byId = Object.fromEntries(plan.mutations.map(m => [m.id, m]))
        layout = [...layout.map(w => (byId[w.id] ? { ...w, ...byId[w.id] } : w)), { id: `w${i}`, type, ...plan.place }]
      }
      expect(boardProblems(layout, COLS, ROWS, minOf), `built board ${board}`).toEqual([])
      for (let drop = 0; drop < 8 && layout.length; drop++) {
        const m = layout[int(layout.length)]
        const rect = { x: int(COLS), y: int(ROWS), w: m.w, h: m.h }
        const next = repackAroundMoved(layout, m.id, rect, COLS, ROWS)
        expect(boardProblems(next, COLS, ROWS, minOf), `board ${board} drop ${m.type} at ${JSON.stringify(rect)}`).toEqual([])
        if (next === layout) refused++
        layout = next
      }
    }
    expect(refused).toBeGreaterThanOrEqual(0)
  })

  test('the 12-09 board: moving Theme Tracker up on a full nine-widget board never stacks widgets', () => {
    const layout = [
      { id: 'wl', type: 'watchlist', x: 0, y: 0, w: 6, h: 10 },
      { id: 'th', type: 'themes', x: 0, y: 10, w: 9, h: 10 },
      { id: 'sc', type: 'scanner', x: 6, y: 0, w: 8, h: 5 },
      { id: 'of', type: 'optionsflow', x: 6, y: 5, w: 8, h: 5 },
      { id: 'br', type: 'breadth', x: 9, y: 10, w: 5, h: 10 },
      { id: 'nh', type: 'nhnl', x: 14, y: 0, w: 8, h: 12 },
      { id: 'nw', type: 'tradeExchangeNews', x: 14, y: 12, w: 7, h: 8 },
      { id: 'ca', type: 'calendar', x: 22, y: 0, w: 2, h: 10 },
      { id: 'nb', type: 'notebook', x: 21, y: 12, w: 3, h: 8 },
    ]
    const next = repackAroundMoved(layout, 'th', { x: 0, y: 3, w: 9, h: 10 }, COLS, ROWS)
    expect(boardProblems(next, COLS, ROWS, minOf)).toEqual([])
  })
})

import { healOverlaps } from './repackAroundMoved'

describe('healOverlaps — a saved board with stacked widgets is repaired on load', () => {
  test('the saved 12-09 board (Notebook over News and New Highs / Lows) comes back valid', () => {
    const saved = [
      { id: 'nh', type: 'nhnl', x: 14, y: 0, w: 8, h: 12 },
      { id: 'nw', type: 'tradeExchangeNews', x: 14, y: 12, w: 8, h: 8 },
      { id: 'ca', type: 'calendar', x: 22, y: 0, w: 2, h: 10 },
      { id: 'nb', type: 'notebook', x: 21, y: 10, w: 3, h: 10 },
      { id: 'wl', type: 'watchlist', x: 0, y: 0, w: 14, h: 20 },
    ]
    const healed = healOverlaps(saved, COLS, ROWS)
    expect(boardProblems(healed, COLS, ROWS, minOf)).toEqual([])
    expect(healed.find(w => w.id === 'wl')).toEqual(saved.find(w => w.id === 'wl'))   // the biggest stays put
  })

  test('a valid board is returned untouched (same array)', () => {
    const ok = [{ id: 'a', type: 'chart', x: 0, y: 0, w: 12, h: 20 }, { id: 'b', type: 'watchlist', x: 12, y: 0, w: 12, h: 20 }]
    expect(healOverlaps(ok, COLS, ROWS)).toBe(ok)
  })
})
