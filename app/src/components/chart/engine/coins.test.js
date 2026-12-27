// ⭐⭐⭐ (2026-12-27) A COIN READ ON A STOCK'S CHART. The rules are TradingView's, measured on NYSE:RDDT at 1D, 60 and 1W (hist-check-908 to -915, held
// locally: exchange prices); the rows here are made up so that every expected number can be read off its date.
import { describe, it, expect } from 'vitest'
import { coinNamed, coinRowOf, coinBarsAsk, coinHeldOf, coinSourceNote, COINS } from './pineCrypto.js'
import { coinRequest, chartBarSpan, coinPeriods } from './runtime/coinRequest.js'
import { computeRuntimeColumns } from './runtime/runtimeColumns.js'
import { witnessRowOf, spellingUnservable, heldFetchesOf, resolveOtherSymbols, fetchableOtherSymbols } from './otherSymbols.js'
import { otherSymbolSourceNotesFor } from './ast/symbolSubstitution.js'
import { chartBarsWindows } from './useSecondarySources.js'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { paste, openDoor, closeDoor } from './runtime/__tests__/memberDoorRun.js'

const DAY = 86400
const unix = (iso) => Date.parse(`${iso}T00:00:00Z`) / 1000
const isoOf = (s) => new Date(s * 1000).toISOString().slice(0, 10)
/** The coin's days from `a` to `b`: the close of 2026-12-24 is 1224, its open a tenth less, 10 dollars of volume for each dollar of price. */
const priceOf = (iso) => Number(iso.slice(5, 7)) * 100 + Number(iso.slice(8, 10))
const daysOf = (a, b) => { const out = []; for (let t = unix(a); t <= unix(b); t += DAY) { const c = priceOf(isoOf(t)); out.push({ t: isoOf(t), o: c - 0.1, h: c + 1, l: c - 1, c, v: c * 10 }) } return out }
/** Its hours: the close of 14:00 on the 24th is 241400. */
const hoursOf = (a, b) => { const out = []; for (let t = unix(a); t < unix(b) + DAY; t += 3600) { const d = new Date(t * 1000); const c = d.getUTCDate() * 10000 + d.getUTCHours() * 100; out.push({ t, o: c - 1, h: c + 1, l: c - 2, c, v: c }) } return out }
const COIN_DAYS = daysOf('2026-10-20', '2026-12-27')
const COIN_HOURS = hoursOf('2026-12-20', '2026-12-27')
// the sessions of 2026-12-14 to -24 (the 25th is a holiday)
const SESSIONS = ['14', '15', '16', '17', '18', '21', '22', '23', '24'].map((d) => ({ t: `2026-12-${d}`, o: 1, h: 2, l: 0.5, c: 1.5, v: 100 }))
const HOURS = [14.5, 15.5, 20.5].map((h) => ({ t: unix('2026-12-23') + h * 3600, o: 1, h: 2, l: 0.5, c: 1.5, v: 100 }))
const entry = (bars, x = {}) => ({ status: 'available', bars, newestBarIsForming: true, ...x })
const STOCK = { ticker: 'RDDT', exchange: 'NYSE', securityType: 'CS' }
const run = (expr, { tf = 'D', bars = SESSIONS, forming = false, symbol = STOCK, days = entry(COIN_DAYS), hours = entry(COIN_HOURS) } = {}) => Array.from(computeRuntimeColumns(
  { id: 'c', meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: 'runtime:c', source: `//@version=6\nindicator("a")\nplot(${expr})`, outputs: { p0: 0 } } }, bars,
  { tf, newestBarIsForming: forming, historyFromListing: true, symbol, exchangeOf: () => null, secondary: new Map(tf === 'D' ? [['BTCUSD', days]] : [['BTCUSD', hours], ['BTCUSD@D', days]]) }).p0)
const ask = (tf, e = 'close', more = '', s = 'COINBASE:BTCUSD') => `request.security("${s}", ${tf}, ${e}${more})`
const AHEAD = ', lookahead = barmerge.lookahead_on'

describe('which names are coins', () => {
  it.each(['COINBASE:BTCUSD', 'BTCUSD', 'BINANCE:BTCUSDT', 'BTCUSDT', 'BINANCE:BTCUSDC', 'BINANCE:BTCUSDT.P', 'BINANCE:BTCUSDTPERP', 'CRYPTO:BTCUSD', 'INDEX:BTCUSD', 'OKX:BTCUSDT'])('%s is Bitcoin', (s) => {
    const [ticker, venue = ''] = s.split(':').reverse()
    expect(coinNamed(venue, ticker)).toBe('BTC')
    expect(witnessRowOf(venue, ticker)).toBe(coinRowOf('', 'BTCUSD'))
    expect(spellingUnservable(s)).toBeNull()
  })
  // ⛔ each read beside ours in hist-check-908 / -913: another day, no longer traded, another instrument, or not a pair in dollars
  it.each(['HTX:BTCUSDT', 'HUOBI:BTCUSDT', 'FTX:BTCUSD', 'BITTREX:BTCUSD', 'BITMEX:XBTUSD', 'XBTUSD', 'BTCUSDT.P', 'BINANCE:BTCEUR', 'BINANCE:ETHBTC', 'EURUSD', 'XAUUSD', 'BINANCE:MATICUSDT', 'NASDAQ:BTCUSD'])('⛔ %s is not', (s) => {
    const [ticker, venue = ''] = s.split(':').reverse()
    expect(coinNamed(venue, ticker)).toBeNull()
    expect(spellingUnservable(s) || venue === 'NASDAQ').toBeTruthy()
  })
  it('no coin is named twice, and none is a currency or a metal', () => {
    expect(COINS.size).toBe(69)
    for (const x of ['EUR', 'GBP', 'XAU', 'XAG', 'USDT', 'USD']) expect(COINS.has(x)).toBe(false)
  })
})

describe('what each bar of the chart reads', () => {
  it('a daily chart: the coin\'s day before, Sunday on a Monday', () => {
    expect(run(ask('"D"'))).toEqual([1213, 1214, 1215, 1216, 1217, 1220, 1221, 1222, 1223])
    expect(run(ask('timeframe.period'))).toEqual(run(ask('"D"')))
  })
  it('its own past counts its own days, weekends too', () => {
    expect(run(ask('"D"', 'close[1]'))).toEqual([1212, 1213, 1214, 1215, 1216, 1219, 1220, 1221, 1222])
    expect(run(ask('"D"', 'ta.sma(close, 3)'))[5]).toBe(1219)
  })
  it('a week: the one that ended on the Sunday before, on every day of it', () => {
    expect(run(ask('"W"'))).toEqual([1213, 1213, 1213, 1213, 1213, 1220, 1220, 1220, 1220])
    expect(run(ask('"W"', 'open'))[5]).toBeCloseTo(1213.9, 9)
    expect(run(ask('"M"'))).toEqual(SESSIONS.map(() => 1130))
  })
  it('look-ahead reads the day, or the week, the chart\'s day is inside', () => {
    expect(run(ask('"D"', 'close', AHEAD))).toEqual(SESSIONS.map((b) => priceOf(b.t)))
    expect(run(ask('"W"', 'close', AHEAD))).toEqual([1220, 1220, 1220, 1220, 1220, 1227, 1227, 1227, 1227])
  })
  it('the time of the bar it reads is midnight UTC, and its close the next one', () => {
    expect(run(ask('"D"', 'time'))[5]).toBe(unix('2026-12-20') * 1000)
    expect(run(ask('"W"', 'time_close'))[5]).toBe(unix('2026-12-21') * 1000)
  })
  it('an average of it, asked for first and averaged after, is of the bars the chart reads', () => {
    const src = (e) => `//@version=6\nindicator("a")\np = request.security("COINBASE:BTCUSD", "D", close)\nw = request.security("BTCUSD", "W", close)\nplot(${e})`
    const plot = (e) => Array.from(computeRuntimeColumns({ id: 'c', meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: 'runtime:c', source: src(e), outputs: { p0: 0 } } }, SESSIONS,
      { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: STOCK, exchangeOf: () => null, secondary: new Map([['BTCUSD', entry(COIN_DAYS)]]) }).p0)
    expect(plot('ta.sma(p, 3)').slice(2, 6)).toEqual([1214, 1215, 1216, (1216 + 1217 + 1220) / 3])
    expect(plot('ta.highest(w, 2) - p[1]').slice(5)).toEqual([1220 - 1217, 0, -1, -2])
  })
  it('its volume is in coins', () => expect(run(ask('"D"', 'volume'))[0]).toBe(10))
  it('a bar still moving reads the coin as far as it has gone', () => {
    expect(run(ask('"D"'), { forming: true }).slice(-2)).toEqual([1222, 1227])
  })
  it('an hourly chart: the hour that is over when the chart\'s hour closes, and the day before', () => {
    expect(run(ask('timeframe.period'), { tf: '60', bars: HOURS })).toEqual([231400, 231500, 232000])
    expect(run(ask('"240"'), { tf: '60', bars: HOURS })).toEqual([231100, 231500, 231900])
    expect(run(ask('"D"'), { tf: '60', bars: HOURS })).toEqual([1222, 1222, 1222])
    expect(run(ask('"D"', 'close', AHEAD), { tf: '60', bars: HOURS })).toEqual([1223, 1223, 1223])
  })
  it('a weekly chart: the day before its last session, and with look-ahead its first session\'s', () => {
    const weeks = ['2026-12-18', '2026-12-25'].map((t) => ({ ...SESSIONS[0], t }))
    expect(run(ask('"D"'), { tf: 'W', bars: weeks })).toEqual([1217, 1223])           // the 25th is a holiday: the 24th's close
    expect(run(ask('"D"', 'close', AHEAD), { tf: 'W', bars: weeks })).toEqual([1214, 1221])
    expect(run(ask('timeframe.period'), { tf: 'W', bars: weeks })).toEqual([1213, 1220])
  })
  it('on a coin\'s own chart each day reads its own', () => {
    const bars = daysOf('2026-12-20', '2026-12-23')
    expect(run(ask('"D"'), { bars, symbol: { ticker: 'ETHUSD', exchange: 'CRYPTO', securityType: 'CRYPTO' } })).toEqual([1220, 1221, 1222, 1223])
  })
  it('two names of one coin are one series', () => {
    expect(run(`${ask('"D"', 'close', '', 'BINANCE:BTCUSDT')} - ${ask('"D"')}`)).toEqual(SESSIONS.map(() => 0))
  })
})

describe('⛔ what is not known is never drawn', () => {
  it('before the coin\'s first bar there is no price; before a page that ends early the read is refused or waited for', () => {
    const young = COIN_DAYS.filter((b) => b.t >= '2026-12-16')
    expect(run(ask('"D"'), { days: entry(young, { askedBars: 500 }) }).slice(0, 4)).toEqual([NaN, NaN, NaN, 1216])
    const spans = SESSIONS.map((b) => chartBarSpan(b.t, 'D'))
    expect(coinRequest(young, spans, { code: 'D' }).early).toBe(3)
    expect(() => run(ask('"D"'), { days: entry(young, { askedBars: 12 }) })).toThrow(/still loading/)
  })
  it('a coin bar that should be over and is not held stops the run there, never a day-old price', () => {
    const spans = SESSIONS.map((b) => chartBarSpan(b.t, 'D'))
    const late = COIN_DAYS.filter((b) => b.t <= '2026-12-20')
    expect(coinRequest(late, spans, { code: 'D' }).stale).toBe(6)                      // the 22nd should read the 21st
    expect(coinRequest(COIN_DAYS, spans, { code: 'D' }).stale).toBe(-1)
    expect(run(ask('"D"'), { days: entry(late) }).slice(5)).toEqual([1220, NaN, NaN, NaN])
  })
  it('gaps are refused by name, and so is a timeframe below a daily chart\'s', () => {
    expect(() => run(ask('"W"', 'close', ', gaps = barmerge.gaps_on'))).toThrow(/with gaps/)
    expect(() => run(ask('"60"'))).toThrow(/lower-tf|below this chart/)
  })
})

describe('the bars a chart asks for', () => {
  it('a coin has more bars than a stock over the same time', () => {
    expect([coinBarsAsk('BTCUSD', 'D', 600), coinBarsAsk('BTCUSD', '60', 600), coinBarsAsk('SPY', 'D', 600), coinBarsAsk('BTCUSD', '5', 30000)]).toEqual([910, 3610, 600, 60000])
    expect(chartBarsWindows(['BTCUSD', 'SPY'], 'D', 600).map((w) => [w.key, w.bars])).toEqual([['BTCUSD', 910], ['SPY', 600]])
  })
  it('its days beside its hours on an intraday chart, its days alone on a weekly one', () => {
    expect(coinHeldOf('BTCUSD', '15').map((h) => h.key)).toEqual(['BTCUSD', 'BTCUSD@D'])
    expect(heldFetchesOf('BTCUSD', 'W').map((h) => h.key)).toEqual(['BTCUSD@D'])
    expect([coinHeldOf('BTCUSD', 'D'), coinHeldOf('SPY', 'W')]).toEqual([[], []])
  })
  it('⛔ a chart no coin bars are held for says so', () => {
    const def = { compute: { kind: 'ast', ast: { type: 'sym', value: 'BTCUSD', args: [{ type: 'num', value: 0 }] } }, meta: { recurrenceOrigin: 'pine', otherSymbols: [{ ticker: 'BTCUSD', spellings: ['COINBASE'] }] } }
    expect(resolveOtherSymbols(def, { tf: '240', secondary: new Map(), requestCode: null }).refused[0].reason).toMatch(/is a coin/)
  })
  it('periods hold the first open, the highest high, the lowest low and the last close', () => {
    const [w] = coinPeriods(daysOf('2026-12-14', '2026-12-20'), 'W')
    expect(w.bar).toMatchObject({ o: 1213.9, h: 1221, l: 1213, c: 1220 })
  })
})

describe('what the member is told', () => {
  it('the note names the coin, and that its volume is every exchange\'s', () => {
    expect(coinSourceNote('BTCUSDT', 'BINANCE')).toMatch(/`BINANCE:BTCUSDT`.*UCT's own BTC price.*every exchange's trades/)
    expect(otherSymbolSourceNotesFor([{ ticker: 'ETHUSD', spellings: ['COINBASE'] }])[0].note).toMatch(/UCT's own ETH price/)
  })
  it('a pasted script that reads two coins is shown, with a note for each', () => {
    openDoor()
    try {
      const source = '//@version=6\nindicator("Pair")\nf(x) => request.security(x, "D", ta.sma(close, 3))\nplot(f("COINBASE:BTCUSD") / f("ETHUSD"))'
      const double = COIN_DAYS.map((b) => ({ ...b, o: b.o * 2, h: b.h * 2, l: b.l * 2, c: b.c * 2 }))
      const got = paste(source, { bars: SESSIONS, supply: { BTCUSD: double, ETHUSD: COIN_DAYS } })
      expect(got.ok, got.reason).toBe(true)
      expect(got.asked).toEqual(['BTCUSD', 'ETHUSD'])
      expect(got.plots[0].map((v) => Math.round(v * 1e9) / 1e9)).toEqual(SESSIONS.map(() => 2))
      const built = memberPaneDefinition({ source: source.replace('COINBASE:BTCUSD', 'BINANCE:BTCUSDT'), id: 'u_coins', name: 'c' })
      expect(fetchableOtherSymbols(built.definition)).toEqual(['BTCUSD', 'ETHUSD'])
      const long = memberPaneDefinition({ source: '//@version=6\nindicator("a")\nplot(request.security("BINANCE:BTCUSDTPERP", "D", close))', id: 'u_long', name: 'c' })
      expect(long.ok, long.reason).toBe(true)
      expect(fetchableOtherSymbols(long.definition)).toEqual(['BTCUSD'])
      expect(JSON.stringify(built.definition)).toMatch(/UCT's own BTC price[^]*UCT's own ETH price/)
    } finally { closeDoor() }
  })
})
