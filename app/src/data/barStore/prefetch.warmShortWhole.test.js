// A THIN NAME'S WHOLE SERIES, HELD FROM THE SERVER'S ANSWER, PAINTS ON THE CLICK (the paired A/B of #4348, 2026-12-09 04:45-05:15Z,
// after every session had closed: no warm gain, A 177/195, B 178/196). The warm misses were thin names (MWHS, TVIVU, SCPQU)
// whose held REST copy went `gate=route:prepare`, `out=current`, 35-50 ms, on every click. Not the closed-session rule: the
// switch's look (peekDisplayable, `_closedSettled`) said displayable. The copy is short of COVER_ROWS because it is the whole
// series (MWHS: 14 rows at 5m, 200 at 1h), and the switch's "nothing more is coming" rule (useSymbolHandoff paintsWholeNow:
// the lake not due and `heldRows(..., { answered: true })`) read 0: "answered" was the key's network record, which is
// COLLECTED once its one-shot ask settles and no chart holds the key (network `_gc`). Intraday now reads the entry's own
// server answer (prefetch `_answeredHere`); D/W/M keeps the record (its only proof the copy is not an earlier day's).
// The answers below are the production answers' shape (GET /api/bars/MWHS?tf=5 and ?tf=60, 2026-12-09 04:49Z): the
// rows' times, `verified_through` 23:48 ET, `tail_status` verified, the grids and cache keys. Real store, real facade.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { COVER_ROWS } from './coverRows'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const READ_AT = Date.UTC(2026, 11, 9, 4, 49, 40)          // Tue 2026-12-08 23:49:40 ET: every session closed
const VT = 1796791680                                      // verified_through, 23:48 ET
const bar = (t, i) => ({ t, o: 20.7 + (i % 5) / 10, h: 21 + (i % 5) / 10, l: 20.5, c: 20.8, v: 100 + i })
// MWHS 5m: its 14 rows, the newest 12:35 ET Tuesday
const T5 = [1795530600, 1795532700, 1795533000, 1795619400, 1795790700, 1796049300, 1796235300, 1796235600, 1796309100, 1796416500, 1796740200, 1796740800, 1796745900, 1796751300]
// MWHS 1h: its 200 rows (the regular-session 1h grid), the newest 12:30 ET Tuesday
const T60 = [
  1784125800, 1784129400, 1784133000, 1784140200, 1784208600, 1784212200, 1784215800, 1784223000, 1784226600,
  1784230200, 1784295000, 1784298600, 1784302200, 1784309400, 1784313000, 1784316600, 1784554200, 1784557800,
  1784561400, 1784565000, 1784640600, 1784644200, 1784647800, 1784651400, 1784658600, 1784730600, 1784734200,
  1784737800, 1784741400, 1784745000, 1784817000, 1784820600, 1784899800, 1784914200, 1785159000, 1785245400,
  1785252600, 1785256200, 1785259800, 1785331800, 1785335400, 1785349800, 1785418200, 1785421800, 1785425400,
  1785429000, 1785432600, 1785504600, 1785508200, 1785511800, 1785763800, 1785940200, 1785943800, 1785947400,
  1786023000, 1786030200, 1786041000, 1786109400, 1786113000, 1786131000, 1786368600, 1786386600, 1786455000,
  1786462200, 1786469400, 1786473000, 1786476600, 1786541400, 1786555800, 1786627800, 1786645800, 1786649400,
  1786714200, 1786973400, 1786980600, 1786987800, 1786995000, 1787059800, 1787063400, 1787077800, 1787146200,
  1787157000, 1787160600, 1787164200, 1787167800, 1787232600, 1787250600, 1787319000, 1787751000, 1787758200,
  1787761800, 1787837400, 1787844600, 1787923800, 1787927400, 1787941800, 1787945400, 1788183000, 1788186600,
  1788193800, 1788197400, 1788269400, 1788273000, 1788276600, 1788355800, 1788359400, 1788442200, 1788445800,
  1788449400, 1788453000, 1788463800, 1788528600, 1788960600, 1788975000, 1789047000, 1789133400, 1789151400,
  1789392600, 1789396200, 1789410600, 1789482600, 1789493400, 1789497000, 1789565400, 1790015400, 1790019000,
  1790602200, 1790609400, 1791207000, 1791293400, 1791307800, 1791811800, 1792071000, 1792085400, 1792092600,
  1792157400, 1792161000, 1792164600, 1792416600, 1792423800, 1792503000, 1792603800, 1792607400, 1792675800,
  1792679400, 1792686600, 1792762200, 1792765800, 1792769400, 1792773000, 1792783800, 1793021400, 1793107800,
  1793194200, 1793280600, 1793291400, 1793367000, 1793370600, 1793377800, 1793381400, 1793385000, 1793388600,
  1793629800, 1793651400, 1793716200, 1793802600, 1793809800, 1793813400, 1793824200, 1793889000, 1793896200,
  1793899800, 1793903400, 1793975400, 1793979000, 1793982600, 1794234600, 1794321000, 1794335400, 1794493800,
  1794587400, 1794839400, 1794846600, 1794861000, 1794925800, 1795012200, 1795030200, 1795098600, 1795113000,
  1795116600, 1795530600, 1795617000, 1795789800, 1796049000, 1796232600, 1796308200, 1796416200, 1796740200,
  1796743800, 1796751000
]
const ANSWER = {
  5: { ticker: 'MWHS', tf: '5', grid: 'eth-clock', cache_key: 'b1:MWHS:5:eth-clock', t: T5, complete_through: 1796751600 },
  60: { ticker: 'MWHS', tf: '60', grid: 'rth-tv', cache_key: 'b1:MWHS:60:rth-tv', t: T60, complete_through: 1796754600 },
}
const answerOf = (tf) => {
  const a = ANSWER[tf]
  return { ticker: a.ticker, tf: a.tf, bars: a.t.map(bar), newest_bar_is_forming: false, contract: 1, grid: a.grid, session: null,
    cache_key: a.cache_key, series_rev: 1796791723980, history_rev: 1796791723980, verified_through: VT, sealed_through: 1796787300,
    complete_through: a.complete_through, developing: null, adj_basis: null, tail_status: 'verified' }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(READ_AT) })
afterEach(() => { vi.useRealTimers() })

async function held({ tf, ext, ask }) {
  const request = vi.fn(async () => answerOf(tf))
  const store = createBarStore({
    request,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => ext })
  const key = pf.keyFor('MWHS', tf, { showExtended: ext })
  if (ask === 'own') pf.prepareForDisplay('MWHS', tf, { showExtended: ext })
  else pf.prefetchBars(['MWHS'], tf, { urgent: true })      // the list's next-row warm
  await vi.advanceTimersByTimeAsync(60_000)                 // the click comes a minute later
  return { pf, store, key, request }
}

describe('a thin name held from the server answer of this page: its whole series covers the view on the click', () => {
  for (const tf of ['5', '60']) for (const ext of [false, true]) for (const ask of ['warm', 'own']) {
    it(`MWHS ${tf === '5' ? '5m' : '1h'}, ${ext ? 'extended' : 'regular-hours'} view, answered by ${ask === 'own' ? "the switch's own ask" : "the list's warm"}`, async () => {
      const { pf, store, key, request } = await held({ tf, ext, ask })
      const s = store.peek(key)
      expect(request, 'NON-VACUITY: answered once').toHaveBeenCalledTimes(1)
      expect(s.restSeen && s.source === 'rest' && s.bars.length, 'NON-VACUITY: the whole series held').toBe(ANSWER[tf].t.length)
      expect(s.bars.length, 'NON-VACUITY: short of the view').toBeLessThan(COVER_ROWS)
      expect(store.network.answered(key), "NON-VACUITY: the ask's record was collected").toBe(false)
      // the closed-session rule was never the gate: the switch's look says displayable
      expect(pf.peekDisplayable('MWHS', tf, { showExtended: ext })).toBe(true)
      // ...and "nothing more is coming" (useSymbolHandoff paintsWholeNow): the lake not due, the server's answer of this page held
      expect(pf.lakePending('MWHS', tf, { showExtended: ext })).toBe(false)
      expect(pf.heldRows('MWHS', tf, { showExtended: ext, answered: true, upTo: 1 })).toBeGreaterThanOrEqual(1)
      expect(pf.heldRows('MWHS', tf, { showExtended: ext, answered: true })).toBe(pf.heldRows('MWHS', tf, { showExtended: ext }))
    })
  }
})
