// A page left open: how often the line is asked for again, and what it shows, over midnight, a weekend and 4:00.
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import useNew from '../hooks/useIntradayEquityCurve'
import useOld from './oldCurve'
import { _resetMarketStateCacheForTests } from '../../../hooks/useMarketOpen'
import { at, stock } from './world'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const clock = (ms) => {
  const w = new Date(ms * 1000 - 5 * 3600e3)
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][w.getUTCDay()]} ${w.toISOString().slice(11, 16)}`
}

const AAA = stock({
  '2026-12-16': { pre: null, open: 90, close: 90, post: null },
  '2026-12-17': { pre: null, open: 92, close: 95, post: 95 },
  '2026-12-18': { pre: { from: 240, price: 96 }, open: 100, close: 102, post: 120 },
  '2026-12-21': { pre: { from: 420, price: 121 }, open: 122, close: 125, post: 125 },
})
// The same close on Thursday and on Friday.
const SAME = stock({
  '2026-12-16': { pre: null, open: 90, close: 90, post: null },
  '2026-12-17': { pre: null, open: 92, close: 95, post: 95 },
  '2026-12-18': { pre: { from: 240, price: 96 }, open: 97, close: 95, post: 95 },
  '2026-12-21': { pre: { from: 420, price: 96 }, open: 97, close: 99, post: 99 },
})

const WALK = [
  ['Fri 10:00', at('2026-12-18', 10)], ['Fri 12:00', at('2026-12-18', 12)], ['Fri 15:59', at('2026-12-18', 15, 59)], ['Fri 18:00', at('2026-12-18', 18)], ['Fri 21:00', at('2026-12-18', 21)],
  ['Sat 00:01', at('2026-12-19', 0, 1)], ['Sat 12:00', at('2026-12-19', 12)], ['Sun 23:00', at('2026-12-20', 23)], ['Mon 03:59', at('2026-12-21', 3, 59)],
  ['Mon 04:00', at('2026-12-21', 4)], ['Mon 06:00', at('2026-12-21', 6)], ['Mon 07:05', at('2026-12-21', 7, 5)], ['Mon 09:31', at('2026-12-21', 9, 31)], ['Mon 12:00', at('2026-12-21', 12)],
]

for (const [which, hook] of [['NOW', useNew], ['WAS', useOld]]) {
  for (const [name, one] of [['AAA (95, 102)', AAA], ['SAME (95, 95)', SAME]]) {
    it(`${which} ${name}`, async () => {
      vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
      vi.setSystemTime(new Date(WALK[0][1]))
      _resetMarketStateCacheForTests()
      let asked = 0
      vi.stubGlobal('fetch', vi.fn(async () => { asked += 1; return { ok: true, json: async () => ({ bars: one.barsAt(Date.now()) }) } }))
      let prices = { AAA: one.rowAt(Date.now()) }
      const positions = [{ id: 'p', symbol: 'AAA', side: 'Long', shares: 10, source: 'broker', entryDate: '2026-12-01', entryPrice: 80 }]
      const { result, rerender } = renderHook(() => hook({ positions, prices, cash: 1000, enabled: true }))
      const out = []
      for (const [label, now] of WALK) {
        vi.setSystemTime(new Date(now))
        prices = { AAA: one.rowAt(now) || prices.AAA }
        await act(async () => { window.dispatchEvent(new Event('focus')); rerender(); await new Promise((r) => setTimeout(r, 30)) })
        // and a hundred ticks of the price with nothing else new
        for (let i = 0; i < 20; i++) { prices = { AAA: { ...prices.AAA, price: prices.AAA.price + 0.01 } }; await act(async () => { rerender() }) }
        await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
        const s = result.current.series
        out.push(`${label}: asked ${asked}  line ${s ? `${clock(s[0].t)} ${s[0].value.toFixed(0)} .. ${clock(s.at(-1).t)} ${s.at(-1).value.toFixed(0)} (${s.length})` : 'none'}`)
      }
      console.log(`\n### ${which} ${name}\n${out.join('\n')}`)
      expect(asked).toBeLessThan(20)
    })
  }
}
