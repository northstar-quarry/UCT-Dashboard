// (2026-12-24, shortfall rank MARK_OUT_OF_VIEW) ONE KIND OF MARK IN VIEW, ANOTHER FAR BACK: THE DOCK SAYS WHERE THE FAR ONE IS.
// The door names the far kind in a clause of its own (`api/services/door_far_marks.py`; `tests/test_door_far_marks.py`
// holds the same sentences). The dock drops the count sentence unless it sends the member back; it keeps this clause, in
// the member's words, and still drops the counts of the kinds the chart shows at first sight.
import { describe, expect, it } from 'vitest'
import { dockPlain, withoutCountLine } from './dockText'

const SAID = 'Circles mark pocket pivots and flags mark breakaway gaps.'
const OFFER = 'Want an alert when a breakaway gap fires?'
const HEAD = 'On the last 1500 daily bars, ending 11 Dec, `Pocket pivot` fired 31 times, most recently 23 Nov; `Breakaway gap` fired 9 times, most recently 10 Apr'
const ONE = `${HEAD}; the newest \`Breakaway gap\`, on 10 Apr, is further back than the chart first shows: scroll back on the chart to see it.`
const MORE = `${HEAD}; the newest \`Breakaway gap\`, on 10 Apr, the newest \`Shakeout\`, on 2 Mar, and 2 more are further back than the chart first shows: scroll back on the chart to see them.`
const shown = (said) => dockPlain({ kind: 'script-js', said, lines: [''], jsScript: { runs: true } }, { current: true, words: 'mark pocket pivots and breakaway gaps' })

describe('a far kind of mark beside one in view, in the dock', () => {
  it('keeps the clause naming the far kind and its date, and drops the counts', () => {
    expect(withoutCountLine(`${SAID} ${ONE} ${OFFER}`))
      .toBe(`${SAID} The newest Breakaway gap, on 10 Apr, is further back than the chart first shows: scroll back on the chart to see it. ${OFFER}`)
    const dock = shown(`${SAID} ${ONE} ${OFFER}`)
    expect(dock).toContain('The newest Breakaway gap, on 10 Apr, is further back than the chart first shows')
    expect(dock).not.toMatch(/fired \d+ times|Pocket pivot.{0,20}23 Nov|On the last|`/)
  })

  it('keeps a capped clause whole, with its count of the rest', () => {
    expect(withoutCountLine(MORE)).toBe('The newest Breakaway gap, on 10 Apr, the newest Shakeout, on 2 Mar, and 2 more are further back than the chart first shows: scroll back on the chart to see them.')
  })

  it('reads a label that opens with New as the latest signal, as the door wrote it', () => {
    const line = 'On the last 1500 daily bars, ending 11 Dec, `Pocket pivot` fired 31 times, most recently 23 Nov; the latest `New 52-week high` signal, on 1 Feb, is further back than the chart first shows: scroll back on the chart to see it.'
    expect(withoutCountLine(line)).toBe('The latest New 52-week high signal, on 1 Feb, is further back than the chart first shows: scroll back on the chart to see it.')
  })

  it('CONTROL: the in-view counts with no far kind are dropped as before', () => {
    expect(withoutCountLine(`${SAID} ${HEAD}. ${OFFER}`)).toBe(`${SAID} ${OFFER}`)
  })

  it('CONTROL: where every kind is far back, the line is read as before', () => {
    expect(withoutCountLine('On the last 1499 daily bars, ending 3 Dec, `Breakout` fired 4 times, most recently 2 Feb; `New low` fired once, on 8 Apr; scroll back on the chart to see them.'))
      .toBe('The newest Breakout is on 2 Feb; the latest New low signal is on 8 Apr: scroll back on the chart to see them.')
  })

  it('CONTROL: a sentence that says a mark has not fired is kept whole, clause and all', () => {
    const line = `${HEAD}; the newest \`Breakaway gap\`, on 10 Apr, is further back than the chart first shows: scroll back on the chart to see it; \`Stop out\` has not fired.`
    expect(withoutCountLine(line)).toBe(line)
  })
})
