// (2026-12-28, the press profile, design A, part 3) WHICH HIDDEN PANES FIT THEIR HEADER EARLY (./earlyFit earlyFitNow, asked
// by ChartPane for useRowLadder `earlyNow`): a pane on a layer a list row aimed, while that aim lasts, with the switch on
// and the page's press draws within budget.
//   Y1 a row-aimed layer, the switch on: yes, until the aim ends (the very ms it ends: no)
//   Y2 the switch off: no (the fit waits for the quiet batch or the show, as before)
//   Y3 no layer handle, a layer no row aimed, a layer only a decided typed name aims (its own rule): no
//   Y4 a page whose press draws are over budget: no
//   Y7 never with design B's `uct.press.headerInRender` on, the early fit on by default or by its key (review of #6669, finding 9)
//   Y5 ChartPane hands the ladder that answer for its own layer (the source as written)
//   Y6 (2026-12-29) with nothing set the switch is ON: a row-aimed hidden pane fits early in a browser that set no key
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const B = vi.hoisted(() => ({ over: false }))
vi.mock('../boardVisibility', async (orig) => ({ ...(await orig()), pressRenderOverBudget: () => B.over }))

const { earlyFitNow } = await import('./earlyFit')
const { __setPressEarlyFitForTests, __setPressSwitchForTests } = await import('../pressSwitch')

beforeEach(() => { __setPressSwitchForTests('headerInRender', false) })   // (with it on nothing here fits early: Y7)
afterEach(() => { __setPressEarlyFitForTests(null); __setPressSwitchForTests('headerInRender', null); localStorage.clear(); B.over = false })

describe('earlyFitNow', () => {
  it('Y1 a row-aimed layer with the switch on: yes, until the aim ends', () => {
    __setPressEarlyFitForTests(true)
    expect(earlyFitNow({ rowAimUntil: 1500 }, 1000)).toBe(true)
    expect(earlyFitNow({ rowAimUntil: 1500 }, 1499.9)).toBe(true)
    expect(earlyFitNow({ rowAimUntil: 1500 }, 1500), 'the aim outlived its end').toBe(false)
    expect(earlyFitNow({ rowAimUntil: 1500 }, 9000)).toBe(false)
    expect(earlyFitNow({ rowAimUntil: performance.now() + 1000 }), 'the clock it reads by default is the handle marks own').toBe(true)
  })

  it('Y2 the switch off: no', () => {
    __setPressEarlyFitForTests(false)
    expect(earlyFitNow({ rowAimUntil: 1500 }, 1000)).toBe(false)
  })

  it('Y3 no handle, no row aim, a typed aim alone: no', () => {
    __setPressEarlyFitForTests(true)
    expect(earlyFitNow(null, 1000)).toBe(false)
    expect(earlyFitNow({}, 1000)).toBe(false)
    expect(earlyFitNow({ rowAimUntil: 0 }, 1000)).toBe(false)
    expect(earlyFitNow({ rowAimUntil: null }, 1000)).toBe(false)
    expect(earlyFitNow({ typedAimUntil: 1500, pressUntil: 1500 }, 1000), 'a layer no row aimed fits early').toBe(false)
  })

  it('Y4 a page whose press draws are over budget: no', () => {
    __setPressEarlyFitForTests(true)
    B.over = true
    expect(earlyFitNow({ rowAimUntil: 1500 }, 1000)).toBe(false)
    B.over = false
    expect(earlyFitNow({ rowAimUntil: 1500 }, 1000), 'CONTROL').toBe(true)
  })

  it('Y6 with nothing set the switch is on: a row-aimed pane fits early; the browser key 0 turns it off', () => {
    try { localStorage.removeItem('uct.press.earlyFit') } catch { /* no storage */ }
    __setPressEarlyFitForTests(null)
    expect(earlyFitNow({ rowAimUntil: 1500 }, 1000), 'a browser that set nothing does not fit early').toBe(true)
    expect(earlyFitNow({ rowAimUntil: 1500 }, 1500), 'CONTROL: the aim still ends it').toBe(false)
    localStorage.setItem('uct.press.earlyFit', '0')
    __setPressEarlyFitForTests(null)
    try { expect(earlyFitNow({ rowAimUntil: 1500 }, 1000)).toBe(false) } finally { localStorage.removeItem('uct.press.earlyFit') }
  })

  it("Y7 never while the header is rendered with its chart (uct.press.headerInRender), the early fit on by its default or by its key: the pair is held apart in code", () => {
    for (const key of [null, '1']) {   // (null: a browser that set nothing for the early fit, which is on for everyone)
      if (key === null) localStorage.removeItem('uct.press.earlyFit'); else localStorage.setItem('uct.press.earlyFit', key)
      localStorage.setItem('uct.press.headerInRender', '1')
      __setPressEarlyFitForTests(null); __setPressSwitchForTests('headerInRender', null)
      expect(earlyFitNow({ rowAimUntil: 1500 }, 1000), `early fit key ${key}: both together, the layout read runs before the hidden chart draws`).toBe(false)
      localStorage.setItem('uct.press.headerInRender', '0')
      __setPressSwitchForTests('headerInRender', null)
      expect(earlyFitNow({ rowAimUntil: 1500 }, 1000), `CONTROL, early fit key ${key}: alone`).toBe(true)
    }
  })

  it('Y5 ChartPane hands the ladder that answer for its own layer', () => {
    const js = fs.readFileSync(path.resolve(import.meta.dirname, 'ChartPane.jsx'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    expect(js.match(/const \[ladderEarly\] = useState\(\(\) => \(\) => earlyFitNow\(ladderBoard\)\)/g), 'the pane does not ask for its own layer').toHaveLength(1)
    expect(js.match(/earlyNow: ladderEarly,/g), 'the ladder is not handed the answer').toHaveLength(1)
    expect(js.match(/const ladderBoard = useLayerBoard\(\)/g), 'CONTROL: the layer the pane sits on').toHaveLength(1)
  })
})
