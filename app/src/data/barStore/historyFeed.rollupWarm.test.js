// A WINDOW'S FIRST PAINT NEVER WAITS ON A COLD 15m PIECE (review of #6030 F2). A split-adjusted 30 / 60 / 60e lake load
// reads the 15m pieces under the bars a split moves (historyLake/adjust.js rolledVolumes, source.js rollBaseFor); every
// warm of the series' own pieces (prime, edgeWarm, edgeWarmWindows) warms exactly those 15m pieces beside them, and
// none where the load reads none (no split, a whole-number factor on whole-share days, a series not rolled up).
import { describe, it, expect, vi } from 'vitest'
import { createHistoryFeed } from './historyFeed'
import { keyOf } from './types'
import { viewWindowOfDate } from '../../components/chart/viewWindow'
import { etMidnightEpoch } from '../historyLake/adjust'

const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }
const day = (iso) => etMidnightEpoch(iso)
const winKey = (sym, tf, iso) => keyOf({ sym, tf, window: viewWindowOfDate(iso, tf) })
/** 60m and 15m in yearly pieces 2004..2006, and a 5m series; `splits` as the index carries them. */
function index(symbol, splits) {
  const sixty = {}, fifteen = {}, five = {}
  let off = 0
  for (const y of [2004, 2005, 2006]) {
    sixty[String(y)] = { bars: 1700, bytes: 50, crc: y, first: day(`${y}-01-02`) + 34200, last: day(`${y}-12-30`) + 57600, off }
    off += 50
    fifteen[String(y)] = { bars: 6500, bytes: 200, crc: y + 100, first: day(`${y}-01-02`) + 34200, last: day(`${y}-12-30`) + 57600, off }
    off += 200
    five[String(y) + 'Q4'] = { bars: 5000, bytes: 100, crc: y + 200, first: day(`${y}-10-01`) + 34200, last: day(`${y}-12-30`) + 57600, off }
    off += 100
  }
  return { symbol, v: 1, series: { 60: sixty, 15: fifteen, 5: five }, splits }
}
const REVERSE = [['2005-07-01', 0.1]]          // f = 0.1 on every bar before 2005-07-01
const WHOLE = [['2005-07-01', 2]]              // f = 2, whole shares (all before 2026-02-23): the old rule is exact
const stub = (splits) => ({
  loadIndex: vi.fn(async (sym) => index(sym, splits)),
  warmPieces: vi.fn(async () => {}),
  warmEdge: vi.fn(async (_s, _r, e) => e.length),
})
const calls = (fn, series) => fn.mock.calls.filter((c) => c[1] === series).map((c) => c[2].map((e) => e.period))

describe('the warms take the 15m pieces a split-adjusted 30 / 60 / 60e read will take', () => {
  it('prime (depth): the 15m pieces under the bars the split moves (2004, 2005), not 2006; the 60m as before', async () => {
    const source = stub(REVERSE)
    createHistoryFeed({ source }).prime(keyOf({ sym: 'AAA', tf: '60' }))
    await flush()
    expect(calls(source.warmPieces, '60')).toEqual([['2004', '2005', '2006']])
    expect(calls(source.warmPieces, '15')).toEqual([['2004', '2005']])
  })

  it('prime (a past-date window): the window\'s 15m piece too, with the same wanted rule', async () => {
    const source = stub(REVERSE)
    const wanted = () => true
    createHistoryFeed({ source }).prime(winKey('AAA', '60', '2004-08-16'), { wanted })
    await flush()
    expect(calls(source.warmPieces, '60')).toEqual([['2004']])
    expect(calls(source.warmPieces, '15')).toEqual([['2004']])
    const opts = source.warmPieces.mock.calls.find((c) => c[1] === '15')[3]
    expect(opts.wanted).toBe(wanted)
  })

  it('edgeWarm and edgeWarmWindows HEAD the same 15m pieces, each once a page; their counts include them', async () => {
    const source = stub(REVERSE)
    const feed = createHistoryFeed({ source })
    expect(await feed.edgeWarm(winKey('AAA', '60', '2004-08-16'))).toBe(2)
    expect(calls(source.warmEdge, '15')).toEqual([['2004']])
    const n = await feed.edgeWarmWindows([winKey('BBB', '60', '2005-03-15'), winKey('BBB', '60', '2004-03-15')])
    expect(calls(source.warmEdge, '15').slice(1)).toEqual([['2004', '2005']])
    expect(n).toBe(2 + 2)
    await feed.edgeWarmWindows([winKey('BBB', '60', '2005-03-15')])
    expect(source.warmEdge.mock.calls.length, 'asked once a page').toBe(4)
  })

  it('no 15m warm where the read takes none: no split, a whole-number factor on whole-share days, a 5m series', async () => {
    for (const [splits, key] of [[[], keyOf({ sym: 'AAA', tf: '60' })], [WHOLE, keyOf({ sym: 'AAA', tf: '60' })],
      [REVERSE, keyOf({ sym: 'AAA', tf: '5' })]]) {
      const source = stub(splits)
      const feed = createHistoryFeed({ source })
      feed.prime(key)
      await feed.edgeWarm(key)
      await flush()
      expect(source.warmPieces.mock.calls.length, 'NON-VACUITY: the series itself is warmed').toBe(1)
      expect(calls(source.warmPieces, '15')).toEqual([])
      expect(calls(source.warmEdge, '15')).toEqual([])
    }
  })
})
