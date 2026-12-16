import { describe, expect, it } from 'vitest'
import { WHOLE, foldReply } from './foldReply'
import { dockPlain, dockText } from './dockText'

// the first reply of picture-008 (round 300, set A): 1,246 characters, marked "one long dense paragraph of rules and assumptions"
const BASES = 'This draws volatility contraction bases on the candles. A smooth cyan curve runs from swing high to swing low through each tightening pullback, with its percent depth written under the low, and a dashed cyan line marks the last swing high. A green triangle under the bar marks the first close above that line, so shrinking percentages into the line show supply drying up before the breakout. A base needs each pullback to be shallower than the one before, with lows that do not undercut and earlier highs no more than 10% below later ones. A base still forming on the newest bar is drawn too and can change. Swings are confirmed 3 bars later, so the curve is drawn back over past bars, but a triangle never moves once its bar closes. The picture does not show its settings, so I assumed these, all changeable in the settings: 5 bars left and 3 bars right for a swing, a 35% maximum depth and the newest 5 bases kept. On the last 260 daily bars, `Breakout` fired 2 times, most recently 27 Aug. Want an alert on the breakout?'
const squeeze = (s) => s.replace(/\s+/g, '')

describe('a long reply says one thing first', () => {
  const { text, more } = foldReply(BASES)
  it('what is drawn, UCT\'s own line and the question stay open; the rest is one press away', () => {
    expect(text).toMatch(/^This draws volatility contraction bases/)
    expect(text).toContain('A green triangle under the bar marks the first close above that line')
    expect(text).toContain('`Breakout` fired 2 times')
    expect(text).toMatch(/Want an alert on the breakout\?$/)
    expect(text.length).toBeLessThan(WHOLE + 100)
    expect(text).toContain('Swings are confirmed 3 bars later')                           // a limit: it stays open
    expect(more).toContain('A base needs each pullback')
  })
  it('nothing is lost: every sentence is in one of the two', () => {
    for (const s of BASES.split(/[.?] (?=[A-Z])/)) expect(squeeze(text + more)).toContain(squeeze(s.replace(/[.?]$/, '')))
    expect(squeeze(text + more)).toHaveLength(squeeze(BASES).length)
  })
  it('CONTROL: a reply of ordinary length is shown as it came', () => {
    const short = BASES.slice(0, BASES.indexOf(' A base needs'))
    expect(foldReply(short)).toEqual({ text: short, more: '' })
    expect(foldReply('')).toEqual({ text: '', more: '' })
    const two = `It draws ${'a very long single thought, '.repeat(30)}to the end. Want an alert on it?`
    expect(foldReply(two)).toEqual({ text: two, more: '' })                             // one long sentence has nothing to fold
  })
  it('a number is never taken for the end of a sentence', () => {
    const r = foldReply(`It marks bars over 0.3 of the range. ${'The line turns red when momentum fades and green when it returns. '.repeat(12)}`)
    expect(r.text).toContain('0.3 of the range.')
  })
})

describe('a limit stays open', () => {
  const body = 'The green line is the average of the last closes. ' + 'It smooths the ranges and compares them with one another in some detail. '.repeat(9)
  it.each(['It keeps only the newest 50 drawings on the chart: older ones are removed.', 'It works on daily charts, and is blank on others.',
    'A pivot is confirmed only 5 bars after it forms.', 'A fund has no earnings, so it shows no windows there.', 'It stays blank until 10 have finished.',
    'Past boxes are placed back once each report is known, so they are not a live signal.', 'The volume here stands in for the order flow.',
  ])('%s', (limit) => expect(foldReply(body + limit).text).toContain(limit))
  it('CONTROL: what is true of every indicator may be folded', () => {
    expect(foldReply(`${body}The newest bar can change until it closes.`).more).toContain('It smooths')
    const { text } = foldReply(`${body}${'A second line follows the first one closely. '.repeat(3)}Its newest value can move until the current bar closes.`)
    expect(text).not.toContain('until the current bar closes')
  })
})

describe('in the dock', () => {
  it('every build kind folds it, an answer does not, and a reader without a dock is told', () => {
    const js = dockText({ kind: 'script-js', said: BASES, jsScript: { runs: true }, lines: [] })
    expect(js.more.length).toBeGreaterThan(200)
    const card = dockText({ kind: 'created', said: BASES, lines: ['Built.'] }, { current: true })
    expect(card.meaning).toMatch(/^This draws/)
    expect(card.more.length).toBeGreaterThan(200)
    expect(card.meaning.length + card.text.join('').length).toBeLessThan(WHOLE + 100)
    expect(dockText({ kind: 'answer', lines: [BASES] }).more).toBe('')
    expect(dockPlain({ kind: 'script-js', said: BASES, jsScript: { runs: true }, lines: [] })).toContain('[Folded. The member sees this only after pressing "More about this": ')
  })
})

// ⭐⭐ (2026-12-14, set d strategy-D001 / volatility_regime-D007 / alerts-D003) a sentence saying a PART WAS BUILT stays in view
// however it opens: the exit markers, a second pane, the shading, the alert
describe('what was built is never folded away', () => {
  const filler = 'The entry rule waits for the close to clear the prior swing high by a small margin, so a wick alone never counts as a break of that level. '
  const reply = 'It marks long entries with a green triangle under the bar when the fast average crosses above the slow one. ' +
    filler + filler + filler +
    'It also draws exit markers above the bar when the stop or the target is hit, with the reason in the label. ' +
    'A second pane plots the ratio of the two averages. An alert fires on each entry with the price in its message.'
  it('the exit markers, the second pane and the alert are in view', () => {
    const { text } = foldReply(reply)
    expect(text).toContain('exit markers')
    expect(text).toContain('second pane plots')
    expect(text).toContain('An alert fires')
  })
  it('CONTROL: an explanation that draws nothing still folds', () => {
    const { more } = foldReply(reply)
    expect(more).toContain('wick alone never counts')
  })
})

// ⭐⭐ (2026-12-15, failure map class 4 REPLY_FOLDED: 28 failing shortfalls in 13 ideas) what the build leaves out, said anywhere in
// a sentence, and what it assumed, stay in view of a long reply
describe('what is left out and what was assumed stay open', () => {
  const FILLER = 'The fast line is the 9 EMA of the close and the slow line is the 21 EMA of the close, both on the candles. ' +
    'Their colours follow the trend of the slow line, teal while it rises and red while it falls, so a turn is easy to see. ' +
    'Both lengths can be changed in the settings, along with the two colours and the line width. ' +
    'The crossing points are where the fast line passes through the slow line, in either direction, on a closed bar. '
  const LONG = FILLER + 'A teal arrow marks each cross up and a red arrow each cross down. ' + FILLER.replace('9 EMA', '9-bar EMA') +
    'I assumed a 5-bar window after a cross for the failure check, since the ask gave none. ' +
    'The grey exit crosses in the picture are left out, because no rule for them can be read from it. Want an alert on each cross?'
  it('a "left out" sentence in the middle of a long reply is in view', () => {
    const { text, more } = foldReply(LONG)
    expect(more.length).toBeGreaterThan(0)
    expect(text).toContain('are left out')
  })
  it('an assumption the ask did not give is in view', () => {
    expect(foldReply(LONG).text).toContain('I assumed a 5-bar window')
  })
  it('CONTROL: nothing is lost, and a reply of ordinary length is unchanged', () => {
    const { text, more } = foldReply(LONG)
    expect((text + ' ' + more).replace(/\s+/g, ' ').length).toBeGreaterThanOrEqual(LONG.replace(/\s+/g, ' ').trim().length - 2)
    expect(foldReply('A short reply. It is left out of nothing.').more).toBe('')
  })
})
