// ⭐⭐ (2026-12-19, dev asks M008, M017) UCT's own lines read plainly IN THE DOCK. Two of the graders' notes were about what
// the dock made of a line the door sent: "The newest New 6-month low is on 8 Apr 2025" (a label pasted after "The newest"),
// and "A choice for you: Est." left alone in view (the fold cut a sentence at the full stop of "Est. buying volume").
// The texts are the saved turns'. (The door's half: `tests/test_own_lines_read_plainly.py`.)
import { describe, expect, it } from 'vitest'
import { dockText, withoutCountLine } from './dockText'
import { foldReply, partsOf } from './foldReply'

const M008 = 'Want an alert when price closes outside a band? On the last 1499 daily bars, ending 3 Dec, `New 6-month low` fired 18 times, most recently 8 Apr 2025; scroll back on the chart to see them.'
const M017 = "UCT holds no tick-by-tick trades, so there is no tape speed to measure. This builds the closest stand-in: an estimate that splits each bar's volume by where it closed in its range. A close at the top counts as all buying, at the bottom as all selling. In a pane below, teal bars up show estimated buying volume and red bars down estimated selling volume. A table shows the newest bar's estimated buy share, a 10-segment gauge, and both volume estimates. A bar with no range shows nothing, or n/a in the table. You can change Est. buying colour, Est. selling colour and Gauge segments in the settings. Not included: tick-by-tick trade data and time and sales, so the tape's speed (trades per second) cannot be measured. Estimates, not read values: Estimated buying and selling volume: each bar's volume split by where the close sits in its high-low range; Estimated buy share in the gauge: the close's position in the bar's range, standing in for the tape's real buy/sell balance. Want a line for the 20-bar average of the estimated buy share? A choice for you: `Est. buying volume` runs to about 46,400,000; its axis can read in K / M / B (the output's Format setting: Volume)."
const CHOICE = "A choice for you: Est. buying volume runs to about 46,400,000; its axis can read in K / M / B (the output's Format setting: Volume)."

describe('M008: the newest-signal sentence', () => {
  it('a label that opens with New is not pasted after "The newest"', () => {
    expect(withoutCountLine(M008)).toBe('Want an alert when price closes outside a band? The latest New 6-month low signal is on 8 Apr 2025: scroll back on the chart to see it.')
  })
  it.each(['Last hour', 'First green day', 'Latest pivot', 'newest swing'])('%s: the same form', (label) => {
    expect(withoutCountLine(`On the last 2999 5-minute bars, ending 4 Dec, \`${label}\` fired 15 times, most recently 3 Dec; scroll back on the chart to see them.`))
      .toBe(`The latest ${label} signal is on 3 Dec: scroll back on the chart to see it.`)
  })
  it('the second of two keeps its small letter', () => {
    expect(withoutCountLine('On the last 1499 daily bars, ending 3 Dec, `Breakout` fired 4 times, most recently 2 Feb; `New low` fired once, on 8 Apr; scroll back on the chart to see them.'))
      .toBe('The newest Breakout is on 2 Feb; the latest New low signal is on 8 Apr: scroll back on the chart to see them.')
  })
  it('⛔ CONTROL: every other label, and a nameless signal, read as before, byte for byte', () => {
    expect(withoutCountLine('On the last 1499 daily bars, ending 3 Dec, `Golden cross` fired 6 times, most recently 2 Feb; scroll back on the chart to see them.'))
      .toBe('The newest Golden cross is on 2 Feb: scroll back on the chart to see it.')
    expect(withoutCountLine('On the last 1499 daily bars, ending 3 Dec, `Newton cross` fired 6 times, most recently 2 Feb; scroll back on the chart to see them.'))
      .toBe('The newest Newton cross is on 2 Feb: scroll back on the chart to see it.')
    expect(withoutCountLine('On the last 1499 daily bars, ending 3 Dec, it fired once, on 2 Feb; scroll back on the chart to see it.'))
      .toBe('The newest signal is on 2 Feb: scroll back on the chart to see it.')
  })
})

describe('M017: a short form in a name ends no sentence', () => {
  it('the choice stands in view whole, and nothing of it is under the fold', () => {
    const d = dockText({ kind: 'script-js', said: M017, lines: [''], jsScript: { runs: true } })
    const shown = d.text.join('\n')
    // (2026-12-22) the dock says the offer without its lead (`dockText.ownLinesInMemberWords`): the sentence itself, whole
    expect(shown).toContain(CHOICE.replace('A choice for you: ', ''))
    expect(shown).not.toContain('A choice for you')
    expect(shown).not.toMatch(/A choice for you: Est\.\s*(?:\n|$)/)
    expect(d.more).not.toMatch(/^buying volume runs to|\. buying volume runs to/)
    // the writer's own sentence with two such names is one sentence too
    expect(partsOf(M017).map((s) => s.trim())).toContain('You can change Est. buying colour, Est. selling colour and Gauge segments in the settings.')
  })
  it.each(['Approx. fair value', 'Avg. volume', 'Est. Buying Volume', 'Min. range', 'Max. 20-day high'])('%s', (label) => {
    const s = `A choice for you: ${label} runs to about 46,400,000.`
    expect(partsOf(`It draws a line. ${s} Want an alert?`).map((x) => x.trim())).toEqual(['It draws a line.', s, 'Want an alert?'])
  })
  it('⛔ CONTROL: a sentence that ends on Max. or on such a word still ends there, and other text is cut as before', () => {
    expect(partsOf('The stop trails the Max. Want an alert?').map((x) => x.trim())).toEqual(['The stop trails the Max.', 'Want an alert?'])
    expect(partsOf('It reads the highest. buying is counted.').map((x) => x.trim())).toEqual(['It reads the highest.', 'buying is counted.'])
    expect(partsOf('It plots 0.5 of the range. It is blue.').map((x) => x.trim())).toEqual(['It plots 0.5 of the range.', 'It is blue.'])
    const short = 'It draws Est. buying volume. Want an alert?'
    expect(foldReply(short)).toEqual({ text: short, more: '' })
  })
})
