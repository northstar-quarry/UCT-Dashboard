// ⭐⭐ (2026-12-17, dev asks K006, K015, K016, K017, K018, K032) the reply says what the results table reads on the chart
import { describe, it, expect, afterEach } from 'vitest'
import { tableRowsOf, publishTableRead, tableReadOf, subscribeTableReads, clearTableReads } from './tableReads.js'
import { withTableRead, dockText, withoutCountLine } from '../builder/studio/dockText.js'

const cell = (text) => ({ text })
const TABLE = { grid: [[cell('Strategy test'), cell('Value')], [cell('Trades'), cell('316')], [cell('Win rate:'), cell('69.30%')],
  [cell('Average trade'), cell('+0.93%')], [cell(''), cell('')], [cell('Wins and losses'), cell('219 / 97')]] }
const LINE = 'On the chart: the table gives Trades, Win rate and Average trade, counted over all the history the chart has loaded.'
afterEach(() => clearTableReads())

describe('what a results table reads on the chart', () => {
  it('is its label and value rows; a blank row and a three-cell row are not results', () => {
    expect(tableRowsOf([TABLE])).toEqual([['Strategy test', 'Value'], ['Trades', '316'], ['Win rate', '69.30%'], ['Average trade', '+0.93%'], ['Wins and losses', '219 / 97']])
    expect(tableRowsOf([{ grid: [[cell('a'), cell('b'), cell('c')], [cell('x'), cell('1')]] }])).toEqual([])
    expect(tableRowsOf(null)).toEqual([])
  })
  it('is published per definition, tells its readers once per change, and goes when the table does', () => {
    let told = 0
    const off = subscribeTableReads(() => { told += 1 })
    publishTableRead('u_a', [TABLE]); publishTableRead('u_a', [TABLE])
    expect(told).toBe(1)
    expect(tableReadOf('u_a')).toBe(tableReadOf('u_a'))
    expect(tableReadOf('u_a')[1]).toEqual(['Trades', '316'])
    publishTableRead('u_a', [])
    expect([told, tableReadOf('u_a')]).toEqual([2, null])
    publishTableRead(undefined, [TABLE]); expect(told).toBe(2)
    off()
  })
})

describe("UCT's line about the table says the numbers the chart reads", () => {
  const rows = tableRowsOf([TABLE])
  it('⭐⭐ THE CASE: every named row gets its value', () => {
    expect(withTableRead(`Blue arrows mark buys. ${LINE} Want a stop?`, rows)).toBe(
      'Blue arrows mark buys. On the chart: the table reads Trades 316, Win rate 69.30% and Average trade +0.93%, counted over every bar the indicator is calculated on. Want a stop?')
  })
  it('⭐ (2026-12-20) the door\'s new wording is read the same way, and the old one is said truthfully', () => {
    const now = LINE.replace('counted over all the history the chart has loaded', 'counted over every bar the indicator is calculated on')
    expect(withTableRead(now, rows)).toBe(withTableRead(LINE, rows))
    expect(withTableRead(LINE, rows)).not.toContain('all the history')
  })
  it('a row name with an "and" of its own is still one row', () => {
    const line = 'On the chart: the table gives Trades and Wins and losses, counted over all the history the chart has loaded.'
    expect(withTableRead(line, rows)).toContain('the table reads Trades 316 and Wins and losses 219 / 97,')
  })
  it('⛔ CONTROL: every row or none (a row the chart does not show leaves the line as it was), and no rows changes nothing', () => {
    const line = 'On the chart: the table gives Trades, Win rate and Profit factor, counted over all the history the chart has loaded.'
    expect(withTableRead(line, rows)).toBe(line)
    const first = 'On the chart: the table gives Profit factor, Trades and Win rate, counted over all the history the chart has loaded.'
    expect(withTableRead(first, rows)).toBe(first)
    expect(withTableRead(LINE, null)).toBe(LINE)
    expect(withTableRead(LINE, [['Trades', '316']])).toBe(LINE)
  })
  it('the dock shows it for the build the rows belong to, and not without them', () => {
    const t = { role: 'uct', kind: 'script-js', said: `Blue arrows mark buys. ${LINE}`, lines: [], jsScript: { runs: true } }
    expect(dockText(t, { tableRows: rows }).text.join(' ')).toContain('the table reads Trades 316')
    expect(dockText(t, {}).text.join(' ')).toContain('the table gives Trades, Win rate')
  })
})

describe('the table line is never one press away', () => {
  it('⭐⭐ THE CASE: after a long reply it is still in view, with its numbers', () => {
    const long = Array.from({ length: 14 }, (_, i) => `Sentence number ${i} explains one more detail of how the swing is confirmed and drawn.`).join(' ')
    const t = { role: 'uct', kind: 'script-js', said: `${long} ${LINE}`, lines: [], jsScript: { runs: true } }
    const d = dockText(t, { tableRows: tableRowsOf([TABLE]) })
    expect(d.more.length).toBeGreaterThan(100)
    expect(d.text.join(' ')).toContain('the table reads Trades 316')
    expect(d.more).not.toContain('the table')
  })
})

// ⭐⭐ (2026-12-17) UCT's count line is not shown, except where it says what the chart does not
describe("UCT's count line", () => {
  const COUNT = 'On the last 1499 daily bars, ending 3 Dec, `Entry` fired 27 times, most recently 31 Aug; `Exit` fired 26 times, most recently 12 Aug.'
  it('⭐⭐ THE CASE: it goes, and the sentences around it stay', () => {
    expect(withoutCountLine(`Blue arrows mark buys. Want a stop? ${LINE} ${COUNT}`)).toBe(`Blue arrows mark buys. Want a stop? ${LINE}`)
    expect(withoutCountLine(`Blue arrows mark buys. ${COUNT} Want a stop?`)).toBe('Blue arrows mark buys. Want a stop?')
  })
  it('⛔ CONTROL: kept when it says a signal has not fired, or to scroll back, or what the table reads', () => {
    for (const kept of ['On the last 1499 daily bars, ending 3 Dec, `Entry` has not fired.',
      'On the last 400 daily bars, the table reads Trades 29 and Win rate 34.8%; `Entry` fired 9 times, most recently 3 Dec.',
      'On the newest bar, `Stop` in the table is blank.']) expect(withoutCountLine(`It marks breaks. ${kept}`)).toBe(`It marks breaks. ${kept}`)
    expect(withoutCountLine('On the last leg it fired 3 times.')).toBe('On the last leg it fired 3 times.')
  })
  it('signals all further back than the first view: where the newest is, in plain words', () => {
    expect(withoutCountLine('It marks crosses. On the last 1499 daily bars, ending 3 Dec, `Golden cross` fired 4 times, most recently 15 Sep 2025; scroll back on the chart to see them.'))
      .toBe('It marks crosses. The newest Golden cross is on 15 Sep 2025: scroll back on the chart to see it.')
    expect(withoutCountLine('On the last 1499 daily bars, `Entry` fired once, on 4 Mar; `Exit` fired 2 times, most recently 9 Mar; scroll back on the chart to see them.'))
      .toBe('The newest Entry is on 4 Mar; the newest Exit is on 9 Mar: scroll back on the chart to see them.')
  })
  it('a name in backticks is shown as a name', () => {
    const t = { role: 'uct', kind: 'script-js', said: 'A choice for you: `Break` labels overlap. On the newest bar, `Stop` in the table is blank.', lines: [], jsScript: { runs: true } }
    // (2026-12-22) ...and the offer's lead is not shown: the sentence itself (`dockText.ownLinesInMemberWords`)
    expect(dockText(t, {}).text.join(' ')).toBe('Break labels overlap. On the newest bar, Stop in the table is blank.')
  })
  it('the dock shows the reply without it', () => {
    const t = { role: 'uct', kind: 'script-js', said: `Blue arrows mark buys. ${COUNT}`, lines: [], jsScript: { runs: true } }
    expect(dockText(t, {}).text.join(' ')).toBe('Blue arrows mark buys.')
  })
})
