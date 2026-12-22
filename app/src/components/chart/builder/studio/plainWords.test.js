// ⭐ Create Indicator in a trader's words (design round 2026-12-01). Every case is a sentence a member read in the
// audit (T08, T10, T11, T12, T14), and what they read now.
import { describe, it, expect } from 'vitest'
import {
  plainText, plainSetting, plainOutputName, flipWords, numberSwap, friendlyRefusal, rephrasings,
  consolidatedNotes, splitDoesNot, looksLikeScript,
} from './plainWords'

const CODE = /[a-z0-9_]+#\d+(?:\.\d+)+|\b[A-Z]{2,}:[A-Z0-9_]{2,}\b/

describe('code-to-words mapping', () => {
  it('drops slot ids from an assumption (T08)', () => {
    const s = plainText('The prior low is the lowest low of the 10 bars before this one (the 10-bar window is in slots uar#0.1.0.1 and uar#1.1.0.1 and can be changed in the settings).')
    expect(s).not.toMatch(CODE)
    expect(s).toMatch(/^The prior low is the lowest low of the 10 bars before this one/)
  })
  it('turns journal series ids into words (T12)', () => {
    const s = plainText("UCT's journal series hold your entry and exit events on a session (MY:OWN_ENTRIES and MY:OWN_EXITS), but no stop.")
    expect(s).not.toMatch(CODE)
    expect(plainText('reads MY:OWN_ENTRIES on each bar')).toBe('Reads your trade entries on each bar')
  })
  it('starts with a capital, never has a double dash, and is idempotent', () => {
    const raw = "the UCT Agent did not build that named indicator to UCT's checked formula, so nothing was changed -- Schaff Trend Cycle"
    const s = plainText(raw)
    expect(s[0]).toBe(s[0].toUpperCase())
    expect(s).not.toMatch(/--/)
    expect(s).not.toMatch(/checked formula/)
    expect(plainText(s)).toBe(s)
  })
})

describe('plain setting and output names', () => {
  it('names a lookback by what it looks back for, in days on a daily chart', () => {
    expect(plainSetting({ caption: 'Lowest 10 (Low)', role: 'length' }, { tf: 'D' }).name).toBe('Days back for the lowest low')
    expect(plainSetting({ caption: 'EMA 13 (Close)', role: 'length' }, { tf: 'W' }).name).toBe('Weeks in the average')
    expect(plainSetting({ caption: 'SMA 50 (Volume)', role: 'length' }, { tf: 'D' }).name).toBe('Days in the volume average')
    expect(plainSetting({ caption: 'ATR 14', role: 'multiple' }).name).toBe('Times the average range')
  })
  it('says an average the way a trader does', () => {
    expect(plainOutputName('EMA 5', { tf: 'D' })).toBe('5-day avg')
    expect(plainOutputName('SMA 50 (Volume)', { tf: 'D' })).toBe('50-day avg volume')
    expect(plainOutputName('EMA 5 above EMA 13', { tf: 'D' })).toBe('5-day avg above 13-day avg')
  })
})

describe('flips in words', () => {
  it('reads the current choice out of a flip', () => {
    const w = flipWords({ id: 'term:undercut_and_rally', about: "Undercut and rally: UCT's, The lowest low of the last 10 bars", choices: [] })
    expect(w).toEqual({ topic: 'Undercut and rally', current: 'the lowest low of the last 10 bars' })
  })
  it('finds a reading that differs only in one number', () => {
    expect(numberSwap('the lowest low of the last 10 bars', 'The lowest low of the last 20 bars')).toEqual({ from: 10, to: 20 })
    expect(numberSwap('only the first day', 'every day they stay lined up')).toBeNull()
  })
})

describe('refusals always offer a next step', () => {
  const rules = (r) => {
    expect(r.text[0]).toBe(r.text[0].toUpperCase())
    expect(r.text).not.toMatch(/--|—/)
    expect(r.text).not.toMatch(CODE)
    expect(r.steps.length).toBeGreaterThan(0)
  }
  it('a named indicator UCT cannot build yet: the closest thing it can, as a button (T10)', () => {
    const r = friendlyRefusal({ gate: 'named:formula', words: 'schaff trend cycle',
      reason: "the UCT Agent did not build that named indicator to UCT's checked formula, so nothing was changed -- Schaff Trend Cycle" })
    rules(r)
    expect(r.text).toMatch(/Schaff Trend Cycle/)
    expect(r.steps[0]).toMatchObject({ label: 'Build MACD with its signal line instead' })
    expect(r.steps[0].message).toBeTruthy()
  })
  it('data UCT does not have: one reply, and the ETF that tracks it (T11)', () => {
    const r = friendlyRefusal({ gate: 'unsupported:market-data', kind: 'unsupported', words: 'ES futures overlay',
      reason: "UCT does not serve price bars for ES futures (a futures contract): a formula reads US stocks and ETFs, so nothing was built. UCT does hold the CFTC's weekly Commitments of Traders positioning for futures contracts." })
    rules(r)
    expect(r.steps.map((s) => s.label)).toEqual(expect.arrayContaining(['Use SPY, the S&P 500 ETF', 'ES positioning (weekly COT report)']))
  })
  it('a build that failed can be sent again, and a request with parts offers the first ones (T14)', () => {
    const words = 'minervini trend template all 8 criteria, light up when all true'
    const r = friendlyRefusal({ gate: 'envelope:schema', words })
    rules(r)
    expect(r.steps[0]).toEqual({ label: 'Try again', message: words })
    expect(r.steps.slice(1, 3).map((s) => s.message)).toEqual(['Close above the 50, 150 and 200-day averages', 'The 200-day average rising for at least a month'])
  })
  it("(2026-12-12) says the door's own reason, and never asks for one part of a request that has one part", () => {
    const words = 'Plot the cumulative return for the year to date'
    const r = friendlyRefusal({ gate: 'internal:timeout', words, lines: ['I ran out of time building that, so nothing changed. Try it again: a second try can get through.'] })
    rules(r)
    expect(r.text).toBe('I ran out of time building that, so nothing changed.')
    expect(r.steps).toEqual([{ label: 'Try again', message: words }])
    const many = friendlyRefusal({ gate: 'internal:timeout', words: 'A MACD in its own pane, a table of the last five crosses, and an alert', lines: [] })
    expect(many.steps[1]).toEqual({ label: 'Just this first: A MACD in its own pane', message: 'A MACD in its own pane' })
    const why = friendlyRefusal({ gate: 'envelope:one-sided-distance', words, lines: ['I tested the distance on both sides of the line, and you asked for one side only, so I changed nothing. Ask again: a second try can get it right.'] })
    expect(why.text).toBe('I tested the distance on both sides of the line, and you asked for one side only, so I changed nothing.')
    expect(why.steps[0].label).toBe('Try again')
    expect(friendlyRefusal({ gate: null, words, lines: ['"strip" is a yes/no; show it through candle or background colours, or a marker, instead.'] }).text)
      .toBe('I couldn’t build that this time, so nothing changed.')
  })
  it('an outage offers to try again', () => {
    const r = friendlyRefusal({ gate: 'http:500', words: 'add a 20 ema' })
    rules(r)
    expect(r.steps[0]).toEqual({ label: 'Try again', message: 'add a 20 ema' })
  })
  it('rephrasings split a long request at its joins', () => {
    const out = rephrasings('close above the 50 day average and volume above 2x average, with an arrow')
    expect(out.length).toBeGreaterThanOrEqual(2)
    expect(out[0]).toBe('Close above the 50 day average')
  })
})

describe('one consolidated reply', () => {
  it('drops a note that contradicts the reply (T11)', () => {
    const reply = 'UCT does not serve price bars for ES futures (a futures contract).'
    expect(consolidatedNotes(reply, ['“ES futures” is in UCT\'s screener data, which a chart formula can\'t read.', 'Nothing on the chart changed.'], { gate: 'unsupported:market-data' })).toEqual([])
    // a reply that merely mentions the phrase keeps the note
    expect(consolidatedNotes('A chart formula reads numbers, not sectors.', ['“sector” is in UCT screener data.'])).toHaveLength(1)
  })
  it('splits "This does not:" into a short list (T12)', () => {
    const out = splitDoesNot('Instead this marks each session. This does not: no stop-loss price in the journal series; entry prices are not stored.')
    expect(out.lead).toBe('Instead this marks each session.')
    // (2026-12-09, communication audit D5) shown under "Not included:", so no item opens with "No"
    expect(out.doesNot).toEqual(['Stop-loss price in the journal series', 'Entry prices are not stored'])
  })
  it('reads the "Not included:" line the same way, and leaves a reply without one whole (CONTROL)', () => {
    const out = splitDoesNot('Built the split. Not included: no tick data; the order book.')
    expect(out.lead).toBe('Built the split.')
    expect(out.doesNot).toEqual(['Tick data', 'The order book'])
    expect(splitDoesNot('Built the split.')).toEqual({ lead: 'Built the split.', doesNot: [] })
  })
})

describe('the "Not included" list is one sentence (2026-12-12, 13 of 433 saved answers)', () => {
  it('what follows it is the reply again, and a sentence that only says the words is no list', () => {
    expect(splitDoesNot('The trades are marked. Not included: a true strategy script with broker orders. Want an alert? Checked on 1499 NVDA daily bars: `Buy` fired 2 times; `Sell` fired 1 time.'))
      .toEqual({ lead: 'The trades are marked. Want an alert? Checked on 1499 NVDA daily bars: `Buy` fired 2 times; `Sell` fired 1 time.', doesNot: ['A true strategy script with broker orders'] })
    const plain = 'A total line is not included yet. Want a third line for it?'
    expect(splitDoesNot(plain)).toEqual({ lead: plain, doesNot: [] })
    expect(splitDoesNot('Done. Not included / approximated: the 2.5% rule; no fees.').doesNot).toEqual(['The 2.5% rule', 'Fees'])
  })
})

describe('a pasted script is recognised', () => {
  it('Pine is a script, a description is not', () => {
    expect(looksLikeScript('//@version=5\nindicator("My EMA", overlay=true)\nplot(ta.ema(close, 20))')).toBe(true)
    expect(looksLikeScript('show me when it breaks out on big volume')).toBe(false)
  })
})

// (2026-12-19, dev asks L028, L032, M011, M013, M016) a decline that offers the nearest build is accepted in one press
describe('a decline that offers a build', () => {
  const news = 'UCT does not hold Reddit or any other social-media posts, so there is no daily mention count to plot. '
    + 'The closest series is the daily count of company news stories. Want a pane under the chart plotting the daily company news count instead?'
  it('offers the build as the first button, as a request that stands on its own', async () => {
    const { friendlyRefusal, offeredBuild } = await import('./plainWords.js')
    const r = friendlyRefusal({ gate: 'unsupported:js-declined', reason: news, kind: 'unsupported', words: 'reddit mentions' })
    expect(r.steps[0]).toEqual({ label: 'Yes, build that', message: 'Yes, build a pane under the chart plotting the daily company news count instead' })
    expect(r.steps.length).toBe(3)
    expect(offeredBuild('No order book here. Want me to build that close-location volume split?')).toBe('Yes, build that close-location volume split')
    expect(offeredBuild('UCT has no such data. Would you like me to shade the sessions instead?')).toBe('Yes, shade the sessions instead')
  })
  it('adds nothing when the decline ends on no offer', async () => {
    const { friendlyRefusal, offeredBuild } = await import('./plainWords.js')
    const r = friendlyRefusal({ gate: 'unsupported:js-declined', reason: 'UCT does not hold order book data, so nothing was built.', kind: 'unsupported' })
    expect(r.steps.map(s => s.label)).toEqual(['Describe it a different way', 'Browse UCT’s built-in indicators'])
    expect(offeredBuild('Want it? Here is why not.')).toBe('')
    expect(offeredBuild('')).toBe('')
  })
})

// (2026-12-19) every closing offer is one press, on a reply that built something too
describe('offerStep', () => {
  it('turns the reply\'s last offer question into an answer that stands on its own', async () => {
    const { offerStep } = await import('./plainWords.js')
    expect(offerStep('The candles are painted by trend. The EMA itself is not drawn. Want the 21-bar EMA plotted on the chart too?'))
      .toEqual({ label: 'Yes, do that', message: 'Yes, the 21-bar EMA plotted on the chart too' })
    expect(offerStep('Done. Want me to add an alert on the cross? Checked on AAPL daily, 260 bars.').message).toBe('Yes, add an alert on the cross')
    expect(offerStep('Built. Should I make the length a setting?').message).toBe('Yes, make the length a setting')
  })
  it('is null when the reply closes on no offer', async () => {
    const { offerStep } = await import('./plainWords.js')
    expect(offerStep('The line is the 50-day average. Why does it lag? Because it averages 50 closes.')).toBeNull()
    expect(offerStep('Which average should I plot?')).toBeNull()
    expect(offerStep('')).toBeNull()
  })
})
