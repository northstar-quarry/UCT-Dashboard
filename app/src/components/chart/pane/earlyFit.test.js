// (2026-12-28, the press profile, design A, part 3) WHICH HIDDEN PANES FIT THEIR HEADER EARLY (./earlyFit earlyFitNow, asked
// by ChartPane for useRowLadder `earlyNow`): a pane on a layer a list row aimed, while that aim lasts, with the switch on
// and the page's press draws within budget.
//   Y1 a row-aimed layer, the switch on: yes, until the aim ends (the very ms it ends: no)
//   Y2 the switch off: no (the fit waits for the quiet batch or the show, as before)
//   Y3 no layer handle, a layer no row aimed, a layer only a decided typed name aims (its own rule): no
//   Y4 a page whose press draws are over budget: no
//   Y6 never with design B's `uct.press.headerInRender` on, whichever was asked for first (review of #6669, finding 9)
//   Y5 ChartPane hands the ladder that answer for its own layer (the source as written)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const B = vi.hoisted(() => ({ over: false }))
vi.mock('../boardVisibility', async (orig) => ({ ...(await orig()), pressRenderOverBudget: () => B.over }))

const { earlyFitNow } = await import('./earlyFit')
const { __setPressEarlyFitForTests, __setPressSwitchForTests } = await import('../pressSwitch')

beforeEach(() => { __setPressSwitchForTests('headerInRender', false) })   // (with it on nothing here fits early: Y6)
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

  it("Y6 never while the header is rendered with its chart (uct.press.headerInRender): the pair is held apart in code", () => {
    localStorage.setItem('uct.press.earlyFit', '1')   // (both asked for by the browser, as a member or the rig would)
    localStorage.setItem('uct.press.headerInRender', '1')
    __setPressEarlyFitForTests(null); __setPressSwitchForTests('headerInRender', null)
    expect(earlyFitNow({ rowAimUntil: 1500 }, 1000), 'both on together: the layout read runs before the hidden chart draws').toBe(false)
    localStorage.setItem('uct.press.headerInRender', '0')
    __setPressSwitchForTests('headerInRender', null)
    expect(earlyFitNow({ rowAimUntil: 1500 }, 1000), 'CONTROL: earlyFit alone').toBe(true)
  })

  it('Y5 ChartPane hands the ladder that answer for its own layer', () => {
    const js = fs.readFileSync(path.resolve(import.meta.dirname, 'ChartPane.jsx'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    expect(js.match(/const \[ladderEarly\] = useState\(\(\) => \(\) => earlyFitNow\(ladderBoard\)\)/g), 'the pane does not ask for its own layer').toHaveLength(1)
    expect(js.match(/earlyNow: ladderEarly,/g), 'the ladder is not handed the answer').toHaveLength(1)
    expect(js.match(/const ladderBoard = useLayerBoard\(\)/g), 'CONTROL: the layer the pane sits on').toHaveLength(1)
  })
})
