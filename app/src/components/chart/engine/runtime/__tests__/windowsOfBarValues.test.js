// ⭐⭐ (engine 157) THE BUILT-INS OVER VALUES THAT ARE NOT PRICES, AS TRADINGVIEW DRAWS THEM.
//
// `ta.barssince(up)`, `ta.valuewhen(up, close, 0)` and `close > open ? close : na` handed to the windowed built-ins (`hist-check-680` in version 5,
// `-681` in version 6), each plot drawn twice: by the page's formulas and, with a loop only the run can draw, bar by bar. Before: ten of the built-ins
// were refused over a count in the run, `ta.highestbars` of one was refused for its ties, `ta.correlation` with a series that does not vary was blank
// where TradingView draws 0, `ta.range` over missing days started early, and `ta.cci` of a window
// that stands still was blank, or a made-up 66.67, where TradingView keeps the last answer.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { toProductBars } from '../../__tests__/vendorHarness/ourSide.js'
import { paste, openDoor, closeDoor, walk } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)

const LOOP = 'zzq = array.new_float(0)\nfor zzi = 0 to bar_index % 3\n    array.push(zzq, zzi)\nplot(array.size(zzq))\n'
const missing = (x) => x == null || !Number.isFinite(x)
// (an answer of exactly 0 is 0: a rounding trace of 1.4e-7 in a correlation is not one)
const same = (a, b) => (missing(a) ? missing(b) : !missing(b) && Math.abs(a - b) <= (a === 0 ? 1e-11 : 1e-6 * Math.max(1, Math.abs(a))))

describe.each([680, 681])('hist-check-%i', (n) => {
  const cap = JSON.parse(readFileSync(path.resolve(process.cwd(), `../tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-25.json`), 'utf8'))
  const own = toProductBars(cap)
  const rows = cap.plotValues.rows
  const first = own.length - rows.length // the export leaves out the leading days on which every plot is empty
  const lines = cap.source.text.split('\n')
  const symbol = { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }
  it.each([['page', ''], ['run', LOOP]])('by the %s, every plot on every day', (lane, extra) => {
    const wrong = []
    cap.study.plots.forEach(({ title }, k) => {
      const p = paste(`${lines.filter((l) => !/^plot\(/.test(l) || l.includes(`"${title}"`)).join('\n')}\n${extra}`, { bars: own, symbol })
      if (!p.ok) { wrong.push(`${title}: ${p.reason}`); return }
      const seen = p.plots[0]
      const off = seen.flatMap((v, i) => (same(i < first ? null : rows[i - first][k + 1], v) ? [] : [i]))
      if (off.length) wrong.push(`${title} day ${off[0]}: TradingView ${off[0] < first ? null : rows[off[0] - first][k + 1]}, here ${seen[off[0]]}`)
    })
    expect([own.length, first]).toEqual([694, 2])
    expect(wrong).toEqual([])
  }, 120000)
})

describe('both engines, over every kind of value', () => {
  const bars = walk(11, 160)
  const KINDS = {
    count: 'x = ta.barssince(high > high[1])', held: 'x = ta.valuewhen(high > high[1], close, 0)', gap: 'x = close > open ? close : na',
    sum: 'x = ta.cum(volume)', carried: 'var float x = 0.0\nif close > open\n    x := close', flat: 'x = bar_index % 40 < 20 ? 7.5 : close',
  }
  const CALLS = ['ta.sma(x, 5)', 'ta.highest(x, 5)', 'ta.highestbars(x, 5)', 'ta.lowestbars(x, 5)', 'ta.range(x, 5)', 'ta.correlation(x, close, 5)',
    'ta.correlation(close, x, 5)', 'ta.percentrank(x, 5)', 'ta.cci(x, 5)', 'ta.swma(x)', 'ta.cog(x, 5)', 'ta.stdev(x, 5)', 'ta.linreg(x, 5, 0)', 'ta.median(x, 5)']
  it.each(Object.keys(KINDS))('%s', (kind) => {
    const wrong = []
    let both = 0
    for (const call of CALLS) {
      const src = `//@version=5\nindicator("t")\n${KINDS[kind]}\nplot(${call})\n`
      const page = paste(src, { bars })
      const run = paste(src + LOOP, { bars })
      if (!page.ok || !run.ok) continue
      both += 1
      const at = page.plots[0].findIndex((v, i) => !same(v, run.plots[0][i]))
      if (at >= 0) wrong.push(`${call} bar ${at}: page ${page.plots[0][at]}, run ${run.plots[0][at]}`)
    }
    expect(wrong).toEqual([])
    // not a rail that passes because nothing was drawn
    expect(both).toBeGreaterThanOrEqual(kind === 'carried' ? 6 : 11)
  }, 120000)
})
