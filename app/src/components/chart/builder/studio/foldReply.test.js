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
    expect(text.length).toBeLessThan(900)
    // (2026-12-16) what was assumed for the member decides what they see: it is in view, no longer one press away
    expect(text).toContain('so I assumed these')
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

describe('what decides the result is never one press away', () => {
  // (2026-12-16, capability set on wave 7: 22 of 154 grader notes) the shapes of the replies that hid it
  const lead = 'This backtests a breakout of the 20-day high on the candles. A blue arrow under the bar marks each entry and a cross above the bar marks each exit. '
  const filler = 'Read a wide gap between the two as a move with room, and a narrow one as a move that is nearly spent already. '.repeat(9)
  it.each([
    'You gave no profit target, so I used 2 times the risk.',
    'Stops are checked from the bar after entry, so a stop touched on the entry day is not caught.',
    'This is a simulation with no commissions or slippage.',
    'Back-to-back qualifying days count as one signal, taken on the first day.',
    'It holds one trade at a time, so signals that come while a trade is on are skipped.',
    'If two highs form with no swing low between them, only the higher is kept.',
  ])('%s', (decides) => {
    const r = foldReply(lead + filler + decides)
    expect(r.more).not.toBe('')                                                       // (the reply IS folded: the control below)
    expect(r.text).toContain(decides)
  })
  it('⛔ CONTROL: a sentence that decides nothing takes no extra room, and the fold is as short as it was', () => {
    const r = foldReply(`${lead}${filler}Shorter lengths react faster and give more false starts.`)
    expect(r.text).not.toContain('false starts')
    expect(r.text.length).toBeLessThan(WHOLE + 100)
  })
  it('⛔ CONTROL: the room is bounded: past it, even a deciding sentence waits under the fold', () => {
    const r = foldReply(lead + filler + 'I assumed a 14-bar length for the average, since you gave none. '.repeat(20))
    expect(r.text.length).toBeLessThan(1150)
    expect(r.more).toContain('I assumed a 14-bar length')
  })
  it('the line that says a results table was drawn is always in view', () => {
    const line = 'On the chart: the table gives Trades, Win rate and Average trade, counted over all the history the chart has loaded.'
    expect(foldReply(`${lead}${filler}${filler}${line}`).text).toContain(line)
  })
})

describe('in the dock', () => {
  it('every build kind folds it, an answer does not, and a reader without a dock is told', () => {
    const js = dockText({ kind: 'script-js', said: BASES, jsScript: { runs: true }, lines: [] })
    expect(js.more.length).toBeGreaterThan(120)
    const card = dockText({ kind: 'created', said: BASES, lines: ['Built.'] }, { current: true })
    expect(card.meaning).toMatch(/^This draws/)
    expect(card.more.length).toBeGreaterThan(120)
    expect(card.meaning.length + card.text.join('').length).toBeLessThan(900)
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

describe('a long reply is shown in paragraphs', () => {
  // (2026-12-16) "one dense block": the second complaint about replies. Breaks only; no word moves.
  const draws = 'This backtests a breakout of the 20-day high on the candles. A blue arrow under the bar marks each entry and a cross above the bar marks each exit. '
  const reads = 'Read a wide gap between the two as a move with room, and a narrow one as a move that is nearly spent already. '.repeat(3)
  const chose = 'You gave no profit target, so I used 2 times the risk. It is a simulation with no commissions or slippage. '
  const own = 'On the last 1499 daily bars, `Entry` fired 30 times, most recently 10 Jul. '
  const ask = 'Want me to add trading costs?'
  const { text, more } = foldReply(draws + reads + chose + own + ask)
  const paras = text.split('\n\n')
  it('⭐ what it draws, then what was chosen for the member, then each of UCT\'s own lines and the question alone', () => {
    expect(paras).toHaveLength(4)
    expect(paras[0]).toMatch(/^This backtests/)
    expect(paras[1]).toBe(chose.trim())                              // the second deciding sentence stays with the first
    expect(paras[2]).toBe(own.trim())
    expect(paras[3]).toBe(ask)
  })
  it('⛔ nothing is reworded or moved: without the breaks, each shown sentence is the reply\'s own, in the reply\'s order', () => {
    const whole = draws + reads + chose + own + ask
    let at = 0
    for (const sentence of text.replace(/\n\n/g, ' ').match(/[^.?]+[.?]/g)) {
      const found = whole.indexOf(sentence.trim(), at)
      expect(found, sentence).toBeGreaterThanOrEqual(at)
      at = found + 1
    }
    expect(squeeze(text + more)).toHaveLength(squeeze(whole).length)
  })
  it('⛔ CONTROL: a reply of ordinary length has no break put into it', () => {
    const short = `${draws}${chose}${ask}`
    expect(short.length).toBeLessThan(WHOLE)
    expect(foldReply(short).text).toBe(short)
  })
  it('a break the writer made is kept as one, never doubled', () => {
    const r = foldReply(`${draws}${reads}\n\n${chose}${own}${ask}`)
    expect(r.text).not.toMatch(/\n{3,}/)
    expect(r.text.split('\n\n')[1]).toBe(chose.trim())
  })
})

// (2026-12-19, dev asks M001, M036, K006, K018) where to look is never one press away
describe('where to look stays in view', () => {
  const filler = (n) => Array.from({ length: n }, (_, i) => `Detail number ${i + 1} explains one more setting of this build at some length for the reader.`).join(' ')
  it('keeps the newest-date sentence and the scroll-back sentence out of the fold', async () => {
    const { foldReply } = await import('./foldReply.js')
    const where = 'The newest follow-through day is on 24 Apr 2025, so scroll back to see it.'
    const reply = `A green triangle marks each follow-through day. ${filler(12)} ${where} ${filler(3)}`
    const out = foldReply(reply)
    expect(out.more).not.toBe('')
    expect(out.text).toContain(where)
    expect(out.more).not.toContain(where)
  })
  it('is no rule about any sentence with a date or the word last', async () => {
    const { foldReply } = await import('./foldReply.js')
    const plain = 'Detail of the last 20 bars and their average is used for the baseline in every case here.'
    const reply = `A green triangle marks each follow-through day. ${filler(14)} ${plain} ${filler(3)}`
    const out = foldReply(reply)
    expect(out.more).toContain(plain)
  })
})
