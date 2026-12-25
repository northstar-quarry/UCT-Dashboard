// app/src/components/chart/builder/studio/ownLinesMemberWords.test.js
//
// (2026-12-22) UCT'S OWN LINES OPEN IN THE MEMBER'S WORDS, IN THE DOCK. The door's leads ("UCT's check on N bars:",
// "UCT's check:", "A choice for you:") were read by members as internal wording. The door keeps them (they are how it,
// the fold and saved conversations know its own sentences); the dock says them plainly. Fixtures are written for this file.
import { describe, it, expect } from 'vitest'
import { dockPlain, dockText, ownLinesInMemberWords } from './dockText'

const entry = (said, kind = 'script-js') => ({ kind, said, lines: [''], jsScript: { runs: true }, script: { runs: true } })

describe('the lead is said in the member\'s words and every fact stays', () => {
  it('a finding on named bars reads "Tested on ..."', () => {
    expect(ownLinesInMemberWords('It draws a table. UCT\'s check on 260 MSFT daily bars: the number 30 you named is fixed in the script, not a setting. Want an alert?'))
      .toBe('It draws a table. Tested on 260 MSFT daily bars: the number 30 you named is fixed in the script, not a setting. Want an alert?')
    expect(ownLinesInMemberWords('UCT\'s check on this chart\'s bars: it stops with an error on these bars, so some or all of it may not draw.'))
      .toBe('Tested on this chart\'s bars: it stops with an error on these bars, so some or all of it may not draw.')
    expect(ownLinesInMemberWords('UCT’s check on 1500 BRK.B 5-minute bars: its setting "Length" changes nothing on the chart.'))
      .toBe('Tested on 1500 BRK.B 5-minute bars: its setting "Length" changes nothing on the chart.')
  })

  it('a bare lead goes and the sentence starts with its own capital', () => {
    expect(ownLinesInMemberWords('Arrows mark the entries. UCT\'s check: this alert will not fire yet, because the number it watches is already at 11.'))
      .toBe('Arrows mark the entries. This alert will not fire yet, because the number it watches is already at 11.')
    expect(ownLinesInMemberWords('A choice for you: Squeeze marks 90 of 260 bars, often several in a row; if that looks crowded, ask me to mark only the first bar of each run.'))
      .toBe('Squeeze marks 90 of 260 bars, often several in a row; if that looks crowded, ask me to mark only the first bar of each run.')
  })

  it('after a bracket, a quote or a new line the lead is still a lead', () => {
    expect(ownLinesInMemberWords('Both can be changed (see the settings.) UCT\'s check: this alert will not fire yet.'))
      .toBe('Both can be changed (see the settings.) This alert will not fire yet.')
    expect(ownLinesInMemberWords('It draws a line.\nA choice for you: Cross marks 90 of 260 bars, often several in a row.'))
      .toBe('It draws a line.\nCross marks 90 of 260 bars, often several in a row.')
  })

  it('a second finding after a first keeps its own sentence', () => {
    expect(ownLinesInMemberWords('UCT\'s check on 400 QQQ daily bars: Trend has no value on any bar. UCT\'s check: its lines draw nothing on any of these bars.'))
      .toBe('Tested on 400 QQQ daily bars: Trend has no value on any bar. Its lines draw nothing on any of these bars.')
  })

  it.each(['script-js', 'script', 'patched', 'created'])('%s: the dock shows no internal lead, and the finding stays in view', (kind) => {
    const said = 'Two lines are drawn in their own pane. The fast one is cyan and the slow one is purple. '
      + 'UCT\'s check on 260 MSFT daily bars: the number 30 you named is fixed in the script, not a setting. '
      + 'A choice for you: `Cross` marks 90 of 260 bars, often several in a row; if that looks crowded, ask me to mark only the first bar of each run. Want an alert on the cross?'
    const d = dockText(entry(said, kind), { current: false })
    const shown = d.text.join('\n')
    expect(`${shown}\n${d.more}`).not.toMatch(/UCT's check|A choice for you/)
    expect(shown).toContain('Tested on 260 MSFT daily bars: the number 30 you named is fixed in the script, not a setting.')
    expect(shown).toContain('Cross marks 90 of 260 bars, often several in a row')
    expect(dockPlain(entry(said, kind), { current: false })).not.toMatch(/UCT's check|A choice for you/)
  })
})

describe('controls: nothing else is reworded', () => {
  it.each([
    'It draws two lines. Want an alert when they cross?',
    'Built to UCT\'s checked formula for Stochastic Oscillator.',
    'UCT\'s check did not test what it draws: that waits on the ticker you type into its settings.',
    'UCT\'s check turned on the setting "Show bands" and it drew; on your chart it shows nothing until you turn it on.',
    'I couldn\'t test this one on your chart\'s bars, so check that it looks right.',
    'The table gives you a choice for your stop: the low of the day or the prior close.',
    '',
  ])('%s', (text) => {
    expect(ownLinesInMemberWords(text)).toBe(text)
  })

  it('what is not text is handed back as it came', () => {
    expect(ownLinesInMemberWords(undefined)).toBe(undefined)
    expect(ownLinesInMemberWords(null)).toBe(null)
  })
})
