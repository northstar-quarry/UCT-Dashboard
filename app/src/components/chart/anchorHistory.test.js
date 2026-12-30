// "No bars at the date" waits for the whole history (review of #2947, M2; LOW 1: the store D/W/M branch had no rail).
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { anchorHistoryDone, anchorInGap, anchorGapProved } from './anchorHistory'

const base = { anchorEarliest: true, hasOverride: false, overridePending: false, intraday: false, validating: false, fetchDepth: 12500, fullTarget: 12500, store: true, deepPending: () => false }

describe('anchorHistoryDone', () => {
  it('not before the held rows: done', () => { expect(anchorHistoryDone({ ...base, anchorEarliest: false, validating: true })).toBe(true) })
  it('a host\'s bars: done once no longer pending', () => {
    expect(anchorHistoryDone({ ...base, hasOverride: true, overridePending: true })).toBe(false)
    expect(anchorHistoryDone({ ...base, hasOverride: true, overridePending: false, deepPending: () => true })).toBe(true)
  })
  it('intraday: done once its window answered', () => {
    expect(anchorHistoryDone({ ...base, intraday: true, validating: true })).toBe(false)
    expect(anchorHistoryDone({ ...base, intraday: true, fetchDepth: 1, deepPending: () => true })).toBe(true)
  })
  it('store D/W/M: the full depth asked, settled, AND no deep history still due', () => {
    expect(anchorHistoryDone({ ...base, fetchDepth: 2000 }), 'the full depth not asked yet').toBe(false)
    expect(anchorHistoryDone({ ...base, validating: true }), 'still reading').toBe(false)
    expect(anchorHistoryDone({ ...base, deepPending: () => true }), 'the deep history is still due').toBe(false)
    expect(anchorHistoryDone(base)).toBe(true)
    expect(anchorHistoryDone({ ...base, deepPending: () => { throw new Error('x') } }), 'a throw reads as not due').toBe(true)
  })
  // (2026-12-30, HFA daily at 12/20/2007: 16 bars, all there are, and "Loading" for good: a re-check was on its way)
  it('store D/W/M: a series proved whole is done, a re-check on its way or not; no other chart reads that proof', () => {
    const late = { ...base, store: true, validating: true, fetchDepth: 600, deepPending: () => true }
    expect(anchorHistoryDone({ ...late, whole: () => true })).toBe(true)
    expect(anchorHistoryDone({ ...late, whole: () => false }), 'not proved: as before').toBe(false)
    expect(anchorHistoryDone(late), 'no proof given: as before').toBe(false)
    expect(anchorHistoryDone({ ...late, whole: () => { throw new Error('no store') } }), 'a throw proves nothing').toBe(false)
    expect(anchorHistoryDone({ ...late, intraday: true, whole: () => true }), 'intraday waits for its window').toBe(false)
    expect(anchorHistoryDone({ ...late, store: false, whole: () => true }), 'no store: no such proof').toBe(false)
  })
  it('legacy D/W/M (no store): the full depth asked and settled', () => {
    expect(anchorHistoryDone({ ...base, store: false, deepPending: () => true })).toBe(true)
    expect(anchorHistoryDone({ ...base, store: false, fetchDepth: 2000 })).toBe(false)
  })
  it('anchorInGap: further back than any market closure leaves the newest bar', () => {
    const at = (iso) => Date.parse(`${iso}T00:00:00Z`)
    const gap = (date, bar, tf) => anchorInGap(at(date), at(bar), tf)
    // the longest closures: September 2001 (the 10th to the 17th), a holiday weekend
    for (const tf of ['1', '5', '60', '240', 'D']) expect([gap('2001-09-16', '2001-09-10', tf), gap('2018-10-14', '2016-05-11', tf)], tf).toEqual([false, true])
    expect([gap('2018-10-14', '2018-10-12', 'W'), gap('2018-10-18', '2018-10-19', 'W'), gap('2018-10-14', '2018-09-14', 'W')]).toEqual([false, false, true])
    expect([gap('2018-10-31', '2018-10-01', 'M'), gap('2018-12-31', '2018-10-01', '3M'), gap('2018-10-31', '2018-07-01', 'M')]).toEqual([false, false, true])
    expect([anchorInGap(NaN, 1, 'D'), anchorInGap(1, NaN, 'D')]).toEqual([false, false])
  })
  it('anchorGapProved: only with settled rows, and days held on both sides of the date', () => {
    const at = (iso) => Date.parse(`${iso}T00:00:00Z`)
    const days = (...isos) => isos.map((t) => ({ t }))
    const DAYS = days('2016-05-10', '2016-05-11', '2025-02-13', '2025-02-14')
    const HOURS = [{ t: at('2016-05-11') / 1000 + 19 * 3600 }]
    const say = (o) => anchorGapProved({ dateMs: at('2018-10-14'), barMs: at('2016-05-11') + 19 * 3600e3, tf: '60',
      toMs: (v) => (typeof v === 'number' ? v * 1000 : at(v)), settledRows: (tf) => (tf === 'D' ? DAYS : HOURS), ...o })
    expect(say({}), 'SNDK 1h').toBe(true)
    expect(say({ settledRows: (tf) => (tf === 'D' ? DAYS : null) }), 'its window filling, failed or a saved copy').toBe(false)
    expect(say({ settledRows: (tf) => (tf === 'D' ? null : HOURS) }), 'its days not settled, or not held').toBe(false)
    expect(say({ settledRows: (tf) => (tf === 'D' ? days('2016-05-11', '2018-10-12', '2025-02-13') : HOURS) }), 'it traded then: intraday rows we lack').toBe(false)
    expect(say({ settledRows: (tf) => (tf === 'D' ? days('2016-05-10', '2016-05-11', '2016-06-01', '2025-02-13') : HOURS) }), 'it traded after the bar shown').toBe(false)
    expect(say({ settledRows: (tf) => (tf === 'D' ? days('2016-05-11') : HOURS) }), 'no later day held').toBe(false)
    const d = { tf: 'D', barMs: at('2016-05-11') }
    expect(say({ ...d, settledRows: () => DAYS }), 'D').toBe(true)
    expect(say({ tf: '240', settledRows: (tf) => (tf === 'D' ? null : DAYS) }), 'a custom intraday one').toBe(false)
    expect(say({ ...d, settledRows: () => null })).toBe(false)
    expect(say({ ...d, settledRows: () => days('2016-05-11') }), 'D, nothing later held').toBe(false)
    expect(say({ ...d, settledRows: () => null, ownRows: DAYS }), 'a host that brought its own bars').toBe(true)
    expect(say({ settledRows: null, ownRows: HOURS }), '...intraday ones prove nothing').toBe(false)
    expect(say({ ...d, dateMs: at('2016-05-14'), settledRows: () => DAYS }), 'a weekend').toBe(false)
  })
  // (2026-12-22, goal scorecard OFFHRS1222) BEZ 1m at 5/19/2023: the window's rows end 1/27/2011; BEZ's current listing began
  // 2/10/2026 and its days start 2/11/2026. No day at or before the date, so only the listing can prove the gap.
  it('anchorGapProved: a date before the symbol\'s CURRENT LISTING (a reused symbol), its final listing the witness', () => {
    const at = (iso) => Date.parse(`${iso}T00:00:00Z`)
    const MIN = [{ t: at('2011-01-27') / 1000 + 20 * 3600 }]
    const NEW_DAYS = [{ t: '2026-02-11' }, { t: '2026-02-12' }]
    const say = (o) => anchorGapProved({ dateMs: at('2023-05-19'), barMs: at('2011-01-27') + 20 * 3600e3, tf: '1',
      toMs: (v) => (typeof v === 'number' ? v * 1000 : at(v)), settledRows: (tf) => (tf === 'D' ? NEW_DAYS : MIN), listedMs: at('2026-02-10'), ...o })
    expect(say({}), 'BEZ 1m').toBe(true)
    expect(say({ tf: '5' }), 'BTQ 5m').toBe(true)
    // (2026-12-28, changed on purpose) the days start after the date and the rows end 12 years before it: said without a listing
    expect(say({ listedMs: null }), 'no listing known: days that start after the date, and a gap of 150 days or more').toBe(true)
    expect(say({ settledRows: (tf) => (tf === 'D' ? null : MIN) , listedMs: null }), '...nor with no days held').toBe(false)
    expect(say({ listedMs: at('1996-12-05') }), 'a listing before the date (MGLD) proves nothing').toBe(false)
    expect(say({ listedMs: at('2023-05-19') }), 'listed ON the date: not after it').toBe(false)
    expect(say({ settledRows: (tf) => (tf === 'D' ? NEW_DAYS : null) }), 'its window filling, failed or a saved copy').toBe(false)
    expect(say({ barMs: at('2023-05-17') + 20 * 3600e3 }), 'a bar days before the date: no gap, nothing said').toBe(false)
    expect(say({ settledRows: null, ownRows: MIN }), 'a host\'s own intraday bars, with the listing').toBe(true)
    // (review of #6008, F2) a held day at or before the date CONTRADICTS the listing (an uplisting after OTC trading, a vendor
    // list_date later than real trading): the days decide, as before the listing witness
    const HELD = [{ t: '2023-05-16' }, ...NEW_DAYS]
    expect(say({ settledRows: (tf) => (tf === 'D' ? HELD : MIN) }), 'a held day 3 days before the date: the listing is not believed').toBe(false)
    expect(say({ settledRows: (tf) => (tf === 'D' ? [{ t: '2023-05-19' }, ...NEW_DAYS] : MIN) }), '...a held day ON the date too').toBe(false)
    expect(say({ settledRows: (tf) => (tf === 'D' ? [] : MIN) }), 'no day held at all: the listing stands').toBe(true)
    const D = { tf: 'D', barMs: at('2011-01-27'), settledRows: () => [{ t: '2011-01-27' }, ...NEW_DAYS] }
    expect(say(D), 'D: its own days hold the bar shown, so the day rule decides (and proves it)').toBe(true)
    expect(say({ ...D, settledRows: () => [{ t: '2011-01-27' }, { t: '2023-05-10' }, ...NEW_DAYS] }), 'D: a day near the date, no gap').toBe(false)
  })
  it('StockChart passes the symbol\'s FINAL listing to the gap proof and names it in the note, never an issuer', () => {
    const src = readFileSync(resolve(globalThis.process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    expect(src).toMatch(/const _listedMs = _firstTradeDate \? _dateToMs\(_firstTradeDate\) : null/)
    expect(src).toMatch(/anchorGapProved\(\{[^}]*listedMs: _listedMs,/)
    expect(src).toMatch(/current listing began \$\{_mdy\(_firstTradeDate\)\}; shown: earlier rows under the symbol, to \$\{_mdy\(_gapBar\.t\)\}/)
    expect(src, '(review of #6008, F1) "first traded" claims more than a final first_trade_date proves').not.toMatch(/first traded \$\{/)
  })
  // ⭐ (2026-12-28, the goal scorecard CLEAN1222) BRR 1m at 9/11/2015: its rows end 8/9/2007 (an earlier company's), its days start
  // 7/31/2025, and its listing is not final. It drew 2007 and said nothing.
  it('anchorGapProved: a symbol whose days start after the date, its listing NOT final', () => {
    const at = (iso) => Date.parse(`${iso}T00:00:00Z`)
    const MIN = [{ t: at('2007-08-09') / 1000 + 19 * 3600 }]
    const DAYS = [{ t: '2025-07-31' }, { t: '2025-08-01' }], WEEKS = [{ t: '2025-08-01' }, { t: '2025-08-08' }]
    const held = (d, w = null) => (tf) => (tf === 'D' ? d : tf === 'W' ? w : MIN)
    const say = (o) => anchorGapProved({ dateMs: at('2015-09-11'), barMs: at('2007-08-09') + 19 * 3600e3, tf: '1',
      toMs: (v) => (typeof v === 'number' ? v * 1000 : at(v)), settledRows: held(DAYS), listedMs: null, ...o })
    expect(say({}), 'BRR 1m').toBe(true)
    expect(say({ settledRows: held(null, WEEKS) }), 'no day held, the weekly chart beside it').toBe(true)
    // silent: the same company's own history
    expect(say({ settledRows: held([{ t: '2007-08-09' }, ...DAYS.slice(1)]) }), 'a day before the date and one after: the rule before says it').toBe(true)
    expect(say({ settledRows: held([{ t: '2015-09-10' }, ...DAYS]) }), 'its days run up to the date').toBe(false)
    expect(say({ settledRows: held([{ t: '2015-09-11' }, ...DAYS]) }), '...or start on it').toBe(false)
    expect(say({ settledRows: held([{ t: '2015-09-10' }, ...DAYS], WEEKS) }), 'weeks never overrule held days').toBe(false)
    expect(say({ barMs: at('2015-09-11') - 149 * 86400e3 }), 'a gap of 149 days').toBe(false)
    expect(say({ barMs: at('2015-09-11') - 150 * 86400e3 }), 'CONTROL 150 days').toBe(true)
    expect(say({ settledRows: held(null, [{ t: '2015-09-18' }, ...WEEKS]) }), 'a week that may hold the date').toBe(false)
    expect(say({ listedMs: at('1996-12-05') }), 'a final listing before the date: it was listed then').toBe(false)
    // silent: nothing settled to say it from
    expect(say({ settledRows: held(null, null) }), 'no day and no week held').toBe(false)
    expect(say({ settledRows: (tf) => (tf === 'D' ? DAYS : null) }), 'its window filling, failed or a saved copy').toBe(false)
    expect(say({ settledRows: null, ownRows: MIN }), 'a host that brought its own rows').toBe(false)
  })
  // (2026-12-28, review of build 2) the looser reading of a past window (prefetch settledRows `pastWindow`) is the note's alone
  it('settledRows is called with the looser rule from the note only', () => {
    const root = resolve(globalThis.process.cwd(), 'src')
    const strip = (x) => x.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')
    const files = readdirSync(root, { recursive: true }).map(String).filter((f) => /\.jsx?$/.test(f) && !/\.test\.jsx?$/.test(f))
    const using = [], passing = []
    for (const f of files) {
      const raw = readFileSync(resolve(root, f), 'utf8')
      if (!/settledRows|storeSettledRows/.test(raw)) continue
      const src = strip(raw), name = f.replace(/\\/g, '/')
      if (name === 'data/barStore/prefetch.js') continue   // (it defines both)
      if (/\b(?:settledRows|storeSettledRows)\b/.test(src) && name !== 'components/chart/anchorHistory.js') {   // (anchorHistory takes it as an argument)
        using.push(name)
        for (const _m of src.matchAll(/\bpastWindow\b/g)) passing.push(name)
      }
    }
    expect(using, 'a new reader of settledRows: which rule does it need?').toEqual(['components/StockChart.jsx'])
    expect(passing).toEqual(['components/StockChart.jsx'])
    const sc = strip(readFileSync(resolve(root, 'components/StockChart.jsx'), 'utf8'))
    expect(sc.match(/storeSettledRows\(/g)).toHaveLength(1)
    expect(sc).toMatch(/anchorGapProved\(\{[\s\S]{0,400}?settledRows: \(t\) => \{ try \{ return storeSettledRows\(sym, t, t === resolvedTf \? \{ showExtended, viewWindow: _anchorViewWindow, pastWindow: true \} : \{\}\)/)
    const pf = strip(readFileSync(resolve(root, 'data/barStore/prefetch.js'), 'utf8'))
    expect(pf.match(/\bpastWindow\b/g), 'its default is off, and one line reads it').toHaveLength(2)
    expect(pf).toMatch(/pastWindow = false/)
  })
  it('StockChart decides its note with this function, passing the store\'s deepPending', () => {
    const src = readFileSync(resolve(globalThis.process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    // (2026-12-30, changed on purpose) a function: the note asks it again until it holds (chart/DateNote)
    expect(src).toMatch(/const _anchorHistoryDoneNow = \(\) => anchorHistoryDone\(\{/)
    expect(src).toMatch(/deepPending: \(\) => storeDeepPending\(sym, resolvedTf\), whole: _wholeDrawn,/)
    expect(src, 'whole, and the first bar held is the one drawn').toMatch(/const _wholeDrawn = \(\) => _storeWholeNow\(\) && _dateToMs\(_originRows\(\)\[0\]\?\.t\) === _dateToMs\(filteredBars\?\.\[0\]\?\.t\)/)
    expect(src.match(/proved=\{_anchorHistoryDoneNow\}/g)).toHaveLength(1)
    expect(src.match(/proved=\{_anchorGapNow\}/g)).toHaveLength(1)
    // another ticker, timeframe, date or bar is another note: the old one's looks end with it (DateNote.test N7)
    expect(src).toMatch(/<DateNote key=\{`gap\|\$\{sym\}\|\$\{resolvedTf\}\|\$\{anchorDate\}\|/)
    expect(src).toMatch(/<DateNote key=\{`first\|\$\{sym\}\|\$\{resolvedTf\}\|\$\{anchorDate\}\|/)
  })
})
