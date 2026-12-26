// The words of a reported bar (Release 4 spec B2, B4, B5). Every row of docs/test-data/bar-report-words.json is read
// here and by the server's test of its twin (api/services/bar_words.py): one fixture, two implementations.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { parseTf } from '../components/chart/timeframes'
import { BAR_COPY, barEnd, barFoldValue, barNotes, barSentence, barWhen, fmtPrice, fmtVolume, reportSymbol, tfWords } from './barWords'

function repoFile(...parts) {
  let dir = process.cwd()
  for (let i = 0; i < 8; i += 1) {
    const at = path.join(dir, ...parts)
    if (fs.existsSync(at)) return at
    dir = path.dirname(dir)
  }
  throw new Error(`barWords.test: ${parts.join('/')} not found from ${process.cwd()}`)
}
const FIXTURE = JSON.parse(fs.readFileSync(repoFile('docs', 'test-data', 'bar-report-words.json'), 'utf8'))
const NOW = Date.parse(FIXTURE.now)
const row = (bar) => `${bar.sym} ${bar.tf} ${bar.start}`

describe('the fixture both implementations read', () => {
  it('CONTROL: it is the file the spec names, with the rows the spec lists', () => {
    expect(FIXTURE.now).toBe('2026-12-23T17:00:00Z')
    expect(FIXTURE.sentences.length).toBeGreaterThanOrEqual(10)
    const has = (test) => FIXTURE.sentences.some((s) => test(s.bar, s))
    expect(has((b) => b.tf === '5' && b.sym === 'NVDA' && b.start === '2026-12-22T15:30:00Z'), 'the 5 minute bar of B4').toBe(true)
    expect(has((b) => b.tf === 'D' && 'o' in b), 'a daily bar').toBe(true)
    expect(has((b) => b.tf === 'W'), 'a weekly bar').toBe(true)
    expect(has((b, s) => b.tf === 'M' && s.when === 'Dec 2026'), 'a monthly bar').toBe(true)
    expect(has((b) => b.tf === '60'), 'an hourly bar').toBe(true)
    expect(has((b) => !('o' in b) && !('h' in b) && !('l' in b)), 'a line-chart bar (close only)').toBe(true)
    expect(has((b) => !('vol' in b)), 'a bar without volume').toBe(true)
    expect(has((b, s) => b.start === '2026-07-01T13:30:00Z' && s.when === 'Jul 1 09:30 ET'), 'a summer bar').toBe(true)
    expect(has((b, s) => b.start.startsWith('2025-') && /, 2025 \d\d:\d\d ET$/.test(s.when)), 'a bar from last year').toBe(true)
    expect(has((b) => Math.abs(b.c) < 1), 'a price under 1').toBe(true)
    // the rows the spec gives word for word
    expect(FIXTURE.prices).toEqual(expect.arrayContaining([[134.2, '134.20'], [10.125, '10.13'], [1.005, '1.00'], [0.5231, '0.5231'], [0.004512, '0.004512'], [1234.5, '1,234.50'], [-2.5, '-2.50']]))
    expect(FIXTURE.volumes).toEqual(expect.arrayContaining([[0, '0'], [950, '950'], [1234, '1.2K'], [999950, '1.0M'], [1200000, '1.2M'], [2500000000, '2.5B']]))
    expect(FIXTURE.tf_words).toEqual(expect.arrayContaining([['1', '1 minute'], ['60', '1 hour'], ['240', '4 hour'], ['D', 'Daily'], ['W', 'Weekly'], ['M', 'Monthly'], ['2D', '2 day'], ['3W', '3 week']]))
  })

  it('every bar in it has the shape that is sent (spec C2)', () => {
    for (const { bar } of FIXTURE.sentences) {
      expect(bar.v, row(bar)).toBe(1)
      expect(bar.start, row(bar)).toMatch(/^\d+$/.test(bar.tf) ? /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/ : /^\d{4}-\d{2}-\d{2}$/)
      expect(['o', 'h', 'l'].filter((k) => k in bar).length % 3, `${row(bar)}: o, h and l come together or not at all`).toBe(0)
      expect(typeof bar.c, row(bar)).toBe('number')
      for (const flag of ['forming', 'ha', 'ext']) expect(typeof bar[flag], `${row(bar)} ${flag}`).toBe('boolean')
      expect(Object.keys(BAR_COPY.style), row(bar)).toContain(bar.style)
      expect(['pointed', 'held', 'nearest', 'newest'], row(bar)).toContain(bar.pick)
    }
  })
})

describe('the words, row by row', () => {
  it.each(FIXTURE.sentences.map((s) => [row(s.bar), s]))('%s: the timeframe, the time and the line', (_name, s) => {
    expect(tfWords(s.bar.tf)).toBe(s.tf_words)
    expect(barWhen(s.bar, NOW)).toBe(s.when)
    expect(barSentence(s.bar, NOW)).toBe(s.sentence)
  })

  it.each(FIXTURE.prices)('price %s reads %s', (n, words) => {
    expect(fmtPrice(n)).toBe(words)
  })

  it.each(FIXTURE.volumes)('volume %s reads %s', (n, words) => {
    expect(fmtVolume(n)).toBe(words)
  })

  it.each(FIXTURE.tf_words)('timeframe %s reads %s', (code, words) => {
    expect(tfWords(code)).toBe(words)
  })
})

describe('when a bar\'s period ends: the rule "still forming" is decided by, here and on the server', () => {
  it('CONTROL: the fixture carries the cases, the unreadable ones included', () => {
    expect(FIXTURE.ends.length).toBeGreaterThanOrEqual(20)
    expect(FIXTURE.ends.filter((e) => e.end === null).length).toBeGreaterThanOrEqual(3)
    for (const tf of ['5', '60', 'D', '2D', 'W', '3W', 'M', '6M']) expect(FIXTURE.ends.some((e) => e.tf === tf && e.end), tf).toBe(true)
  })

  it.each(FIXTURE.ends.map((e) => [`${e.tf} ${e.start}`, e]))('%s', (_name, e) => {
    const end = barEnd({ tf: e.tf, start: e.start })
    expect(end === null ? null : `${new Date(end * 1000).toISOString().slice(0, 19)}Z`).toBe(e.end)
  })

  it('what is not a bar has no end', () => {
    expect([barEnd(null), barEnd({}), barEnd({ tf: '0', start: '2026-12-22T15:30:00Z' }), barEnd({ tf: '9999999D', start: '2026-12-22' })]).toEqual([null, null, null, null])
  })
})

describe('the symbol a report can carry', () => {
  it('upper-cased, 1 to 24 of the letters, the digits and . - : = ^ /', () => {
    expect(['NVDA', 'brk-b', ' BRK.B ', '^GSPC', 'EURUSD=X', 'X:BTCUSD', 'SPY/QQQ', 'A'.repeat(24)].map(reportSymbol))
      .toEqual(['NVDA', 'BRK-B', 'BRK.B', '^GSPC', 'EURUSD=X', 'X:BTCUSD', 'SPY/QQQ', 'A'.repeat(24)])
  })

  it('a theme index, a member\'s own series, a read with @, a space, too long, or not text: none', () => {
    expect(['$IDX:AI', 'MY:NAME_X', 'SECTOR:XLK@AAPL', 'NV DA', '', 'A'.repeat(25), null, 5].map(reportSymbol)).toEqual(['', '', '', '', '', '', '', ''])
  })
})

describe('the timeframe words and the chart read a code the same way', () => {
  const NOUN = { minutes: 'minute', hours: 'hour', days: 'day', weeks: 'week', months: 'month' }
  const ONE = { days: 'Daily', weeks: 'Weekly', months: 'Monthly' }
  const codes = [...new Set([...FIXTURE.tf_words.map(([code]) => code), ...FIXTURE.sentences.map((s) => s.bar.tf)])]

  it.each(codes)('%s: the unit and the count are parseTf\'s (components/chart/timeframes.js)', (code) => {
    const { unit, count } = parseTf(code)
    expect(Number.isNaN(count), `${code} is a code the chart can read`).toBe(false)
    expect(tfWords(code)).toBe(count === 1 && ONE[unit] ? ONE[unit] : `${count} ${NOUN[unit]}`)
  })

  it('a code the chart cannot read is shown as it is, never as a number of minutes', () => {
    expect(tfWords('Q')).toBe('Q')
    expect(tfWords('')).toBe('')
    expect(tfWords(undefined)).toBe('')
  })
})

describe('when the bar started', () => {
  const five = FIXTURE.sentences[0].bar

  it('an intraday bar shows the year once it is not this year in New York', () => {
    expect(barWhen(five, NOW)).toBe('Dec 22 10:30 ET')
    expect(barWhen(five, Date.parse('2027-01-04T15:00:00Z'))).toBe('Dec 22, 2026 10:30 ET')
    // 03:00 UTC on Jan 1 is still Dec 31 in New York: the bar is from this year there
    expect(barWhen(five, Date.parse('2027-01-01T03:00:00Z'))).toBe('Dec 22 10:30 ET')
  })

  it('the date is New York\'s, not UTC\'s, and the clock has 24 hours', () => {
    expect(barWhen({ tf: '5', start: '2026-12-23T00:30:00Z' }, NOW)).toBe('Dec 22 19:30 ET')
    expect(barWhen({ tf: '1', start: '2026-12-22T05:00:00Z' }, NOW)).toBe('Dec 22 00:00 ET')
    expect(barWhen({ tf: '1', start: '2026-12-22T09:05:00Z' }, NOW)).toBe('Dec 22 04:05 ET')
  })

  it('summer time and winter time are the zone\'s own (the same UTC hour reads an hour apart)', () => {
    expect(barWhen({ tf: '30', start: '2026-07-01T13:30:00Z' }, NOW)).toBe('Jul 1 09:30 ET')
    expect(barWhen({ tf: '30', start: '2026-12-01T13:30:00Z' }, NOW)).toBe('Dec 1 08:30 ET')
    // the hour before and after the clocks go back (2026-11-01 06:00 UTC)
    expect(barWhen({ tf: '5', start: '2026-11-01T05:55:00Z' }, NOW)).toBe('Nov 1 01:55 ET')
    expect(barWhen({ tf: '5', start: '2026-11-01T06:00:00Z' }, NOW)).toBe('Nov 1 01:00 ET')
  })

  it('days and weeks show the drawn date with its year, months the month and year', () => {
    expect(barWhen({ tf: 'D', start: '2026-12-22' }, NOW)).toBe('Dec 22, 2026')
    expect(barWhen({ tf: 'W', start: '2026-01-02' }, NOW)).toBe('Jan 2, 2026')
    expect(barWhen({ tf: '2D', start: '2025-03-09' }, NOW)).toBe('Mar 9, 2025')
    expect(barWhen({ tf: 'M', start: '2026-12-01' }, NOW)).toBe('Dec 2026')
    expect(barWhen({ tf: '3M', start: '2026-10-01' }, NOW)).toBe('Oct 2026')
  })

  it('a start it cannot read comes back as it is', () => {
    expect(barWhen({ tf: '5', start: 'soon' }, NOW)).toBe('soon')
    expect(barWhen({ tf: 'D', start: '2026-13-40' }, NOW)).toBe('2026-13-40')
    expect(barWhen(null, NOW)).toBe('')
  })
})

describe('numbers', () => {
  it('a price is rounded on the stored number, half away from zero', () => {
    expect(fmtPrice(10.125)).toBe('10.13')       // stored exactly: the half goes up
    expect(fmtPrice(-10.125)).toBe('-10.13')
    expect(fmtPrice(1.005)).toBe('1.00')         // stored a hair under 1.005
    expect(fmtPrice(0.99996)).toBe('1.0000')     // under 1 has four decimals, whatever it rounds to
    expect(fmtPrice(1234567.891)).toBe('1,234,567.89')
    expect(fmtPrice(999.999)).toBe('1,000.00')
  })

  it('what is not a number has no words', () => {
    for (const bad of [NaN, Infinity, -Infinity, null, undefined, '12', true]) {
      expect(fmtPrice(bad), String(bad)).toBe('')
      expect(fmtVolume(bad), String(bad)).toBe('')
    }
    expect(fmtVolume(-1)).toBe('')
  })

  it('the volume unit steps up where one decimal of the smaller unit would read 1000.0', () => {
    expect(fmtVolume(999949)).toBe('999.9K')
    expect(fmtVolume(999950)).toBe('1.0M')
    expect(fmtVolume(999949999)).toBe('999.9M')
    expect(fmtVolume(999950000)).toBe('1.0B')
    expect(fmtVolume(999)).toBe('999')
    expect(fmtVolume(1000)).toBe('1.0K')
  })
})

describe('the line above the text box', () => {
  const candle = FIXTURE.sentences[0].bar

  it('a candle carries open, high, low, close and volume, in that order', () => {
    expect(barSentence(candle, NOW)).toBe('Bar: NVDA, 5 minute, Dec 22 10:30 ET. Open 134.20, High 134.80, Low 133.90, Close 134.55, Volume 1.2M.')
  })

  it('a line or area chart carries the close only', () => {
    const { o: _o, h: _h, l: _l, ...line } = { ...candle, tf: 'D', start: '2026-12-22', vol: 48300000, style: 'line' }
    expect(barSentence(line, NOW)).toBe('Bar: NVDA, Daily, Dec 22, 2026. Close 134.55, Volume 48.3M.')
    // one of the three missing is the same as all three missing: never half a candle
    expect(barSentence({ ...line, o: 134.2, h: 134.8 }, NOW)).toBe('Bar: NVDA, Daily, Dec 22, 2026. Close 134.55, Volume 48.3M.')
  })

  it('volume is left out when the chart has none for that bar, and a volume of 0 is said', () => {
    const { vol: _vol, ...bare } = candle
    expect(barSentence(bare, NOW)).toBe('Bar: NVDA, 5 minute, Dec 22 10:30 ET. Open 134.20, High 134.80, Low 133.90, Close 134.55.')
    expect(barSentence({ ...candle, vol: 0 }, NOW)).toMatch(/Close 134\.55, Volume 0\.$/)
    expect(barSentence({ ...candle, vol: NaN }, NOW)).toMatch(/Close 134\.55\.$/)
  })

  it('no close, no line', () => {
    expect(barSentence({ ...candle, c: undefined }, NOW)).toBe('')
    expect(barSentence(null, NOW)).toBe('')
    expect(barFoldValue(null, NOW)).toBe('')
  })
})

describe('the notes under the line', () => {
  const base = { ...FIXTURE.sentences[0].bar, pick: 'pointed', forming: false, ha: false }

  it('the bar under the pointer, finished, plain candles: no note', () => {
    expect(barNotes(base)).toEqual([])
  })

  it.each([
    ['held', 'This is the bar you last held on.'],
    ['nearest', 'This is the bar nearest to where you opened the menu.'],
    ['newest', 'This is the newest bar on the chart. To report a different bar, hold on it first, then open the menu.'],
  ])('pick %s says which bar it is', (pick, words) => {
    expect(barNotes({ ...base, pick })).toEqual([words])
  })

  it('a bar that was still forming says so', () => {
    expect(barNotes({ ...base, forming: true })).toEqual(['This bar was still forming, so its values were changing.'])
  })

  it('Heikin-Ashi says whose values these are', () => {
    expect(barNotes({ ...base, ha: true })).toEqual(['Heikin-Ashi is on, so these are Heikin-Ashi values.'])
  })

  it('all three apply: which bar first, then forming, then Heikin-Ashi', () => {
    expect(barNotes({ ...base, pick: 'newest', forming: true, ha: true })).toEqual([BAR_COPY.pick.newest, BAR_COPY.forming, BAR_COPY.ha])
  })

  it('only a real true counts, and an unknown pick says nothing', () => {
    expect(barNotes({ ...base, pick: 'toString', forming: 'yes', ha: 1 })).toEqual([])
    expect(barNotes(null)).toEqual([])
  })
})

describe('the row in "What we send"', () => {
  const candle = FIXTURE.sentences[0].bar

  it('is the line without its lead, then how the chart was set', () => {
    expect(barFoldValue(candle, NOW)).toBe(
      'NVDA, 5 minute, Dec 22 10:30 ET. Open 134.20, High 134.80, Low 133.90, Close 134.55, Volume 1.2M. '
      + 'Candles, Heikin-Ashi off, extended hours on, bar finished.',
    )
    expect(BAR_COPY.foldLabel).toBe('Bar')
  })

  it.each([
    ['hollow', 'Hollow candles'], ['hlc', 'HLC bars'], ['bars', 'Bars'], ['line', 'Line'], ['area', 'Area'], ['candles', 'Candles'],
  ])('style %s reads %s', (style, words) => {
    expect(barFoldValue({ ...candle, style }, NOW)).toContain(`. ${words}, Heikin-Ashi off`)
  })

  it('says each switch as it was: Heikin-Ashi, extended hours, forming', () => {
    expect(barFoldValue({ ...candle, ha: true, ext: false, forming: true }, NOW)).toMatch(/Volume 1\.2M\. Candles, Heikin-Ashi on, extended hours off, still forming\.$/)
  })

  it('a style it does not know is left out, never printed raw', () => {
    expect(barFoldValue({ ...candle, style: 'constructor' }, NOW)).toMatch(/Volume 1\.2M\. Heikin-Ashi off, extended hours on, bar finished\.$/)
    const { style: _style, ...none } = candle
    expect(barFoldValue(none, NOW)).toMatch(/Volume 1\.2M\. Heikin-Ashi off, extended hours on, bar finished\.$/)
  })
})

describe('the menu row and the placeholder', () => {
  it('the row names the bar that will be reported', () => {
    expect(BAR_COPY.menuLabel('Dec 22 10:30 ET')).toBe('Report this bar (Dec 22 10:30 ET)')
    expect(BAR_COPY.menuLabel('')).toBe('Report this bar')
  })

  it('the placeholder asks about the bar', () => {
    expect(BAR_COPY.placeholder).toBe('What looks wrong with this bar?')
  })

  it('no member string has an em dash or the words the panel never uses', () => {
    const strings = []
    const walk = (v) => { if (typeof v === 'string') strings.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk) }
    walk(BAR_COPY)
    strings.push(BAR_COPY.menuLabel('x'))
    expect(strings.length).toBeGreaterThan(15)
    for (const s of strings) expect(s, s).not.toMatch(/—|–|\bticket|\bresolved\b|in progress/i)
  })
})

describe('⛔ the file imports nothing', () => {
  it('no import, no require: the chart chunk and the panel chunk both take it without taking anything else', () => {
    const src = fs.readFileSync(repoFile('app', 'src', 'lib', 'barWords.js'), 'utf8')
    expect(src).not.toMatch(/^\s*import\s/m)
    expect(src).not.toMatch(/\bimport\(|\brequire\(/)
    expect(src.length).toBeGreaterThan(2000)   // CONTROL: the file was read
  })
})
