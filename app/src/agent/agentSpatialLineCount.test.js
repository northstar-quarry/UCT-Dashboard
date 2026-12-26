// spatialCheck.countedLineForm: ONE plain instruction that names a row or column by its side and its count ("the bottom two"), in the
// words the rails already read. Strict on purpose: the whole sentence is one of three shapes and the board settles both lines, or it
// is null and the rails read the member's own words, exactly as before (owner 2026-12-05; review 2026-12-26).
import { describe, it, expect, beforeAll } from 'vitest'
import { registerBuiltins } from './builtins'
import { getCapability, getTargetKind } from './capabilities'
import { countedLineForm, excludedCharts, spatialConstraints, checkSpatialConstraints } from './spatialCheck'
import { gridPositionWord } from './host'
import { makeBoard } from './__fixtures__/board'

beforeAll(() => { registerBuiltins() })
const SYMS = ['SPY', 'QQQ', 'NVDA', 'TSLA', 'AMD', 'IWM', 'AAPL', 'MSFT', 'FLY']
const board = (cells) => makeBoard(cells.map(([x, y, w, h], i) => ({ id: `c${i}`, type: 'chart', x, y, w, h, color: 'N' })), Object.fromEntries(cells.map((_, i) => [`N:c${i}`, SYMS[i]])))
const FOUR = board([[0, 0, 12, 10], [12, 0, 12, 10], [0, 10, 12, 10], [12, 10, 12, 10]])
const TWO_THREE = board([[0, 0, 12, 10], [12, 0, 12, 10], [0, 10, 8, 10], [8, 10, 8, 10], [16, 10, 8, 10]])
const TWO_BY_THREE = board([0, 1, 2, 3, 4, 5].map(i => [(i % 3) * 8, Math.floor(i / 3) * 10, 8, 10]))
// the bottom charts of UNEVEN start on two lines (y 8, y 12); BIG_TOP / BIG_LEFT hold one big chart and three small ones
const UNEVEN = board([[0, 0, 8, 8], [8, 0, 8, 12], [16, 0, 8, 12], [0, 8, 8, 12], [8, 12, 8, 8], [16, 12, 8, 8]])
const BIG_TOP = board([[0, 0, 24, 10], [0, 10, 8, 10], [8, 10, 8, 10], [16, 10, 8, 10]])
const BIG_LEFT = board([[0, 0, 12, 21], [12, 0, 12, 7], [12, 7, 12, 7], [12, 14, 12, 7]])
const live = (b) => b.host.charts.list()
const grid = (rows, cols) => Array.from({ length: rows * cols }, (_, i) => ({ ref: `g${i}`, symbol: SYMS[i % 9], tf: 'D', position: gridPositionWord(i, rows, cols) || null, cell: { x: i % cols, y: Math.floor(i / cols), w: 1, h: 1 } }))
const form = (t, b = FOUR) => countedLineForm(t, Array.isArray(b) ? b : live(b))
const plan = (b, t, refs) => checkSpatialConstraints({ host: b.host, ops: refs.map(r => ({ action: 'chart.setTimeframe', target: r, args: { timeframe: '60' } })), text: t, getTargetKind, getCapability })

describe('one plain instruction, in the words the rails read', () => {
  it.each([
    ['Change the bottom two charts to hourly timeframes and leave the top two exactly as they are.', 'set the bottom row to hourly, leave the top row alone'],
    ['make the lower pair hourly but leave the top two completely untouched', 'set the lower row to hourly, leave the top row alone'],
    ['please switch the right 2 to 15 min, keep the left two the same', 'set the right column to 15 min, leave the left column alone'],
    ['leave the top two alone and make the bottom two weekly', 'set the bottom row to weekly, leave the top row alone'],
    ['switch the bottom row to hourly and leave the top row entirely untouched', 'set the bottom row to hourly, leave the top row alone'],
    ['make the bottom two hourly', 'set the bottom row to hourly'],
    ['set every chart to monthly except the top two', 'set every chart to monthly, leave the top row alone'],
    ['make everything hourly but leave the left two alone', 'set every chart to hourly, leave the left column alone'],
  ])('"%s"', (t, want) => expect(form(t)).toBe(want))
  it('the owner\'s sentence: only the bottom row allowed, the top row excluded; the right plan passes, a plan on the top row is asked', () => {
    const t = 'Change the bottom two charts to hourly timeframes and leave the top two exactly as they are.'
    const k = spatialConstraints(t, live(FOUR), null, {})
    expect([[...k.allowed].sort(), [...excludedCharts(t, live(FOUR), null)].sort()]).toEqual([['c2', 'c3'], ['c0', 'c1']])
    expect(plan(FOUR, t, ['c2', 'c3'])).toBeNull()
    for (const refs of [['c0', 'c1'], ['c0', 'c2'], ['c0', 'c1', 'c2', 'c3'], ['c2'], ['c3']]) expect(plan(FOUR, t, refs)?.ask, refs.join()).toBeTruthy()
  })
})

it('half a plan is asked, whichever shape the sentence has', () => {
  for (const [t, whole] of [['make the bottom two hourly', ['c2', 'c3']], ['leave the top two alone and make the bottom two hourly', ['c2', 'c3']], ['make everything hourly but leave the top two alone', ['c2', 'c3']], ['set every chart to hourly except the left two', ['c1', 'c3']]]) {
    expect(plan(FOUR, t, whole), t).toBeNull()
    for (const r of whole) expect(plan(FOUR, t, [r])?.ask, `${t}: ${r} only`).toBeTruthy()
  }
})

describe('⛔ anything else is null: the rails read the member\'s own words, as before', () => {
  it.each([
    // a remark about a line, a list, another setting, another object
    'the top two charts are perfect, switch the bottom two charts to hourly', 'change the bottom two to hourly, the top two are perfect',
    'I love the top two charts, switch the bottom two to hourly', 'switch the bottom two to hourly, no change to the top two',
    'load the top two charts from my watchlist', 'load the top two gainers', 'hide the bottom two panes', 'close the bottom two',
    'switch the top 2 hour chart to hourly', "switch the ones that aren't in the top two to hourly", 'switch the charts outside the top two to hourly',
    // two instructions, or more of the sentence than the shape holds
    'set all charts to hourly and make the top two weekly', 'make the bottom two hourly and add a 20 ema', 'make the bottom two hourly and leave the top two alone please',
    "don't make the bottom two hourly", 'should I make the bottom two hourly?', 'make the bottom two hourly and leave the top two charts and NVDA alone',
    // an object that ends in -ly, and words the rails read already
    'make every chart hourly but leave my Firefly alone', 'make every chart hourly but leave the quarterly exactly as is', 'make every chart hourly but leave the fortnightly alone',
    'make the bottom row hourly', 'make the bottom row hourly, leave the top row alone', 'make the first two charts hourly', 'make the bottom charts hourly',
    // the lines cross, or are the same
    'make the top row hourly but leave the right two alone', 'make the top two hourly but leave the top two alone',
  ])('"%s"', (t) => expect(form(t)).toBeNull())
  it('a board that does not settle the line', () => {
    expect(form('make the bottom two hourly', TWO_THREE)).toBeNull()            // three on the bottom
    expect(form('make the top two hourly', TWO_THREE)).toBe('set the top row to hourly')
    expect(form('make the bottom two hourly', UNEVEN)).toBeNull()               // the last line is two of three bottom charts
    expect(form('make everything hourly but leave the left two alone', BIG_TOP)).toBeNull()       // the big chart starts at the left, it is not a left chart
    expect(form('make everything hourly but leave the top two alone', BIG_LEFT)).toBeNull()
    expect(form('make the left three charts hourly', TWO_BY_THREE)).toBeNull()
    expect(form('make the top three charts hourly', TWO_BY_THREE)).toBe('set the top row to hourly')
    for (const t of ['make the top row hourly but leave the right two alone', 'make the bottom row hourly but leave the left three alone'])
      for (const g of [grid(2, 4), grid(3, 4), grid(2, 3)]) expect(form(t, g)).toBeNull()
    expect(form('make the top four hourly and leave the bottom four alone', grid(2, 4))).toBe('set the top row to hourly, leave the bottom row alone')
  })
})
