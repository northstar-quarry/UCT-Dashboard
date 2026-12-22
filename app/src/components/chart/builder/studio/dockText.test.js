// ⭐⭐ (2026-12-12) THE DOCK SAYS WHAT THE DOOR SENT, for every kind of turn. Graders scored one text while members read another: a
// reply cut at 400 characters, refusals rewritten, our own check inside the "Not included" list.
import { describe, expect, it } from 'vitest'
import { choiceHint, dockPlain, dockText } from './dockText'
import { memberRefusal } from '../authoring/memberWords'
import { saidOf } from '../authoring/authoringSession'
import { NOT_RUN_HEADLINE } from '../runsHere'
import RECORDED from './dockText.recorded.json'

const words = 'MACD with its signal line'
const LONG = `This draws a MACD in its own pane. ${'Above zero means momentum is building. '.repeat(14)}The lengths can be changed in the settings. Want an alert when it crosses? Not included: the broker orders; fees. Checked on 260 AAPL daily bars: 2 lines plot with values and no look-ahead.`
const build = (kind) => ({ kind, said: saidOf(LONG), lines: ['Built 2 lines.'] })
/** kind -> [the entry, the text the door sent]. Every kind the transcript can hold has a row here. */
const SENT = {
  created: [build('created'), LONG],
  patched: [build('patched'), LONG],
  script: [{ kind: 'script', said: LONG, lines: [''], script: { runs: true } }, LONG],
  'script-js': [{ kind: 'script-js', said: LONG, lines: [''], jsScript: { runs: true, companion: true } }, LONG],
  answer: [{ kind: 'answer', lines: [LONG] }, LONG],
  question: [{ kind: 'question', reply: 'Two readings fit.', questions: [{ text: 'The close or the high?' }] }, 'Two readings fit. The close or the high?'],
  // (2026-12-21) a build our checks refused is shown as the plain outcome, then what the check found (`failureWords.js`)
  refusal: [{ kind: 'refusal', gate: 'envelope:one-sided-distance', lines: ['I tested both sides, so I changed nothing.'] }, 'That build did not pass UCT’s checks, so nothing on your chart changed. What the check found: it tested both sides.'],
  unsupported: [{ kind: 'unsupported', gate: 'unsupported:timeframe', lines: ['A formula can read the weekly or monthly timeframe, and no other.'] }, 'A formula can read the weekly or monthly timeframe, and no other.'],
  undo: [{ kind: 'undo', lines: ['Undid the last change: EMA 34 is back as it was.'] }, 'Undid the last change: EMA 34 is back as it was.'],
}
const said = (s) => s.toLowerCase().replace(/not included: /g, '').split(/(?<=[.?!;])\s+/).map((x) => x.replace(/[.;]$/, '').trim()).filter(Boolean)

describe('recorded answers of the kinds the canary rarely asks', () => {
  it.each(Object.entries(RECORDED).filter(([k]) => k !== 'notes'))('%s: shown as it was sent', (_kind, { entry, sent, words: ask }) => {
    const e = entry.kind === 'created' || entry.kind === 'patched' ? { ...entry, said: saidOf(sent) } : entry
    const shown = dockPlain(e, { current: true, words: ask }).toLowerCase()
    for (const s of said(sent.replace(/[“”]/g, '"'))) expect(shown.replace(/[“”]/g, '"'), s).toContain(s)
    for (const q of entry.questions || []) for (const c of q.choices || []) expect(shown).toContain(c.toLowerCase())
  })
  it('a script UCT checked on bars is never also "not run on a chart yet" (strategy-008)', () => {
    const t = (said) => dockText({ kind: 'script', said, lines: [NOT_RUN_HEADLINE], script: { runs: true } })
    expect(t('It buys gap ups. Checked on 1499 NVDA daily bars: 1 line plots with values.').notes).toEqual([])
    expect(t('It buys gap ups.').notes).toEqual([NOT_RUN_HEADLINE])
  })
  it('a choice shows its one short line, and nothing when there is none', () => {
    const { entry } = RECORDED['choice cards']
    expect(choiceHint(entry, 'On closing prices')).toBe('Swing points read on closes: fewer, cleaner signals.')
    expect(dockPlain(entry)).toContain('On closing prices: Swing points read on closes: fewer, cleaner signals.')
    for (const cards of [undefined, [{ label: 'On closing prices' }], [{ label: 'On closing prices', preview: 3 }], [null]]) expect(choiceHint({ ...entry, cards }, 'On closing prices')).toBe('')
  })
  it("the door's notes: what was not tested and what was assumed, two at most, never its own praise", () => {
    const saved = RECORDED.notes.entry
    const entry = { ...saved, notes: { ...saved.notes, uct: ["Using a simple average, UCT's standard when no kind is named. Name another kind to change it.", ...saved.notes.uct] } }
    const n = dockText(entry, { current: true }).notes
    expect(n).toHaveLength(2)
    expect(n[0]).toMatch(/^Not tested here: O'Neil's count also drops a distribution day once the index closes 5% above that day's close\.?$/)
    expect(n[1]).toMatch(/is read as UCT's definition/)
    const praise = { ...entry, notes: { uct: ["Built to UCT's checked formula for Stochastic Oscillator (k length 14): checked against an independent calculation.", 'The line keeps its name “x”.', 'This value is recomputed from 300 bars back on every bar.'] } }
    expect(dockText(praise, { current: true }).notes).toEqual([])
  })
  it('a short list keeps its line breaks, and its first line is the card', () => {
    const d = dockText({ kind: 'created', said: saidOf('It marks three things:\n- the gap\n-  the  close\n\n\n\nWant an alert?'), lines: [] }, { current: true })
    expect([d.meaning, d.text[0]]).toEqual(['It marks three things:', '- the gap\n- the close\n\nWant an alert?'])
  })
})

describe('what the door sends and what the dock shows', () => {
  it.each(Object.keys(SENT))('%s: every sentence sent is shown', (kind) => {
    const [entry, sent] = SENT[kind]
    const shown = dockPlain(entry, { current: true, words }).toLowerCase()
    for (const s of said(sent)) expect(shown, s).toContain(s)
    expect(shown).not.toContain('…')
  })
  it.each(['created', 'patched', 'script', 'script-js', 'answer'])("%s: UCT's check and the next step are never in the Not included list", (kind) => {
    expect(dockText(SENT[kind][0], { current: true, words }).notIncluded).toEqual(['The broker orders', 'Fees'])
  })
  it.each([['refusal', 'internal:timeout'], ['refusal', 'envelope:schema'], ['refusal', 'http:502']])('a failed build (%s %s) can be sent again in one press', (kind, gate) => {
    const d = dockText({ kind, gate, lines: ['I ran out of time building that, so nothing changed.'] }, { words })
    expect(d.steps[0]).toEqual({ label: 'Try again', message: words })
    if (gate === 'internal:timeout') expect(d.text[0]).not.toMatch(/unavailable/)
  })
  it.each(['model:js-shape', 'script:shape', 'script:rounds', 'converse:js-rounds'])('a script refused by our checks (%s) is told as that, with Try again', (gate) => {
    const reason = 'I wrote a script for this, but it did not pass my checks, so nothing changed. Ask again: a second try can get it right.'
    const d = dockText({ kind: 'refusal', gate, reason, lines: [memberRefusal(gate, reason)] }, { words })
    expect(d.text).toEqual(['I wrote a script for this, but it did not pass my checks, so nothing changed.'])
    expect(d.steps[0]).toEqual({ label: 'Try again', message: words })
  })
  it('an answer that says nothing was built can be sent again too', () => {
    const d = dockText({ kind: 'answer', lines: ['There was not enough time left to write one, so nothing changed. Ask again and it is written as a script first.'] }, { words })
    expect(d.steps).toEqual([{ label: 'Try again', message: words }])
    expect(dockText({ kind: 'answer', lines: ['It is the close.'] }, { words }).steps).toEqual([])
  })
})

describe('the "Not included" list ends at its full stop, never at a capital (2026-12-12)', () => {
  const made = (said) => dockText({ kind: 'script-js', said, jsScript: { runs: true }, lines: [] })
  it.each([
    ['Not included: the percent counted over S&P 500 members only, which UCT does not hold.', ['The percent counted over S&P 500 members only, which UCT does not hold']],
    ["Not included: the high and low targets and each firm's own target, which UCT does not hold as chart series.", ["The high and low targets and each firm's own target, which UCT does not hold as chart series"]],
  ])('%s', (line, items) => {
    expect(made(`It draws the line. ${line}`).notIncluded).toEqual(items)
    const t = made(`It draws the line. ${line} Want an alert on it?`)
    expect(t.notIncluded).toEqual(items)
    expect(t.text.join(' ')).toBe('It draws the line. Want an alert on it?')
  })
})

describe('"not run on a chart yet" is never said of a script UCT\'s own check ran (2026-12-12)', () => {
  const entry = (extra) => ({ kind: 'script', said: 'Marks each breakout.', lines: [NOT_RUN_HEADLINE], script: { pine: 'x', runs: false }, ...extra })
  it('the answer\'s own facts say it ran, whatever its words say', () => {
    expect(dockText(entry({ verified: { bars: 260 } })).notes).toEqual([])
  })
  it('CONTROL: with no such run, it is said', () => {
    expect(dockText(entry({})).notes).toHaveLength(1)
    expect(dockText(entry({ verified: { bars: 0 } })).notes).toHaveLength(1)
  })
})
