import { describe, expect, it } from 'vitest'
import { foldReply, isCaveat, partsOf } from './foldReply'

// ⭐⭐ (2026-12-21) Rig grades of 18-21 Dec: "the key caveat is only in the folded text" and "a visible sentence refers to a
// folded one" (132 notes over 48 asks). The replies below have the shape of the ones that drew those notes.
const squeeze = (s) => s.replace(/\s+/g, '')
const lead = 'This backtests a breakout of the 20-day high on the candles. A blue arrow under the bar marks each entry and a cross above the bar marks each exit. '
const filler = 'Read a wide gap between the two as a move with room, and a narrow one as a move that is nearly spent already. '.repeat(9)

/** Every shown sentence that leans on the one before it has that one shown too. */
const LEANING = /^\s*(?:It (?:never|moves|starts|is taken)|All (?:four|these)|Its |They |[-•] )/
function noneDangles(reply) {
  const { text, more } = foldReply(reply)
  const parts = partsOf(reply.trim())
  const shown = (s) => squeeze(text).includes(squeeze(s)) && !squeeze(more).includes(squeeze(s))
  parts.forEach((s, i) => { if (i > 0 && LEANING.test(s) && shown(s)) expect(shown(parts[i - 1]), `"${s.trim()}" is shown without "${parts[i - 1].trim()}"`).toBe(true) })
  expect(squeeze(text + more)).toHaveLength(squeeze(reply).length)                   // nothing is lost
  return { text, more }
}

describe('a caveat is not one press away', () => {
  it.each([
    'Most of the dates in the table are weekday estimates.',
    'UCT cannot read your broker account, so type your equity into the settings.',
    'The 3 oldest quarters read n/a because no year-ago quarter is held.',
    'The ratio comes from the options log, which begins 2026-09-30.',
    'Reaching the target does not end the trade.',
    'Entries happen only in the regular session.',
    'The session still forming is not judged.',
    'The premarket lines need the chart on Extended Hours.',
    'Today\'s forming session never counts.',
  ])('%s', (caveat) => {
    const r = foldReply(lead + filler + caveat)
    expect(r.more).not.toBe('')                                                       // (the reply IS folded)
    expect(r.text).toContain(caveat)
    expect(isCaveat(caveat)).toBe(true)
  })
  it('⛔ CONTROL: a rule that holds a "never" or an "only" in a later clause is no caveat, and folds as before', () => {
    for (const rule of ['The entry waits for a close above the prior swing high by a small margin, so a wick alone never counts.',
      'A base needs each pullback to be shallower than the one before, with lows that do not undercut the first.',
      'Shorter lengths react faster and give more false starts.']) {
      expect(isCaveat(rule), rule).toBe(false)
      expect(foldReply(lead + filler + rule).text).not.toContain(rule)
    }
  })
  it('⛔ CONTROL: the sentence that lists the settings is no caveat, though a default in it says "only"', () => {
    const list = 'Settings: Swing bars left and right (5 each, so a swing counts only 5 bars later) and Target multiple (3).'
    expect(isCaveat(list)).toBe(false)
    expect(foldReply(lead + filler + list).text).not.toContain('Swing bars left')
  })
  it('⛔ CONTROL: the room is bounded: a reply that is all caveats still folds', () => {
    const r = foldReply(lead + filler + 'Reaching the target does not end the trade here. '.repeat(30))
    expect(r.text.length).toBeLessThan(1150)
    expect(r.more).toContain('Reaching the target does not end the trade')
  })
  it('what the build cannot know comes before what was chosen, where the room holds only one of them', () => {
    const cannot = 'UCT cannot read your broker account, so the share count starts at 0.'
    const r = foldReply(`${lead}${filler}${'Back-to-back qualifying days count as one signal, taken on the first day. '.repeat(20)}${cannot}`)
    expect(r.text).toContain(cannot)
    expect(r.more).toContain('Back-to-back qualifying days')
  })
  it('⛔ CONTROL: what is drawn is not traded for a caveat', () => {
    const drawn = 'A second pane plots the ratio of the two averages.'
    const r = foldReply(`${lead}${filler}Entries happen only in the regular session. ${drawn}`)
    expect(r.text).toContain(drawn)
    expect(r.text).toContain('only in the regular session')
  })
})

describe('no shown sentence refers to a folded one', () => {
  const draws = 'A purple trend average is drawn on the candles. Teal up-triangles under the bar are long entries and orange down-triangles over it are short entries. The yellow step line is the stop. A dot over the bar marks each exit, teal for a win and red for a loss. A table lists trades, win rate, average trade, total return, profit factor and max drawdown. '
  const trade = 'A trade needs a trend, a pullback that touches the average, then a close beyond the prior bar\'s high, inside the session. '
  const stop = 'The stop starts at the last swing low. It moves to a newer swing that tightens it and is still beyond price. It never loosens, and the stop is the only exit. '
  const tail = 'Results leave out commissions, slippage and borrow fees. Defaults: Swing length 5, Trend average length 20, Entry session 09:30-16:00. These and the colours can be changed in settings. Want an exit at the session close?'
  it('"It never loosens" comes with the stop it speaks of, back to the sentence that names it', () => {
    const { text } = noneDangles(draws + trade + stop + tail)
    expect(text).toContain('It never loosens')
    expect(text).toContain('The stop starts at the last swing low. It moves to a newer swing')
  })
  it('where the run it leans on has no room, the leaning sentence is folded with it', () => {
    const long = 'The stop starts at the last swing low, or at the last swing high for a short, and from there it follows the structure of the move bar by bar as each newer swing is confirmed some bars after it forms. '
    const { text, more } = noneDangles(draws + trade + trade.replace('A trade', 'A short') + trade.replace('A trade', 'A re-entry') + long + long.replace('The stop', 'The target') + 'It moves to a newer swing that tightens it. It is taken at the close. ' + tail)
    expect(text.length).toBeLessThan(1250)
    expect(more).not.toBe('')
  })
  it('"All four can be changed" is not shown without the sentence that names the four', () => {
    const names = 'The rules are a close above the 150-day and 200-day averages, the 150-day above the 200-day, the 200-day rising for 21 bars, and a close within 25% of the 52-week high, each with its own number in the panel and its own colour. '
    noneDangles(`${draws}${trade}${filler}${names}All four can be changed in the settings. Want an alert when all of them hold?`)
    noneDangles(`${draws}${names}All four can be changed in the settings. ${filler}Want an alert when all of them hold?`)
  })
  it('an item of a list sent on one line is not shown without the items and the introduction before it', () => {
    const list = 'Default rules, all adjustable: - Flat base: at least 25 bars from its swing high, at most 15% deep. - Double bottom: two lows within 3%; the pivot is the neckline. - Cup: 12 to 35% deep, with the right lip within 5% of the left. - Shared: 5-bar swings, newest 10 bases kept. '
    const { text, more } = noneDangles(`${draws}${trade}${list}A base shows only once its swings confirm, 5 bars later. Want an alert when price closes above a pivot?`)
    expect(`${text}\n${more}`).toMatch(/Default rules, all adjustable: - Flat base:[^\n]*- Shared:/)   // the list is in one place, whole
  })
  it('⛔ CONTROL: "It" that is the indicator leans on nothing, and is shown though the sentence before it is folded', () => {
    for (const own of ['It keeps only the newest 50 drawings on the chart: older ones are removed.', 'It works on daily charts, and is blank on others.']) {
      const r = foldReply(lead + filler + own)
      expect(r.text).toContain(own)
      expect(r.more).toContain('nearly spent already')
    }
  })
  it('⛔ CONTROL: a reply in which nothing leans and nothing is a caveat folds exactly as it did', () => {
    const r = foldReply(`${lead}${filler}Shorter lengths react faster and give more false starts.`)
    expect(r.text).toBe(`${lead.trim()}\n\nRead a wide gap between the two as a move with room, and a narrow one as a move that is nearly spent already. Read a wide gap between the two as a move with room, and a narrow one as a move that is nearly spent already. Read a wide gap between the two as a move with room, and a narrow one as a move that is nearly spent already.`.replace('\n\n', ' '))
  })
})
